// 정류소 목록과 노선도에서 눌러서 고르는 화면
import { clock, nextTime, rideLabel } from "./lib/routine.js";
import { directions as subwayDirections, kstDate, kstTime, nextArrivals, positions } from "./lib/subway.js";
import { distance } from "./directions.js";
import { icon } from "./icons.js";
import { connect, createMap, linesOf } from "./map.js";
import { createMaps } from "./route-map.js";
import { createRouteScreens } from "./route-picker.js";
import { byDay, rideOf, statusOf, timeText } from "./history.js";
import { samePlace } from "./quick.js";
import { busesTo, findRoute, loadRoutes, sameStops, suggestRoutes } from "./routes.js";
import { LINES } from "./stations.js";

const RECENT = "recent-stations";
export const recentStations = () => {
  try { return JSON.parse(localStorage.getItem(RECENT) ?? "[]").filter((s) => linesOf(s).length); } catch { return []; }
};

const minutesText = (minutes) => minutes < 1 ? "곧 도착" : `${Math.floor(minutes)}분 뒤`;
/** 현재 위치. 실패하면 사용자에게 보여줄 말이 담긴 오류를 던진다. */
const locateMe = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation) return reject(new Error("이 브라우저에서는 위치를 알 수 없습니다."));
  navigator.geolocation.getCurrentPosition(({ coords }) => resolve({ x: coords.longitude, y: coords.latitude, accuracy: coords.accuracy }),
    (error) => reject(new Error(error.code === 1 ? "위치 사용이 꺼져 있습니다. 브라우저 설정에서 허용해 주세요." : "위치를 확인하지 못했습니다. 직접 골라 주세요.")),
    { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 });
});

