// 대구 지하철 1~3호선 노선도. 실제 거리가 아니라 읽고 누르기 쉽게 편 그림이다.
import { positions } from "./lib/subway.js";
import { LINES } from "./stations.js";

// 꺾이는 역의 위치. 사이의 역은 같은 간격으로 놓는다. label: 이 역까지 가는 구간의 이름 위치(alt는 위아래 번갈아)
const ANCHORS = {
  1: [["설화명곡", -400, 682], ["안지랑", 0, 282, "right"], ["명덕", 0, 90, "left"], ["반월당", 0, 0, "left"], ["대구", 0, -130, "right"], ["칠성시장", 50, -190, "above"], ["해안", 434, -190, "alt"], ["하양", 434, -630, "right"]],
  2: [["문양", -330, -440], ["두류", -330, 0, "left"], ["청라언덕", -120, 0, "alt"], ["반월당", 0, 0, "alt"], ["담티", 430, 0, "alt"], ["영남대", 430, 352, "right"]],
  3: [["칠곡경대병원", -120, -748], ["청라언덕", -120, 0, "left"], ["남산", -120, 90, "left"], ["명덕", 0, 90, "alt"], ["수성시장", 210, 90, "alt"], ["용지", 210, 398, "right"]],
};
// 노선이 겹치거나 꺾이는 곳은 빈자리에 이름을 둔다.
const LABELS = { 반월당: "corner-down", 명덕: "corner-down", 청라언덕: "corner-down", 안지랑: "right", 해안: "right", 담티: "right", 수성시장: "right", 두류: "left", 설화명곡: "right", 문양: "left", 칠곡경대병원: "left" };
const OFFSETS = {
  left: [-13, 5, "end"], right: [13, 5, "start"], above: [0, -14, "middle"], below: [0, 25, "middle"], "corner-down": [12, 27, "start"],
};
export const VIEW = { x: -455, y: -855, width: 1010, height: 1645 };
// 전체를 볼 때 크게 보여줄 역의 이름 자리
const KEY_LABELS = { 설화명곡: [16, 8, "start"], 하양: [0, -16, "middle"], 문양: [16, 8, "start"], 영남대: [0, 28, "middle"], 칠곡경대병원: [16, 8, "start"], 용지: [0, 28, "middle"], 반월당: [14, -10, "start"], 청라언덕: [-14, -10, "end"], 명덕: [14, 24, "start"], 동대구: [0, -14, "middle"] };

export const linesOf = (station) => Object.keys(LINES).filter((line) => LINES[line].includes(station));

/** 한 번에 가는 노선. 없으면 갈아탈 수 있는 역을 준다. */
export function connect(from, to) {
  const line = linesOf(from).find((l) => LINES[l].includes(to));
  if (line) return { line, toward: LINES[line].indexOf(to) > LINES[line].indexOf(from) ? LINES[line].at(-1) : LINES[line][0] };
  return { via: [...new Set(linesOf(from).flatMap((l) => LINES[l].filter((s) => linesOf(s).some((other) => linesOf(to).includes(other)))))] };
}

/** 모든 역의 위치와 이름 자리. 환승역은 한 번만 나온다. */
export function layout() {
  const stations = new Map(), paths = {};
  for (const [line, anchors] of Object.entries(ANCHORS)) {
    const names = LINES[line];
    paths[line] = anchors.map(([, x, y]) => [x, y]);
    anchors.forEach(([name, x, y, label], i) => {
      const [fromName, fromX, fromY] = anchors[i - 1] ?? [name, x, y];
      const from = names.indexOf(fromName), to = names.indexOf(name);
      for (let k = i ? from + 1 : to; k <= to; k++) {
        const t = to === from ? 1 : (k - from) / (to - from);
        const side = LABELS[names[k]] ?? (label === "alt" ? (k % 2 ? "above" : "below") : label);
        if (!stations.has(names[k])) stations.set(names[k], { name: names[k], x: fromX + (x - fromX) * t, y: fromY + (y - fromY) * t, side });
      }
    });
  }
  return { stations: [...stations.values()], paths };
}

