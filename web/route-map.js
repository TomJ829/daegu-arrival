// 고른 경로를 카카오맵에 그리고, 지금 어디로 가야 하는지 알려주는 화면
import * as config from "./config.js";
import { guide } from "./directions.js";
import { icon } from "./icons.js";

const KEY = config.KAKAO_MAP_KEY ?? ""; // 공개되는 키다. 카카오에 등록한 주소에서만 쓸 수 있다.
export const hasMap = Boolean(KEY);
const COLORS = { bus: "#1d5fd6", walk: "#424654", 1: "#d93f5c", 2: "#00a67c", 3: "#f2a900" };

for (const old of ["trip-maps", "route-maps"]) localStorage.removeItem(old); // 길 모양을 기기에 저장하던 예전 기록

let sdk = null;
const loadSdk = () => sdk ??= new Promise((resolve, reject) => {
  const script = document.createElement("script");
  const fail = () => { sdk = null; script.remove(); reject(new Error("지도를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.")); };
  script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(KEY)}&autoload=false`;
  script.onload = () => window.kakao?.maps ? window.kakao.maps.load(() => resolve(window.kakao.maps)) : fail();
  script.onerror = fail;
  document.head.append(script);
});

export function createMaps({ element, button, withIcon, call }) {
  const point = ([x, y]) => ({ x, y }), walks = new Map(); // 같은 길을 미리보기와 큰 지도에서 두 번 묻지 않는다.
  /** 걷는 길은 지도를 그릴 때 받는다. 못 받으면 곧게 이은 점선으로 둔다. */
  const withWalks = (given) => Promise.all(given.map(async (line) => {
    if (line.kind !== "walk" || !line.rough) return line;
    const ends = [line.path[0], line.path.at(-1)], key = ends.join();
    if (!walks.has(key)) walks.set(key, call("walk", { from: point(ends[0]), to: point(ends[1]) }).catch(() => { walks.delete(key); return {}; }));
    const { path } = await walks.get(key);
    return path?.length > 1 ? { ...line, path: [ends[0], ...path, ends[1]], rough: false } : line;
  }));
  const placer = (maps) => ([x, y]) => new maps.LatLng(y, x);

  function drawRoute(maps, map, lines) {
    const at = placer(maps);
    const pin = (point, text, className) => new maps.CustomOverlay({ map, position: at(point), yAnchor: 1, zIndex: 2, content: element("div", { className: `map-pin ${className}`, textContent: text }) });
    for (const line of lines) {
      const path = line.path.map(at), walk = line.kind === "walk", dashed = walk || line.rough;
      if (!dashed) new maps.Polyline({ map, path, strokeWeight: 10, strokeColor: "#ffffff", strokeOpacity: 0.9 }); // 도로와 구분되게 흰 테두리를 깐다.
      new maps.Polyline({ map, path, strokeWeight: dashed ? 5 : 6, strokeColor: COLORS[line.line ?? line.kind], strokeOpacity: 1, strokeStyle: dashed ? "shortdash" : "solid" });
      if (!walk) {
        pin(line.path[0], `${line.name} 타기`, line.line ? `line${line.line}` : "bus");
        pin(line.path.at(-1), "내리기", "off");
      }
    }
    pin(lines[0].path[0], "출발", "edge");
    pin(lines.at(-1).path.at(-1), "도착", "edge");
  }
  function showAll(maps, map, paths, padding) {
    const bounds = new maps.LatLngBounds();
    paths.flat().forEach((p) => bounds.extend(placer(maps)(p)));
    map.setBounds(bounds, ...padding);
  }

  /** 다른 화면 안에 넣는 작은 지도. 누르면 큰 지도를 연다. 움직이지 않으므로 화면을 넘기는 손가락을 막지 않는다.
   *  start는 화면에 붙인 뒤에 부른다. 여러 번 불러도 한 번만 그린다. */
  function mapPreview(given, text, onOpen) {
    const node = element("div", { className: "map-preview" });
    let started = false;
    async function start() {
      if (started) return;
      started = true;
      const canvas = element("div", { className: "kakao-map" });
      node.replaceChildren(element("p", { className: "hint", textContent: "지도를 불러오고 있어요…" }));
      try {
        const [maps, lines] = await Promise.all([loadSdk(), withWalks(given)]);
        node.replaceChildren(canvas, withIcon(button(text, null, "map-open"), "pin"));
        node.onclick = onOpen; // 지도의 아무 곳이나 눌러도 열린다. 버튼을 누른 것도 여기로 온다.
        const map = new maps.Map(canvas, { center: placer(maps)(lines[0].path[0]), level: 5, draggable: false, scrollwheel: false, disableDoubleClickZoom: true });
        drawRoute(maps, map, lines);
        new ResizeObserver(() => {
          if (!canvas.clientWidth) return;
          map.relayout();
          showAll(maps, map, lines.map((l) => l.path), [44, 40, 20, 40]);
        }).observe(canvas); // 처음 한 번은 바로 불린다.
      } catch (error) {
        started = false;
        node.onclick = null;
        node.replaceChildren(element("p", { className: "hint", textContent: error.message }), withIcon(button("지도 다시 불러오기", start), "refresh"));
      }
    }
    return { node, start };
  }

  /** lines: directions.js의 mapLines 결과 */
  const mapScreen = (given) => ({
    title: `${given.at(-1).to}까지`,
    draw: async () => {
      const [maps, lines] = await Promise.all([loadSdk(), withWalks(given)]), at = placer(maps);
      const now = element("strong", { textContent: `${lines[0].from}에서 출발` }), more = element("span", { className: "detail", textContent: "내 위치를 찾고 있어요…" });
      const banner = element("div", { className: "guide" }, icon("walk"), element("div", {}, now, more));
      banner.setAttribute("role", "status");
      const walkLink = element("a", { className: "walk-link", target: "_blank", rel: "noopener", textContent: "카카오맵으로 걷는 길 안내", hidden: true });
      const canvas = element("div", { className: "kakao-map" }), box = element("div", { className: "map-box" }, canvas);
      let map, me = null, dot = null, following = false;

      const fit = (paths) => {
        following = false;
        showAll(maps, map, paths, [48, 48, 72, 48]);
      };
      const toMe = () => {
        if (!me) return void (more.textContent = "아직 내 위치를 몰라요. 위치 사용을 허용했는지 확인해 주세요.");
        following = true;
        if (map.getLevel() > 4) map.setLevel(3);
        map.setCenter(at([me.x, me.y]));
      };
      const legs = element("div", { className: "chips map-legs" }, ...lines.map((line) => withIcon(button(line.label, () => fit([line.path])), line.kind === "walk" ? "walk" : line.kind)));
      box.append(element("div", { className: "map-controls" }, button("전체", () => fit(lines.map((l) => l.path))), withIcon(button("내 위치", toMe), "target")));

      function moved({ coords }) {
        me = { x: coords.longitude, y: coords.latitude };
        const position = at([me.x, me.y]);
        if (dot) dot.setPosition(position);
        else dot = new maps.CustomOverlay({ map, position, yAnchor: 0.5, zIndex: 3, content: element("div", { className: "map-me", ariaLabel: "내 위치" }) });
        if (following) map.setCenter(position);
        const g = guide(lines, me);
        now.textContent = g.text;
        more.textContent = coords.accuracy > 200 ? `${g.detail} (위치가 정확하지 않을 수 있어요)` : g.detail;
        banner.querySelector(".icon").replaceWith(icon(g.icon));
        walkLink.hidden = !g.walkTo;
        if (g.walkTo) {
          const spot = (name, [x, y]) => `${encodeURIComponent(name.replaceAll(",", " "))},${y},${x}`;
          walkLink.href = `https://map.kakao.com/link/by/walk/${spot("내 위치", [me.x, me.y])}/${spot(g.walkTo.name, g.walkTo.point)}`;
        }
      }

      const unsure = lines.some((l) => l.rough) ? [element("p", { className: "hint", textContent: "길 모양을 모르는 곳은 두 곳을 곧게 이은 점선이에요. 실제 길과 달라요." })] : [];
      return {
        nodes: [banner, walkLink, ...unsure, legs, box],
        ready: () => {
          map = new maps.Map(canvas, { center: at(lines[0].path[0]), level: 5 });
          maps.event.addListener(map, "dragstart", () => { following = false; }); // 지도를 옮겨 보는 동안에는 따라가지 않는다.
          drawRoute(maps, map, lines);
          fit(lines.map((l) => l.path));
          const resized = new ResizeObserver(() => map.relayout());
          resized.observe(canvas);
          const watching = navigator.geolocation?.watchPosition(moved, (error) => {
            if (!me) more.textContent = error.code === 1 ? "위치 사용이 꺼져 있어요. 브라우저 설정에서 허용하면 내 위치가 보여요." : "내 위치를 확인하지 못했어요.";
          }, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5_000 });
          if (watching === undefined) more.textContent = "이 브라우저에서는 내 위치를 알 수 없어요.";
          // 화면을 떠나면 위치 확인을 멈춘다.
          const gone = setInterval(() => {
            if (canvas.isConnected && canvas.closest("dialog")?.open) return;
            clearInterval(gone);
            resized.disconnect();
            if (watching !== undefined) navigator.geolocation.clearWatch(watching);
          }, 1000);
        },
      };
    },
  });
  return { mapScreen, mapPreview };
}