/** wide: 넓은 화면인지(matchMedia). parent: 붙일 곳. call(action, params): 서버 요청. favorites(): 전에 탄 버스. onReserved(결과): 알림을 예약한 뒤 */
export function createPicker({ element, wide, parent, call, loadHistory, removeHistory, favorites, onReserved, onClose }) {
  const button = (text, onclick, className = "") => element("button", { type: "button", textContent: text, className, onclick });
  const badge = (text, className = "") => element("span", { className: `badge ${className}`, textContent: text });
  const withIcon = (node, name) => { node.prepend(icon(name)); return node; };
  const back = withIcon(button("뒤로", () => { history.pop(); render(); }, "quiet"), "back"), title = element("h2");
  const close = withIcon(button("", () => dialog.close(), "round"), "close");
  close.setAttribute("aria-label", "닫기");
  const body = element("div", { className: "sheet-body" });
  const dialog = element("dialog", { id: "sheet" }, element("div", { className: "sheet-head" }, back, title, close), body);
  dialog.setAttribute("aria-label", "버스, 지하철, 길찾기");
  dialog.addEventListener("click", (event) => { if (event.target === dialog && !wide.matches) dialog.close(); }); // 바깥을 누르면 닫는다.
  dialog.addEventListener("close", onClose);
  parent.append(dialog);
  // 넓은 화면에서는 가운데 칸에, 좁은 화면에서는 위로 올라오는 창으로 연다.
  const show = () => wide.matches ? dialog.show() : dialog.showModal();
  wide.addEventListener("change", () => { if (dialog.open) { dialog.close(); show(); render(); } });

  let history = [], drawing = 0;

  // 화면은 { title, draw } 로 쌓는다. draw가 준비한 내용을 돌려줄 때까지 기다리고, 그사이 다른 화면으로 갔으면 버린다.
  async function render() {
    const screen = history.at(-1), mine = ++drawing;
    title.textContent = screen.title;
    back.style.visibility = history.length > 1 ? "visible" : "hidden";
    const loading = setTimeout(() => { if (mine === drawing) body.replaceChildren(element("p", { className: "hint", textContent: "불러오고 있어요…" })); }, 150);
    try {
      const { nodes, ready } = await screen.draw();
      if (mine !== drawing) return;
      clearTimeout(loading);
      body.replaceChildren(...nodes);
      body.scrollTop = 0;
      ready?.();
    } catch (error) {
      if (mine !== drawing) return;
      clearTimeout(loading);
      body.replaceChildren(element("p", { className: "error-box" }, icon("alert"), element("span", { textContent: error.message })), withIcon(button("다시 시도", render, "wide"), "refresh"));
    }
  }
  const go = (screen) => { history.push(screen); render(); };
  const replace = (screen) => { history[history.length - 1] = screen; render(); };
  /** 지금 화면을 닫고, 그 앞 화면을 새것으로 바꾼다. */
  const backTo = (screen) => { history.pop(); replace(screen); };
  function open(...screens) {
    history = screens;
    if (!dialog.open) show();
    render();
  }

  /** 누르면 알림을 예약하는 버튼. 실패하면 이유를 옆에 보여준다. */
  function reserveButton(label, action, params, text = "알림 받기") {
    const error = element("span", { className: "error" });
    const node = button(text, async () => {
      node.disabled = true;
      error.textContent = "";
      try {
        const result = await call(action, params);
        dialog.close();
        onReserved(result);
      } catch (reason) {
        error.textContent = reason.message;
        node.disabled = false;
      }
    }, "primary");
    if (label) node.setAttribute("aria-label", `${label} 알림 받기`);
    return [node, error];
  }
  /** details: 문자열이나 배지. 시간 아래에 한 줄씩 놓는다. */
  const vehicleRow = (minutes, details, label, ...reserve) => element("li", {}, element("div", {}, element("strong", { textContent: minutes }),
    ...details.map((d) => typeof d === "string" ? element("span", { className: "detail", textContent: d }) : d)), ...(reserve.length ? reserveButton(label, ...reserve) : []));

  // 버스 -------------------------------------------------------------
  const busHome = () => ({
    title: "어떤 버스를 타세요?",
    draw: async () => {
      const input = element("input", { placeholder: "예: 401, 급행1", maxLength: 12, autocomplete: "off", enterKeyHint: "search" });
      input.setAttribute("aria-label", "버스 번호");
      const form = element("form", { className: "row" }, input, element("button", { className: "primary", textContent: "찾기" }));
      form.onsubmit = (event) => { event.preventDefault(); const no = input.value.trim().replace(/번?\s*(버스)?$/, ""); if (no) go(busRoute(no)); };
      const found = element("div", { className: "chips numbers" }), heading = element("h3", { textContent: "일치하는 노선", hidden: true });
      input.oninput = async () => {
        const data = await loadRoutes().catch(() => null);
        if (data) found.replaceChildren(...suggestRoutes(data, input.value).map((no) => button(`${no}번`, () => go(busRoute(no)))));
        heading.hidden = !found.children.length;
      };
      const place = element("input", { placeholder: "예: 대구역, 동성로, 경북대병원", maxLength: 50, autocomplete: "off", enterKeyHint: "search" });
      place.setAttribute("aria-label", "가는 곳");
      const toForm = element("form", { className: "row place-form" }, place, element("button", { className: "primary", textContent: "찾기" }));
      toForm.onsubmit = (event) => { event.preventDefault(); const name = place.value.trim(); if (name) go(busTo(name)); };
      const recent = favorites().map((f) => withIcon(button(`${f.route_no}번 · ${f.stop_name}`, () => openStop(f.route_no, f.stop_id), "bus"), "bus"));
      return { nodes: [element("h3", { textContent: "버스 번호로 찾기" }), form, heading, found, element("h3", { textContent: "가는 곳으로 찾기" }), toForm, ...(recent.length ? [element("h3", { textContent: "전에 탄 버스" }), element("div", { className: "chips" }, ...recent)] : [])], ready: () => input.focus() };
    },
  });

  /** 가는 곳의 이름이 분명하면 바로 버스를 보여주고, 아니면 목록에서 고르게 한다. */
  const busTo = (name) => ({
    title: `${name}까지`,
    draw: async () => {
      const mine = history.at(-1), place = samePlace((await call("places", { query: name })).places, name);
      const show = (p) => { routeScreens.remember(p); return busesToPlace(p); };
      if (history.at(-1) === mine) replace(place ? show(place) : routeScreens.placeSearch({ title: "어디로 가는 버스를 찾으세요?", query: name, onPick: (p) => go(show(p)) }));
      return { nodes: [] };
    },
  });

  const WALKABLE = 700; // m

  /** 그곳까지 갈아타지 않고 가는 버스. 내 위치를 알면 타는 정류소가 가까운 순서로 모두 보여준다.
   *  걸어갈 만한 정류소에 없으면 내 위치에서 갈아타는 길을 대신 보여준다. known: 길찾기에서 되돌아와 먼 정류소까지 볼 때의 위치 */
  function busesToPlace(place, known = null) {
    let here = known, asked = false;
    const screen = {
      title: `${place.name}까지 가는 버스`,
      draw: async () => {
        const data = await loadRoutes(), list = element("div", { className: "places" }), message = element("p", { className: "hint" });
        message.setAttribute("role", "status");
        const distance = (m) => m < 995 ? `${Math.max(10, Math.round(m / 10) * 10)}m` : `${(m / 1000).toFixed(1)}km`;
        const card = (b, times) => {
          const coming = times?.[b.board?.id]?.filter((a) => a.minutes !== null && a.routeNo === b.no && (a.direction === b.dir || !a.direction)) ?? [];
          const tag = coming.length ? `${minutesText(coming[0].minutes)}${coming[0].minutes < 1 ? "" : ` · ${kstTime(Date.now() + coming[0].minutes * 60_000)}`}` : times?.[b.board?.id] ? "오는 버스 없음" : "";
          return { far: b.board?.far, minutes: coming[0]?.minutes ?? Infinity, node: element("button", { type: "button", className: "place bus-to", onclick: () => {
            const route = findRoute(data, b.no, b.variant), direction = route.directions.find((d) => d.dir === b.dir);
            go(b.board ? busStop(route, direction, direction.stops.find((s) => s.id === b.board.id)) : busRoute(b.no, b.variant, b.goals));
          } }, icon("bus"), element("strong", { textContent: `${b.no}번` }),
            element("span", { className: "detail", textContent: `${b.board ? `${b.board.name}(${distance(b.board.far)})에서 타고 ` : ""}${b.board ? b.alight.name : [...new Set(Object.values(b.goals).map((g) => g.name))].join(", ")}에서 내리기${b.count ? ` · ${b.count}정거장` : ""}` }),
            ...(tag ? [element("span", { className: "coming", textContent: tag })] : [])) };
        };
        async function show() {
          const all = busesTo(data, place, here);
          if (here && !known && !all.some((b) => b.board.far <= WALKABLE)) {
            const at = here;
            return replace(routeScreens.fromHere(at, place, () => [
              element("p", { className: "hint", textContent: "근처에서 한 번에 가는 버스가 없어서, 내 위치에서 갈아타는 길을 찾았어요. 위치는 길을 찾을 때만 카카오에 보내요." }),
              ...(all.length ? [withIcon(button(`한 번에 가는 버스 ${all.length}개 보기 (먼 정류소)`, () => go(busesToPlace(place, at)), "wide"), "bus")] : [])]));
          }
          if (!all.length) return list.replaceChildren(element("p", { className: "nothing", textContent: "한 번에 가는 버스를 찾지 못했어요. 갈아타는 길을 찾아보세요." }));
          message.textContent = here ? `한 번에 가는 버스 ${all.length}개예요. 타는 정류소가 가까운 순서예요.` : `이 근처에 서는 버스 ${all.length}개예요. 누르면 탈 정류소를 고를 수 있어요.`;
          const fill = (times) => {
            const cards = all.map((b) => card(b, times)); // 같은 정류소에서는 먼저 오는 버스부터
            if (here) cards.sort((a, b) => a.far - b.far || (a.minutes === b.minutes ? 0 : a.minutes - b.minutes));
            const far = here ? cards.findIndex((c) => c.far > WALKABLE) : -1, nodes = cards.map((c) => c.node);
            if (far >= 0) nodes.splice(far, 0, element("h3", { textContent: far ? "걸어가기에는 먼 정류소" : "걸어갈 만한 정류소는 없고, 가까운 순서예요." }));
            list.replaceChildren(...nodes);
          };
          fill();
          if (!here) return;
          const ids = [...new Set(all.filter((b) => b.board.far <= WALKABLE).map((b) => b.board.id))].slice(0, 3); // 하루 조회 한도가 있어 가까운 3곳만 묻는다.
          if (!ids.length) return;
          const result = await call("stop_arrivals", { stop_ids: ids }).catch(() => null);
          if (result && list.isConnected) fill(result.stops);
        }
        const near = withIcon(button("내 위치에서 가까운 순서로 보기", async () => {
          near.disabled = true;
          message.textContent = "위치를 확인하고 있어요…";
          try {
            here = await locateMe(); // 근처에 버스가 있으면 이 기기에서만 쓴다. 없으면 길을 찾으려고 카카오로 보낸다.
            near.hidden = true;
            await show();
          } catch (error) {
            message.textContent = error.message;
          }
          near.disabled = false;
        }, "wide"), "target");
        near.hidden = !!here;
        const station = place.name.replace(/\(.*?\)/g, "").split(" ")[0].replace(/역$/, ""), train = /역(\s|$|\()/.test(place.name) && linesOf(station).length > 0;
        return {
          nodes: [near, message, list, ...(train ? [withIcon(button(`지하철로 ${station}역 가기`, () => go(subwayMap(station)), "wide"), "subway")] : []),
            withIcon(button("갈아타는 길까지 찾기", () => go(routeScreens.chooseStart(place)), "wide"), "route")],
          ready: async () => {
            await show();
            if (here || asked) return;
            asked = true; // 전에 위치를 허용했으면 묻지 않고 바로 가까운 곳을 보여준다.
            const permission = await navigator.permissions?.query({ name: "geolocation" }).catch(() => null);
            if (permission?.state === "granted" && near.isConnected) near.click();
          },
        };
      },
    };
    return screen;
  }

  /** 미리 받아 둔 목록에서 찾고, 없을 때만 서버에 묻는다. */
  async function getRoute(routeNo, variant) {
    const data = await loadRoutes().catch(() => null), route = data && findRoute(data, routeNo, variant);
    return route ? { route, local: true } : { route: await call("bus_route", { route_no: routeNo, variant }), local: false };
  }

  /** 정류소까지 알면 목록을 건너뛰고 도착 시간을 바로 보여준다. */
  async function openStop(routeNo, stopId) {
    const { route } = await getRoute(routeNo).catch(() => ({})), direction = route?.directions.find((d) => d.stops.some((s) => s.id === stopId));
    if (!direction) return open(busRoute(routeNo));
    open(busRoute(routeNo), busStop(route, direction, direction.stops.find((s) => s.id === stopId)));
  }

  /** goals: 방향마다 내릴 정류소. 있으면 그 앞에 서는 정류소만 보여준다. */
  const busRoute = (routeNo, variant, goals) => ({
    title: `${routeNo}번, 어디서 타세요?`,
    draw: async () => {
      const { route, local } = await getRoute(routeNo, variant), mine = history.at(-1);
      const saved = favorites().find((f) => f.route_no === route.route_no)?.stop_id;
      const cut = (all) => {
        const ways = goals ? all.map((d) => ({ ...d, stops: d.stops.slice(0, Math.max(0, d.stops.findIndex((s) => s.id === goals[d.dir]?.id))) })).filter((d) => d.stops.length) : [];
        return ways.length ? ways : all;
      };
      let directions = cut(route.directions), current = directions.find((d) => d.stops.some((s) => s.id === saved)) ?? directions[0], here = null;
      const tabs = element("div", { className: "tabs" }), list = element("ol", { className: "stops-list" }), message = element("p", { className: "hint" });
      message.setAttribute("role", "status");
      tabs.setAttribute("role", "group");
      const pickStop = (stop) => go(busStop(route, current, stop));

      // 운행 중인 버스를 정류소 옆에 표시한다. 하루 조회 한도가 있어 30초마다, 5분까지만 새로 묻는다.
      let buses = [], asked = 0;
      const drawBuses = () => {
        const before = new Map(); // 차량마다 조금 전 높이
        for (const old of list.querySelectorAll(".here")) old.classList.remove("here");
        for (const old of list.querySelectorAll(".here-tag")) old.remove();
        for (const old of list.querySelectorAll(".bus")) { before.set(old.dataset.vehicle, old.getBoundingClientRect().top); old.remove(); }
        current.stops.forEach((stop, i) => buses.filter((b) => b.stop_id === stop.id && b.dir === current.dir).forEach((b, order) => {
          const mark = element("span", { className: "bus", title: `차량 번호 ${b.vehicle}` }, icon("busMark")), item = list.children[i];
          mark.dataset.vehicle = b.vehicle;
          mark.style.marginTop = `${order * 12}px`; // 같은 정류소에 두 대가 있으면 조금 어긋나게
          item.firstChild.append(mark);
          item.classList.add("here");
          if (!order) item.querySelector(".name").append(element("span", { className: "pill here-tag", textContent: "버스 위치" }));
          const from = before.get(b.vehicle), moved = from === undefined ? 0 : from - mark.getBoundingClientRect().top;
          if (moved && !matchMedia("(prefers-reduced-motion: reduce)").matches) mark.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: 2000, easing: "ease-in-out" });
        }));
        const count = buses.filter((b) => b.dir === current.dir).length;
        running.replaceChildren(...(buses.length ? [element("span", { textContent: `이 방향으로 ${count}대 운행 중` }), element("small", { textContent: "실시간 · 30초마다 갱신" })] : []));
      };
      const running = element("p", { className: "running" });
      async function locateBuses() {
        if (document.visibilityState === "visible" && dialog.open && history.at(-1) === mine) {
          asked++;
          const result = await call("bus_positions", { variant: route.variant }).catch(() => null); // 위치를 못 받아도 고르는 데는 지장이 없다.
          if (result && list.isConnected) { buses = result.buses; drawBuses(); }
        }
        if (asked < 10) setTimeout(() => list.isConnected && dialog.open && locateBuses(), 30_000);
      }

      const leave = element("p", { className: "about" });
      const show = () => {
        if (goals?.[current.dir]) leave.replaceChildren(icon("pin"), element("span", { textContent: `${goals[current.dir].name}에서 내리세요` }));
        tabs.replaceChildren(...directions.map((d) => {
          const tab = button(`${d.name} 방면`, () => { current = d; show(); });
          tab.setAttribute("aria-pressed", d === current);
          return tab;
        }));
        const nearest = here && current.stops.reduce((a, b) => distance(here, a) <= distance(here, b) ? a : b);
        let target = null;
        list.replaceChildren(...current.stops.map((stop) => {
          const tag = stop === nearest ? `가장 가까움 ${Math.round(distance(here, stop))}m` : stop.id === saved ? "전에 탄 곳" : "";
          const node = element("button", { type: "button", onclick: () => pickStop(stop) },
            element("span", { className: "name" }, element("strong", { textContent: stop.name }), ...(tag ? [element("span", { className: "pill quiet-pill", textContent: tag })] : [])),
            element("span", { className: "detail number", textContent: stop.no ?? "" }), icon("next"));
          const item = element("li", {}, node);
          if (stop === nearest || (!nearest && stop.id === saved)) target = item;
          return item;
        }));
        drawBuses();
        if (target) target.scrollIntoView({ block: "center" });
        else list.scrollTop = 0;
      };

      const locate = button("가까운 정류소", async () => {
        locate.disabled = true;
        message.textContent = "위치를 확인하고 있어요…";
        try {
          here = await locateMe(); // 여기서는 이 기기에서만 쓰고 서버로 보내지 않는다.
          message.textContent = "";
          show();
        } catch (error) {
          message.textContent = error.message;
        }
        locate.disabled = false;
      });
      withIcon(locate, "target");
      const tools = element("div", { className: "row tools" }, locate);
      if (route.variants.length > 1 && !goals) {
        const select = element("select", { onchange: () => { history[history.length - 1] = busRoute(routeNo, select.value); render(); } },
          ...route.variants.map((v) => element("option", { value: v.id, textContent: v.note, selected: v.id === route.variant })));
        select.setAttribute("aria-label", "노선 종류");
        tools.append(select);
      }
      // 미리 받아 둔 목록이 지금과 다르면 조용히 바꾼다.
      if (local) call("bus_route", { route_no: routeNo, variant: route.variant }).then((fresh) => {
        if (history.at(-1) !== mine || sameStops(fresh, route)) return;
        directions = cut(fresh.directions);
        current = directions.find((d) => d.dir === current.dir) ?? directions[0];
        Object.assign(route, fresh);
        show();
      }).catch(() => {});
      return { nodes: [tabs, element("div", { className: "controls" }, ...(goals ? [leave] : []), tools, message, running), list], ready: () => { show(); locateBuses(); } };
    },
  });

  const busStop = (route, direction, stop) => ({
    title: `${stop.name} · ${route.route_no}번`,
    draw: async () => {
      const shared = route.directions.flatMap((d) => d.stops).filter((s) => s.id === stop.id).length > 1; // 종점처럼 양방향이 함께 쓰는 정류소
      const where = { route_no: route.route_no, variant: route.variant, stop_id: stop.id, ...(shared && { direction: direction.dir }) };
      const { buses } = await call("bus_arrivals", where);
      const rows = buses.map((bus) => bus.minutes === null ? vehicleRow("출발 전", [bus.location])
        : vehicleRow(minutesText(bus.minutes), [element("b", { textContent: `${kstTime(Date.now() + bus.minutes * 60_000)}쯤 도착` }), `지금 ${bus.location}`], `${minutesText(bus.minutes)} 버스`, "bus_alert", { ...where, vehicle: bus.vehicle }));
      return {
        nodes: [element("p", { className: "about" }, element("span", { textContent: `${direction.name} 방면` }), badge("실시간 정보", "live round-badge")),
          rows.length ? element("ul", { className: "vehicles" }, ...rows) : element("p", { className: "nothing", textContent: "지금은 오는 버스가 없습니다. 운행 시간이 아닐 수 있습니다." }), withIcon(button("새로고침", render, "wide"), "refresh"),
          routineButton({ kind: "bus", stop_id: stop.id, stop_name: stop.name, route_no: route.route_no, direction: shared ? direction.dir : "" }),
          withIcon(button("노선에서 버스 위치 보기", () => { history.pop(); render(); }, "wide"), "route")],
      };
    },
  });

  // 매일 알림 ---------------------------------------------------------
  const routineButton = (ride) => withIcon(button("매일 같은 시간에 알림 받기", () => go(routineScreen(ride)), "wide"), "clock");

  /** 지금까지 설정한 알림. 누르면 같은 차의 다음 알림을 바로 받는다. */
  const historyScreen = () => ({
    title: "알림 기록",
    draw: async () => {
      const PAGE = 50, rows = await loadHistory(null, PAGE), message = element("p", { className: "hint" }), list = element("div", { className: "history" });
      const more = button("이전 기록 더 보기", async () => {
        more.disabled = true;
        try {
          const older = await loadHistory(rows.at(-1).id, PAGE);
          rows.push(...older);
          more.hidden = older.length < PAGE;
          show();
        } catch (error) { more.textContent = error.message; }
        more.disabled = false;
      }, "wide");
      more.hidden = rows.length < PAGE;
      message.setAttribute("role", "status");
      const drop = async (node, id) => {
        node.disabled = true;
        message.textContent = "";
        try {
          await removeHistory(id);
          const left = rows.filter((r) => !r.status || (id && r.id !== id)); // 알리는 중인 것은 남는다.
          rows.splice(0, rows.length, ...left);
          if (!id) more.hidden = true;
          message.textContent = id ? "기록을 지웠어요." : "끝난 기록을 모두 지웠어요.";
          show();
        } catch (error) { message.textContent = error.message; }
        node.disabled = false;
      };
      let sure = false, timer;
      const ask = (value) => { sure = value; clear.textContent = value ? "한 번 더 누르면 모두 지워요" : "기록 모두 지우기"; clear.classList.toggle("danger", value); };
      const clear = button("", () => { // 되돌릴 수 없으므로 두 번 눌러야 지운다.
        clearTimeout(timer);
        if (sure) { ask(false); return drop(clear); }
        ask(true);
        timer = setTimeout(() => ask(false), 5000);
      }, "wide");
      ask(false);
      const remove = (row) => {
        const node = withIcon(button("", () => drop(node, row.id), "remove"), "close");
        node.setAttribute("aria-label", `${row.label} 기록 지우기`);
        return node;
      };
      const card = (row) => {
        const ride = rideOf(row), { from, to } = row.data;
        const again = !row.status ? [] : ride ? reserveButton(row.label, "ride_alert", { ride }, "다시 받기")
          : from && to ? [button("다시 찾기", () => { history.push(...routeScreens.start(from, to)); render(); }, "primary")] : [];
        return element("li", { className: `ride ${row.kind}` }, element("span", { className: "name" }, icon(row.kind === "trip" ? "route" : row.kind), element("span", {},
          element("strong", { textContent: row.label }), element("span", { className: "detail", textContent: timeText(row) }), element("span", { className: `state ${row.status ?? "live"}`, textContent: statusOf(row) }))), ...again, ...(row.status ? [remove(row)] : []));
      };
      const show = () => { clear.hidden = !rows.some((r) => r.status); list.replaceChildren(...(rows.length ? byDay(rows, Date.now()).flatMap(([day, items]) => [element("h3", { textContent: day }), element("ul", { className: "rides" }, ...items.map(card))])
        : [element("p", { className: "nothing", textContent: "아직 기록이 없어요. 이제부터 설정하는 알림이 여기에 남아요." })])); };
      show();
      return { nodes: [message, list, more, clear] };
    },
  });

  const routineScreen = (given) => ({
    title: "매일 알림 설정",
    draw: () => {
      const start = Math.ceil((Date.now() + 9 * 3_600_000) / 300_000) * 5 % 1440, params = { ride: { ...given }, minute: start, days: [1, 2, 3, 4, 5] };
      const { ride } = params, name = element("strong", {}), preview = element("div", { className: "preview" });
      const time = element("input", { type: "time", value: clock(start), required: true });
      time.oninput = () => { const [h, m] = time.value.split(":"); params.minute = time.value ? h * 60 + +m : null; show(); };
      const dayButtons = [1, 2, 3, 4, 5, 6, 0].map((day) => [day, button("일월화수목금토"[day], () => { params.days = params.days.includes(day) ? params.days.filter((d) => d !== day) : [...params.days, day]; show(); })]);
      const preset = (text, days) => button(text, () => { params.days = days; show(); });
      const nodes = [name];
      if (ride.kind === "subway") {
        const stops = LINES[ride.line], at = stops.indexOf(ride.station), ahead = ride.toward === stops.at(-1) ? stops.slice(at + 1) : stops.slice(0, at).reverse();
        const select = element("select", { onchange: () => { ride.to = select.value; show(); } }, ...ahead.map((s) => element("option", { value: s, textContent: `${s}역까지 가는 열차`, selected: s === ride.to })));
        nodes.push(element("label", {}, "내릴 역", select));
      }
      function show() {
        name.textContent = rideLabel(ride);
        for (const [day, node] of dayButtons) node.setAttribute("aria-pressed", params.days.includes(day));
        if (params.minute === null || !params.days.length) return preview.replaceChildren(element("p", { className: "hint", textContent: "시각과 요일을 골라 주세요." }));
        const at = nextTime(params.minute, params.days, Date.now()), date = kstDate(at), day = `${+date.slice(5, 7)}월 ${+date.slice(8)}일`;
        if (ride.kind === "bus") return preview.replaceChildren(element("p", { className: "hint", textContent: `${day} ${clock(params.minute)}부터 가장 먼저 오는 버스를 실시간으로 찾아 알려드려요.` }));
        const trains = nextArrivals(ride.station, at - 1, ride.to, 4);
        preview.replaceChildren(element("p", { className: "hint", textContent: `${day}에는 ${kstTime(trains[0].at)} 열차를 알려드려요. 다른 열차는 눌러서 고르세요.` }),
          element("div", { className: "chips" }, ...trains.map((t) => button(kstTime(t.at), () => { time.value = kstTime(t.at); time.oninput(); }))));
      }
      nodes.push(element("label", {}, "시각", time), element("div", { className: "days", role: "group", ariaLabel: "요일" }, ...dayButtons.map(([, node]) => node)),
        element("div", { className: "chips" }, preset("매일", [0, 1, 2, 3, 4, 5, 6]), preset("평일", [1, 2, 3, 4, 5]), preset("주말", [0, 6])), preview,
        element("div", { className: "follow" }, ...reserveButton("", "routine_add", params, "이 시간에 알림 받기")),
        element("p", { className: "hint", textContent: "도착 7, 5, 3, 1분 전에 알려드려요. 평일만 고르면 공휴일에는 쉬어요." }));
      show();
      return { nodes: [element("div", { className: "routine" }, ...nodes)] };
    },
  });

  // 지하철 -----------------------------------------------------------
  /** choosing: 타는 역이 아니라 가는 역부터 고른다. */
  const subwayMap = (to, choosing = false) => ({
    title: choosing ? "어느 역으로 가세요?" : to ? `${to}역까지, 어디서 타세요?` : "어느 역에서 타세요?",
    draw: () => {
      const choose = (name) => go(choosing ? subwayMap(name) : subwayStation(name, to)), map = createMap(choose), found = element("div", { className: "chips" });
      const input = element("input", { placeholder: "역 이름으로 찾기", autocomplete: "off" });
      input.setAttribute("aria-label", "역 이름으로 찾기");
      const all = [...new Set(Object.values(LINES).flat())];
      const suggest = () => {
        const wanted = input.value.replace(/\s/g, "").replace(/(.)역$/, "$1");
        const names = wanted ? all.filter((s) => s.includes(wanted)).sort((a, b) => b.startsWith(wanted) - a.startsWith(wanted)).slice(0, 8) : recentStations();
        found.replaceChildren(...names.map((s) => withIcon(button(`${s}역`, () => choose(s), "subway"), "subway")));
        if (wanted && !names.length) found.append(element("span", { className: "hint", textContent: "그런 역이 없습니다." }));
      };
      input.oninput = suggest;
      suggest();
      const legend = element("span", { className: "legend" }, ...Object.keys(LINES).map((line) => element("span", {}, element("i", { className: `line${line}` }), line)));
      legend.setAttribute("role", "img");
      legend.setAttribute("aria-label", "호선 색: 1호선 빨강, 2호선 초록, 3호선 노랑");
      const note = element("p", { className: "map-note" }, icon("clock"), element("span", { textContent: "시간표 기준 · 움직이는 열차는 예상 위치예요" }), legend);
      const mode = element("div", { className: "tabs", role: "group" }, ...[["타는 역부터", false], ["가는 역부터", true]].map(([text, value]) => {
        const tab = button(text, () => replace(subwayMap(undefined, value)));
        tab.setAttribute("aria-pressed", value === choosing);
        return tab;
      }));
      return { nodes: [...(to ? [] : [mode]), element("div", { className: "search" }, icon("search"), input), found, note, map.node], ready: map.ready };
    },
  });

  /** 가려는 역을 알면 방향까지 정하고, 갈아타야 하면 어디까지 갈지 고르게 한다. */
  function subwayStation(station, to) {
    if (!to || to === station) return chooseLine(station);
    const { line, toward, via } = connect(station, to);
    if (line) return subwayTrains(station, line, toward, to);
    return {
      title: `${to}역은 갈아타야 해요`,
      draw: () => ({
        nodes: [element("p", { className: "hint", textContent: `${station}역에서 한 번에 가는 열차가 없습니다. 어디서 갈아타세요?` }), ...via.map((s) => {
          const first = connect(station, s), next = linesOf(to).find((l) => linesOf(s).includes(l));
          return element("button", { type: "button", className: `card line${first.line}`, onclick: () => go(subwayTrains(station, first.line, first.toward, s)) },
            element("span", { className: "disc", textContent: first.line }), element("strong", { textContent: `${s}역에서 환승` }), element("span", { className: "detail", textContent: `${first.line}호선을 타고 가서 ${next}호선으로` }), icon("next"));
        })],
      }),
    };
  }

  /** 환승역이면 몇 호선인지 먼저 고른다. */
  const chooseLine = (station) => linesOf(station).length === 1 ? subwayDirection(station, linesOf(station)[0]) : {
    title: `${station}역, 몇 호선을 타세요?`,
    draw: () => ({
      nodes: [element("p", { className: "about" }, icon("clock"), element("span", { textContent: "환승역입니다 · 타실 호선을 눌러 주세요" })), ...linesOf(station).map((line) => element("button", { type: "button", className: `card line${line}`, onclick: () => go(subwayDirection(station, line)) },
        element("span", { className: "disc", textContent: line }), element("strong", { textContent: `${line}호선` }), element("span", { className: "detail", textContent: `${LINES[line][0]} ↔ ${LINES[line].at(-1)}` }), icon("next")))],
    }),
  };

  /** 종점처럼 갈 방향이 하나뿐이면 바로 열차를 보여준다. */
  const subwayDirection = (station, line) => {
    const { [0]: end, length } = LINES[line];
    return station === end ? subwayTrains(station, line, LINES[line][length - 1]) : station === LINES[line][length - 1] ? subwayTrains(station, line, end) : bothWays(station, line);
  };

  const bothWays = (station, line) => ({
    title: `${station}역, 어느 방향이에요?`,
    draw: () => {
      const now = Date.now(), directions = subwayDirections(station, line, now, 4), stops = LINES[line], index = stops.indexOf(station);
      return {
        nodes: [element("p", { className: "about" }, badge(`${line}호선`, `line${line}`), element("span", { textContent: "시간표 기준" })), ...directions.map((d) => {
          const next = stops[index + (d.toward === stops.at(-1) ? 1 : -1)], first = d.trains[0];
          return element("button", { type: "button", className: `card line${line}`, onclick: () => go(subwayTrains(station, line, d.toward)) },
            element("span", { className: "disc soft" }, icon(d.toward === stops.at(-1) ? "up" : "down")), element("strong", { textContent: `${d.toward} 방면` }),
            element("span", { className: "detail", textContent: `다음 역 ${next}${d.trains.length ? ` · ${d.trains.map((t) => kstTime(t.at)).join(", ")}` : ""}` }),
            element("span", { className: "tag", textContent: first ? minutesText((first.at - now) / 60_000) : "운행 없음" }), icon("next"));
        })],
      };
    },
  });

  /** 시간표로 계산한 열차의 지금 위치 */
  function whereNow(line, trainNo, now) {
    const p = positions(line, now).find((t) => t.trainNo === trainNo);
    if (!p) return "아직 출발 전";
    return p.progress < 0.25 ? `${p.from}역쯤` : `${p.from}역과 ${p.to}역 사이쯤`;
  }

  const subwayTrains = (station, line, toward, to, count = 5) => ({
    title: `${station}역 ${toward} 방면`,
    draw: () => {
      const now = Date.now();
      const trains = (to ? nextArrivals(station, now, to, count) : subwayDirections(station, line, now, count).find((d) => d.toward === toward).trains)
        .map((t) => ({ ...t, minutes: (t.at - now) / 60_000, time: kstTime(t.at) }));
      localStorage.setItem(RECENT, JSON.stringify([station, ...recentStations().filter((s) => s !== station)].slice(0, 4)));
      return {
        nodes: [element("p", { className: "about" }, badge(`${line}호선`, `line${line}`), element("span", { textContent: `${to ? `${to}역까지 가는 열차 · ` : ""}시간표 기준이라 지연은 반영되지 않습니다.` })),
          element("ul", { className: "vehicles" }, ...trains.map((t) => vehicleRow(t.minutes < 120 ? minutesText(t.minutes) : t.time, [element("b", { textContent: `${t.time} 도착 · ${t.terminal}행` }), ...(to || t.terminal === toward ? [] : [element("span", { className: "pill warn", textContent: "중간까지만 가요" })]), `예상 위치: ${whereNow(line, t.trainNo, now)}`],
            `${t.time} ${t.terminal}행`, "subway_alert", { station, line, train_no: t.trainNo, at: t.at, ...(to && { to }) }))),
          ...(trains.length === count && count < 30 ? [button("더 늦은 열차 보기", () => replace(subwayTrains(station, line, toward, to, count + 5)), "wide")] : []),
          routineButton({ kind: "subway", station, line, toward, to: to ?? toward }), withIcon(button("새로고침", render, "wide"), "refresh")],
      };
    },
  });

  const { mapScreen, mapPreview } = createMaps({ element, button, withIcon, call });
  const routeScreens = createRouteScreens({ mapScreen, mapPreview, element, button, withIcon, badge, minutesText, vehicleRow, go, replace, back: backTo, render, reserveButton, call, locate: locateMe, busStop, subwayTrains });

  const openPicker = ({ kind, route_no, stop_id, station, from, to, arrive_by, lines, ride }) => {
    dialog.dataset.kind = kind;
    if (kind === "routine") return open(routineScreen(ride));
    if (kind === "history") return open(historyScreen());
    if (kind === "map") return open(mapScreen(lines));
    if (kind === "route") return open(...routeScreens.start(from, to, arrive_by));
    if (kind === "bus") return stop_id ? openStop(route_no, stop_id) : to && !route_no ? open(busHome(), busTo(to)) : open(route_no ? busRoute(route_no) : busHome());
    open(station ? subwayStation(station, to) : subwayMap(to));
  };
  openPicker.close = () => dialog.close();
  return openPicker;
}