/** 끌어서 움직이고 휠, 두 손가락, 버튼으로 확대하는 노선도. ready()는 화면에 붙인 뒤에 부른다. */
export function createMap(onPick) {
  const svg = (tag, attributes, ...children) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  };
  const { stations, paths } = layout();
  const map = svg("svg", { class: "map", viewBox: `${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`, role: "group", "aria-label": "대구 지하철 노선도" });
  for (const [line, points] of Object.entries(paths)) {
    map.append(svg("polyline", { class: `rail line${line}`, points: points.map((p) => p.join()).join(" ") }));
    const [x, y] = points[0], dy = line === "1" ? 24 : -24;
    map.append(svg("g", { transform: `translate(${x} ${y})` }, svg("g", { class: `line-name line${line}` },
      svg("rect", { x: -23, y: dy - 10, width: 46, height: 20, rx: 10 }), svg("text", { y: dy + 4.5, "text-anchor": "middle" }, `${line}호선`))));
  }
  for (const { name, x, y, side } of stations) {
    const lines = linesOf(name), [dx, dy, anchor] = OFFSETS[side], width = name.length * 13 + 10;
    const left = anchor === "start" ? dx - 5 : anchor === "end" ? dx - width + 5 : -width / 2;
    const node = svg("g", { class: `station line${lines[0]}${lines.length > 1 ? " transfer" : ""}`, transform: `translate(${x} ${y})`, role: "button", tabindex: 0, "aria-label": `${name}역 ${lines.join(", ")}호선` },
      svg("rect", { class: "hit", x: -20, y: -20, width: 40, height: 40 }), // 손가락으로 누르기 쉽게 넓힌 자리
      svg("rect", { class: "hit", x: left, y: dy - 17, width, height: 24 }),
      ...(lines.length > 1 ? [svg("circle", { r: 10 }), svg("circle", { class: "core", r: 4.5 })] : [svg("circle", { r: 6 })]),
      svg("text", { class: "near", x: dx, y: dy, "text-anchor": anchor }, name),
      ...(KEY_LABELS[name] ? [svg("text", { class: "key", x: KEY_LABELS[name][0], y: KEY_LABELS[name][1], "text-anchor": KEY_LABELS[name][2] }, name)] : []));
    node.addEventListener("click", () => onPick(name));
    node.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(name); } });
    map.append(node);
  }

  // 열차: 앞에서 본 전동차 그림과 진행 방향을 가리키는 작은 세모. 마주 오는 열차와 겹치지 않게 진행 방향의 오른쪽으로 비켜 그린다.
  const trains = svg("g", { class: "trains", "aria-hidden": "true" }), at = Object.fromEntries(stations.map((s) => [s.name, s]));
  map.append(trains);
  function drawTrains() {
    trains.replaceChildren(...Object.keys(LINES).flatMap((line) => positions(line, Date.now()).map(({ from, to, progress }) => {
      const a = at[from], b = at[to], angle = Math.atan2(b.y - a.y, b.x - a.x);
      const x = a.x + (b.x - a.x) * progress, y = a.y + (b.y - a.y) * progress;
      return svg("g", { class: `train line${line}`, transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` },
        svg("g", { class: "train-body" }, // 멀리서 볼 때는 CSS가 이 묶음을 키운다.
          svg("path", { class: "heading", d: "M12 5 17.500 9 12 13z", transform: `rotate(${(angle * 180 / Math.PI).toFixed(0)})` }),
          svg("g", { transform: `translate(${(-Math.sin(angle) * 9).toFixed(1)} ${(Math.cos(angle) * 9).toFixed(1)})` },
            svg("rect", { class: "shell", x: -9, y: -9, width: 18, height: 18, rx: 5 }),
            svg("rect", { class: "window", x: -5, y: -5, width: 10, height: 5, rx: 1.2 }),
            svg("circle", { class: "window", cx: -3, cy: 3.5, r: 1.2 }), svg("circle", { class: "window", cx: 3, cy: 3.5, r: 1.2 }))));
    })));
  }

  let view = { x: 0, y: 0, w: VIEW.width }, moved = false;
  const pointers = new Map();
  const ratio = () => map.clientHeight / map.clientWidth || 1;
  const widest = () => Math.max(VIEW.width, VIEW.height / ratio()); // 전체가 보이는 크기
  function apply() {
    view.w = Math.min(Math.max(view.w, map.clientWidth / 2.5), widest());
    const h = view.w * ratio(), clamp = (v, low, size, whole) => size >= whole ? low - (size - whole) / 2 : Math.min(Math.max(v, low), low + whole - size);
    view.x = clamp(view.x, VIEW.x, view.w, VIEW.width);
    view.y = clamp(view.y, VIEW.y, h, VIEW.height);
    map.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${h}`);
    const shrunk = view.w / (map.clientWidth || view.w); // 1보다 크면 원래보다 작게 보이는 중
    map.classList.toggle("far", shrunk > 1.7);
    map.style.setProperty("--zoom", Math.max(shrunk, 1)); // 멀리서 볼 때는 열차와 중요한 이름을 키워 알아볼 수 있게 한다.
  }
  const center = (x, y, w) => { view = { x: x - w / 2, y: y - w * ratio() / 2, w }; apply(); };
  /** 화면의 한 점(clientX, clientY)을 붙잡고 확대한다. */
  function zoom(factor, clientX, clientY) {
    const box = map.getBoundingClientRect(), px = clientX === undefined ? 0.5 : (clientX - box.left) / box.width, py = clientY === undefined ? 0.5 : (clientY - box.top) / box.height;
    const w = Math.min(Math.max(view.w / factor, map.clientWidth / 2.5), widest());
    view = { x: view.x + (view.w - w) * px, y: view.y + (view.w - w) * ratio() * py, w };
    apply();
  }
  map.addEventListener("wheel", (event) => { event.preventDefault(); zoom(Math.exp(-event.deltaY / 500), event.clientX, event.clientY); }, { passive: false });
  map.addEventListener("pointerdown", (event) => { if (!pointers.size) moved = false; pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY }); });
  map.addEventListener("pointermove", (event) => {
    const p = pointers.get(event.pointerId);
    if (!p) return;
    const spread = () => { const [a, b] = [...pointers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    // 손가락이 조금 떨린 것은 누른 것으로 본다.
    if (!moved && pointers.size < 2 && Math.hypot(event.clientX - p.startX, event.clientY - p.startY) < 8) return;
    if (!moved) { moved = true; map.setPointerCapture(event.pointerId); }
    const before = pointers.size > 1 ? spread() : p, from = { x: before.x, y: before.y, d: before.d };
    p.x = event.clientX;
    p.y = event.clientY;
    const now = pointers.size > 1 ? spread() : p, scale = view.w / map.clientWidth;
    view.x -= (now.x - from.x) * scale;
    view.y -= (now.y - from.y) * scale;
    if (pointers.size > 1 && from.d) zoom(now.d / from.d, now.x, now.y);
    else apply();
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) map.addEventListener(type, (event) => pointers.delete(event.pointerId));
  map.addEventListener("click", (event) => { if (moved) { event.stopPropagation(); moved = false; } }, true); // 끌어서 움직인 것은 누른 것이 아니다.
  map.addEventListener("focusin", (event) => { // 키보드로 옮겨 다닐 때 보이는 곳으로 가져온다.
    const [x, y] = event.target.getAttribute("transform")?.match(/-?[\d.]+/g)?.map(Number) ?? [], h = view.w * ratio();
    if (event.target.matches(":focus-visible") && x !== undefined && (x < view.x || x > view.x + view.w || y < view.y || y > view.y + h)) center(x, y, view.w);
  });

  const control = (text, label, onclick) => {
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: text, onclick });
    button.setAttribute("aria-label", label);
    return button;
  };
  const controls = document.createElement("div"), node = document.createElement("div");
  controls.className = "map-controls";
  controls.append(control("+", "확대", () => zoom(1.4)), control("−", "축소", () => zoom(1 / 1.4)), control("전체", "노선도 전체 보기", () => center(0, 0, widest())));
  node.className = "map-box";
  node.append(map, controls);
  return {
    node,
    ready() {
      center(90, -40, Math.min(map.clientWidth, widest())); // 시내가 가운데에, 글자가 읽히는 크기로
      new ResizeObserver(apply).observe(map);
      drawTrains();
      const timer = setInterval(() => map.isConnected ? drawTrains() : clearInterval(timer), 1000);
    },
  };
}
