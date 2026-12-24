// 길찾기 화면: 어디로 → 추천 경로 → 구간별 도착 시간
import { firstStops, mapLines, plan, prepare, toTrip } from "./directions.js";
import { icon } from "./icons.js";
import { kstDate, kstTime } from "./lib/subway.js";
import { arriveIfLeaving, BUS_WAIT, latestDeparture, SPARE, when } from "./lib/trip.js";
import { samePlace } from "./quick.js";
import { hasMap } from "./route-map.js";
import { loadRoutes } from "./routes.js";

const RECENT = "recent-places";
export const recentPlaces = () => {
  try { return JSON.parse(localStorage.getItem(RECENT) ?? "[]").filter((p) => p.name && p.x && p.y); } catch { return []; }
};
export const forgetPlaces = () => localStorage.removeItem(RECENT);
const remember = ({ name, address, x, y }) => localStorage.setItem(RECENT, JSON.stringify([{ name, address, x, y }, ...recentPlaces().filter((p) => p.name !== name)].slice(0, 5)));

const atLeastOne = (minutes) => Math.max(1, Math.round(minutes));
const duration = (minutes) => { const m = atLeastOne(minutes); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`; };

export function createRouteScreens({ mapScreen, mapPreview, element, button, withIcon, badge, minutesText, vehicleRow, go, replace, back, render, reserveButton, call, locate, busStop, subwayTrains }) {
  const detail = (text) => element("span", { className: "detail", textContent: text });

  /** 장소 이름으로 찾는 화면. query가 있으면 바로 찾는다. */
  function placeSearch({ title, query = "", onPick, extra = [] }) {
    let typed = query, results = null; // 뒤로 돌아왔을 때 다시 묻지 않는다.
    return {
      title,
      draw: async () => {
        const input = element("input", { placeholder: "장소, 역, 주소", maxLength: 50, autocomplete: "off", enterKeyHint: "search", value: typed });
        input.setAttribute("aria-label", title);
        const form = element("form", { className: "row place-form" }, input, element("button", { className: "primary", textContent: "찾기" })), list = element("div", { className: "places" });
        list.setAttribute("aria-live", "polite");
        const card = (place) => element("button", { type: "button", className: "place", onclick: () => onPick(place) },
          icon("pin"), element("strong", { textContent: place.name }), detail([place.category, place.address].filter(Boolean).join(" · ")));
        const showAll = () => {
          const recent = recentPlaces();
          if (results) list.replaceChildren(...(results.length ? results.map(card) : [element("p", { className: "nothing", textContent: "대구에서 그런 곳을 찾지 못했어요. 다른 이름으로 찾아보세요." })]));
          else list.replaceChildren(...(recent.length ? [element("h3", { textContent: "최근에 찾은 곳" }), ...recent.map(card)] : []));
        };
        const search = async () => {
          const wanted = typed = input.value.trim();
          if (!wanted) return;
          list.replaceChildren(element("p", { className: "hint", textContent: "찾고 있어요…" }));
          try {
            const { places } = await call("places", { query: wanted });
            if (typed !== wanted) return;
            results = places;
            showAll();
          } catch (error) {
            if (typed === wanted) list.replaceChildren(element("p", { className: "error-box" }, icon("alert"), element("span", { textContent: error.message })));
          }
        };
        form.onsubmit = (event) => { event.preventDefault(); search(); };
        return { nodes: [form, ...extra, list], ready: () => { if (typed && !results) search(); else { showAll(); if (!typed) input.focus(); } } };
      },
    };
  }

  const HERE = "현재 위치";
  const whereAmI = async () => { const { x, y, accuracy } = await locate(); return { name: HERE, x, y, rough: accuracy > 500 }; };
  const home = (to, arriveBy) => placeSearch({ title: "어디로 가세요?", query: to, onPick: (place) => { remember(place); go(chooseStart(place, arriveBy)); } });

  /** 챗봇에서 말한 곳으로 시작한다. 이름이 맞는 곳은 바로 정하고, 아니면 목록에서 고르게 한다. 출발지를 말하지 않았으면 내 위치에서 찾는다. 정한 뒤에도 바꿀 수 있다. */
  function start(from, to, arriveBy) {
    from ||= HERE;
    if (!to) return [home(to, arriveBy)];
    const find = async (name) => name === HERE ? whereAmI().catch(() => null) : samePlace((await call("places", { query: name })).places, name);
    return [home(to, arriveBy), {
      title: `${to}까지`,
      draw: async () => {
        const [a, b] = await Promise.all([find(from), find(to)]);
        const show = (start, end) => { remember(end); return results(start, end, arriveBy); };
        const pickStart = (end) => placeSearch({ title: "어디서 출발하세요?", query: from, onPick: (p) => go(show(p, end)) });
        replace(a && b ? show(a, b) : b ? (from === HERE ? chooseStart(b, arriveBy) : pickStart(b)) : placeSearch({ title: "어디로 가세요?", query: to, onPick: (p) => go(a ? show(a, p) : from === HERE ? chooseStart(p, arriveBy) : pickStart(p)) }));
        return { nodes: [] };
      },
    }];
  }

  /** 언제까지 도착해야 하는지 정하는 화면 */
  const chooseTime = (arriveBy, onPick) => ({
    title: "언제까지 도착해야 하세요?",
    draw: () => {
      const local = (ms) => `${kstDate(ms)}T${kstTime(ms)}`, now = Date.now(); // 어느 나라에서 열어도 한국 시간이다.
      const input = element("input", { type: "datetime-local", value: local(arriveBy ?? Math.ceil((now + 3_600_000) / 600_000) * 600_000), min: local(now), max: local(now + 13 * 86_400_000), required: true });
      input.setAttribute("aria-label", "도착해야 하는 시간");
      const message = element("p", { className: "hint" }), form = element("form", { className: "row place-form" }, input, element("button", { className: "primary", textContent: "정하기" }));
      message.setAttribute("role", "status");
      form.onsubmit = (event) => {
        event.preventDefault();
        const at = Date.parse(`${input.value}:00+09:00`);
        if (at > Date.now()) onPick(at); else message.textContent = "지금보다 뒤의 시간을 골라 주세요.";
      };
      return { nodes: [element("p", { className: "about" }, icon("clock"), element("span", { textContent: `${SPARE}분 일찍 도착하도록 출발 시간을 알려드려요` })), form, message,
        ...(arriveBy ? [button("시간 정하지 않고 지금 출발", () => onPick(null), "wide")] : [])] };
    },
  });

  /** 출발지는 현재 위치가 기본이다. 위치를 쓸 수 없으면 직접 고른다. */
  const chooseStart = (to, arriveBy) => ({
    title: "어디서 출발하세요?",
    draw: () => {
      const message = element("p", { className: "hint" });
      message.setAttribute("role", "status");
      const here = element("button", { type: "button", className: "card", onclick: async () => {
        here.disabled = true;
        message.textContent = "위치를 확인하고 있어요…";
        try {
          const from = await whereAmI();
          if (here.isConnected) go(results(from, to, arriveBy));
        } catch (error) {
          message.textContent = error.message;
        }
        here.disabled = false;
      } }, element("span", { className: "disc soft" }, icon("target")), element("strong", { textContent: "현재 위치에서" }), detail("길을 찾을 때 위치를 카카오에 보내요"), icon("next"));
      const other = element("button", { type: "button", className: "card", onclick: () => go(placeSearch({ title: "어디서 출발하세요?", onPick: (from) => go(results(from, to, arriveBy)) })) },
        element("span", { className: "disc soft" }, icon("search")), element("strong", { textContent: "다른 곳에서" }), detail("장소나 역 이름으로 찾기"), icon("next"));
      return { nodes: [element("p", { className: "about" }, icon("pin"), element("span", { textContent: `도착: ${to.name}` })), here, message, other] };
    },
  });

  /** 화면을 다시 그려도 지도는 그대로 두도록 화면마다 한 번만 만든다. */
  function preview(route, from, to, text) {
    const lines = hasMap && route ? mapLines(route, from, to) : [];
    return lines.length ? mapPreview(lines, text, () => go(mapScreen(lines))) : null;
  }

  /** 경로는 한 번만 받고, 도착 시간만 새로 묻는다. extra: 맨 위에 덧붙일 안내 */
  function results(from, to, arriveBy = null, found = null, extra = () => []) {
    let arrivals = null, checked = 0, map;
    async function update() {
      const ids = firstStops(found.routes);
      if (ids.length) arrivals = (await call("stop_arrivals", { stop_ids: ids }).catch(() => ({ stops: {} }))).stops;
      else arrivals = {};
      checked = Date.now();
    }
    const state = { from, to, arriveBy, arrivals: () => arrivals, checked: () => checked, update };
    return {
      title: `${to.name}까지`,
      draw: async () => {
        if (!found) {
          const [data, answer] = await Promise.all([loadRoutes(), call("directions", { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } })]);
          found = { url: answer.url, routes: answer.routes.map((r) => prepare(data, r, from, to)) };
        }
        map ??= preview(found.routes[0], from, to, found.routes.length > 1 ? "첫 번째 길 크게 보기" : "지도 크게 보기");
        const list = element("div", { className: "routes" });
        const show = () => list.replaceChildren(...found.routes.map((route) => routeCard(route, state)));
        show();
        const again = withIcon(button("도착 시간 새로고침", async () => { again.disabled = true; await update(); again.disabled = false; show(); }, "wide"), "refresh");
        const source = element("p", { className: "hint source" }, "경로: 카카오맵 · ");
        if (found.url) source.append(element("a", { href: found.url, target: "_blank", rel: "noopener", textContent: "지도로 보기" }));
        const change = (name, text, screen) => withIcon(button(text, () => go(screen())), name), redo = (...args) => back(results(...args)); // 고른 뒤에는 고르는 화면을 남기지 않는다.
        const options = element("div", { className: "chips" },
          change("target", `출발: ${from.name}`, () => placeSearch({ title: "어디서 출발하세요?", onPick: (p) => redo(p, to, arriveBy) })),
          change("pin", `도착: ${to.name}`, () => placeSearch({ title: "어디로 가세요?", onPick: (p) => { remember(p); redo(from, p, arriveBy); } })),
          change("clock", arriveBy ? `${when(arriveBy, Date.now())}까지 도착` : "도착 시간 정하기", () => chooseTime(arriveBy, (at) => redo(from, to, at, found))));
        const rough = from.rough ? [element("p", { className: "hint", textContent: "현재 위치가 정확하지 않을 수 있어요. 경로가 이상하면 뒤로 가서 출발지를 직접 골라 주세요." })] : [];
        return {
          nodes: [options, ...extra(), ...rough, ...(map ? [map.node] : []), list, ...(arriveBy ? [] : [again]), source],
          ready: async () => { map?.start(); if (!arriveBy && Date.now() - checked > 30_000) { await update(); if (list.isConnected) show(); } },
        };
      },
    };
  }

  const vehicleBadge = (step) => step.type === "SUBWAY"
    ? badge(step.subway ? `${step.subway.line}호선` : step.vehicles[0] ?? "지하철", step.subway ? `line${step.subway.line}` : "")
    : badge(`${step.vehicles.slice(0, 2).join(", ")}번${step.vehicles.length > 2 ? ` 외 ${step.vehicles.length - 2}` : ""}`, "live");
  const optionName = (o) => o.kind === "bus" ? `${o.bus.routeNo}번` : `${o.train.terminal}행`;
  const optionTime = (o, now) => minutesText((o.at - now) / 60_000);

  /** 처음 탈 것이 언제 오는지 한 줄로 */
  function headline(first, now, waiting) {
    if (!first) return "걸어서 가는 길이에요";
    if (first.next) return `${optionName(first.next)} ${optionTime(first.next, now).replace(/뒤$/, "뒤 도착")} (${kstTime(first.next.at)})`;
    if (first.options.length) return `${optionName(first.options.at(-1))} ${optionTime(first.options.at(-1), now)} · 놓칠 수 있어요`;
    if (waiting && first.step.buses.length) return "도착 시간 확인 중…";
    return first.unknown || first.step.type === "SUBWAY" ? "도착 시간은 눌러서 확인" : "지금 오는 버스가 없어요";
  }

  /** 도착 시간을 정했을 때 언제 나가야 하는지 */
  function departure(route, state) {
    const trip = state.arriveBy && toTrip(route, state.from, state.to, state.arriveBy), now = Date.now();
    if (!trip) return null;
    const at = latestDeparture(trip), late = at === null || at <= now, end = arriveIfLeaving(trip, late ? now : at);
    return { at: late ? now : at, late, end, text: !late ? `${when(at, now)}에 출발하세요` : end !== null && end <= state.arriveBy ? "지금 바로 출발하세요" : "지금 출발해도 늦을 수 있어요" };
  }

  function routeCard(route, state) {
    const now = Date.now(), leave = departure(route, state), { first, end } = leave ? { end: leave.end } : plan(route.steps, state.arrivals(), now);
    const parts = route.steps.map((s) => s.type === "WALKING" ? element("span", { className: "walk" }, icon("walk"), `${atLeastOne(s.minutes)}분`) : vehicleBadge(s));
    return element("button", { type: "button", className: "route", onclick: () => go(steps(route, state)) },
      element("span", { className: "route-head" }, element("strong", { textContent: duration(route.minutes) }),
        detail([end && `${kstTime(end)}쯤 도착`, route.transfers ? `환승 ${route.transfers}번` : "환승 없음", route.fare && `${route.fare.toLocaleString("ko-KR")}원`].filter(Boolean).join(" · ")), icon("next")),
      element("span", { className: "parts" }, ...parts),
      element("span", { className: "coming" }, icon("clock"), leave ? leave.text : state.arriveBy ? "출발 시간을 계산할 수 없는 길이에요" : headline(first, now, state.arrivals() === null)));
  }

  const steps = (route, state, map = preview(route, state.from, state.to, "지도 크게 보기")) => ({
    title: `${state.to.name}까지`,
    draw: async () => {
      const now = Date.now(), leave = departure(route, state), { legs, first, end } = plan(route.steps, leave ? null : state.arrivals(), leave?.at ?? now);
      const trip = toTrip(route, state.from, state.to, state.arriveBy), lines = mapLines(route, state.from, state.to);
      const follow = trip ? [element("div", { className: "follow" }, ...reserveButton("", "trip_start", { trip, map: lines }, leave && !leave.late ? `${when(leave.at, now)} 출발 알림 예약` : "이 길로 출발 · 알림 받기")),
        element("p", { className: "hint", textContent: "탈 때, 내릴 때, 갈아탈 때마다 알려드려요. 갈아탈 차는 앞차에서 내리는 시각에 맞춰 찾아요." })] : [];
      const busGuess = leave && trip?.legs.some((l) => l.kind === "bus") ? ` 버스는 ${BUS_WAIT}분 기다린다고 보고 계산했어요.` : "";
      const items = legs.map((leg) => element("li", { className: leg.step.type === "WALKING" ? "walking" : leg.step.subway ? `line${leg.step.subway.line}` : "riding" },
        ...(leg.step.type === "WALKING" ? walking(leg, legs, state) : riding(leg, leg === first && !state.arriveBy, now))));
      const again = withIcon(button("도착 시간 새로고침", async () => { again.disabled = true; await state.update(); render(); }, "wide"), "refresh");
      return {
        nodes: [element("p", { className: "about" }, icon("clock"), element("span", { textContent: leave ? `${leave.text}. ${leave.end ? `${kstTime(leave.end)}쯤 도착해요 (${kstTime(state.arriveBy)} 약속).` : ""}${busGuess}` : end ? `지금 출발하면 ${kstTime(end)}쯤 도착해요` : `보통 ${duration(route.minutes)} 걸려요` })),
          ...follow, ...(map ? [map.node] : []), element("ol", { className: "legs" }, element("li", { className: "edge" }, element("strong", { textContent: state.from.name })), ...items, element("li", { className: "edge" }, element("strong", { textContent: state.to.name }))), ...(leave ? [] : [again])],
        ready: async () => { map?.start(); if (!state.arriveBy && Date.now() - state.checked() > 30_000) { await state.update(); if (again.isConnected) render(); } },
      };
    },
  });

  function walking(leg, legs, state) {
    const next = legs[legs.indexOf(leg) + 1]?.step, target = next ? boardingName(next) : state.to.name;
    const meters = Math.round(leg.step.meters / 10) * 10;
    return [element("strong", { textContent: `걸어서 ${leg.step.guess ? "약 " : ""}${atLeastOne(leg.step.minutes)}분` }), detail(`${target}까지${meters ? ` ${meters}m` : ""}`)];
  }

  const boardingName = (step) => step.subway ? `${step.subway.station}역` : step.stops[0] ?? "타는 곳";
  const leavingName = (step) => step.subway ? `${step.subway.to}역` : step.stops.at(-1) ?? "내리는 곳";

  function riding({ step, options, next, unknown }, isFirst, now) {
    const count = step.stops.length - 1;
    const nodes = [element("span", { className: "ride" }, vehicleBadge(step), element("strong", { textContent: `${boardingName(step)}에서 타기` })),
      detail(`${leavingName(step)}에서 내리기 · ${count > 0 ? `${count}정거장 · ` : ""}${atLeastOne(step.minutes)}분`)];
    if (isFirst && options.length) {
      nodes.push(element("ul", { className: "vehicles" }, ...options.slice(0, 4).map((o) => {
        const late = o.late ? [element("span", { className: "pill warn", textContent: "걸어가면 놓칠 수 있어요" })] : [];
        if (o.kind === "subway") {
          const t = o.train;
          return vehicleRow(optionTime(o, now), [element("b", { textContent: `${kstTime(t.at)} 도착 · ${t.terminal}행` }), "시간표 기준"], `${kstTime(t.at)} ${t.terminal}행`, "subway_alert", { station: t.station, line: t.line, train_no: t.trainNo, at: t.at });
        }
        const { bus } = o, { route, stop, direction } = bus.match;
        return vehicleRow(optionTime(o, now), [element("b", { textContent: `${kstTime(o.at)}쯤 도착 · ${bus.routeNo}번` }), stop.name, `실시간 · 지금 ${bus.location}`, ...late], `${bus.routeNo}번 ${optionTime(o, now)}`, "bus_alert",
          { route_no: route.route_no, variant: bus.variant || route.variant, stop_id: stop.id, vehicle: bus.vehicle, ...(bus.shared && { direction: direction.dir }) });
      })));
    } else if (!isFirst && next) {
      nodes.push(element("p", { className: "later" }, icon("clock"), `${kstTime(next.at)} ${next.train.terminal}행을 탈 수 있어요 (예상, 시간표 기준)`));
    } else if (isFirst && step.type === "BUS" && step.buses.length && !unknown) {
      nodes.push(element("p", { className: "later" }, icon("clock"), "지금 오는 버스가 없어요. 운행 시간이 아닐 수 있어요."));
    }
    const { subway } = step, open = subway ? [button("다른 열차 보기", () => go(subwayTrains(subway.station, subway.line, subway.toward, subway.to)))]
      : isFirst && !unknown ? [] : step.buses.slice(0, 4).map((b) => button(`${b.route.route_no}번 도착 시간`, () => go(busStop(b.route, b.direction, b.stop))));
    if (open.length) nodes.push(element("div", { className: "chips" }, ...open));
    else if (!options.length && !subway && !step.buses.length) nodes.push(detail("이 구간은 도착 시간을 알 수 없어요."));
    return nodes;
  }

  /** 이미 알아낸 내 위치에서 찾는다. */
  const fromHere = ({ x, y, accuracy }, to, extra) => results({ name: HERE, x, y, rough: accuracy > 500 }, to, null, null, extra);

  return { start, chooseStart, placeSearch, remember, fromHere };
}
