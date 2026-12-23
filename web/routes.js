// 미리 받아 둔 전체 버스 노선. 처음 한 번만 내려받고, 서버를 기다리지 않고 정류소 목록을 보여준다.
let loading = null;
const squash = (text) => text.replace(/\s/g, "");

export function loadRoutes() {
  loading ??= fetch("routes.json").then((response) => {
    if (!response.ok) throw new Error(`routes.json ${response.status}`);
    return response.json();
  });
  loading.catch(() => loading = null); // 실패하면 다음에 다시 받는다.
  return loading;
}

/** 서버의 bus_route와 같은 모양으로 준다. 모르는 노선이면 null. */
export function findRoute({ stops, routes }, routeNo, variant) {
  const variants = routes.filter(([, no]) => squash(no) === squash(routeNo)).sort((a, b) => !!a[2] - !!b[2]);
  if (!variants.length) return null;
  const [id, no, , directions] = variants.find(([v]) => v === variant) ?? variants[0];
  return {
    route_no: no, variant: id, variants: variants.map(([v, , note]) => ({ id: v, note: note || "기본 노선" })),
    directions: Object.entries(directions).map(([dir, list]) => {
      const items = list.map((i) => { const [stop, name, number, x, y] = stops[i]; return { id: stop, name, no: number, x, y }; });
      return { dir, name: items.at(-1).name, stops: items };
    }),
  };
}

const metersBetween = (a, b) => Math.hypot((a.x - b.x) * 111_320 * Math.cos(a.y * Math.PI / 180), (a.y - b.y) * 110_950);

/** 갈아타지 않고 end 근처까지 가는 버스. here를 알면 그 근처에서 탈 수 있는 것만, 적게 걷는 순서로 준다. goals: 방향마다 내릴 정류소 */
export function busesTo({ stops, routes }, end, here = null, reach = 500) {
  const best = new Map(), goals = new Map(), spot = (i) => { const [id, name, , x, y] = stops[i]; return { id, name, x, y }; };
  const nearest = (list, point, limit) => list.reduce((found, i, order) => {
    const far = metersBetween(spot(i), point);
    return far <= limit && (!found || far < found.far) ? { ...spot(i), far, order } : found;
  }, null);
  for (const [variant, no, , directions] of routes) for (const [dir, list] of Object.entries(directions)) {
    const alight = nearest(list, end, reach);
    if (!alight?.order) continue; // 서지 않거나, 거기서 출발하는 방향이다.
    goals.set(variant, { ...goals.get(variant), [dir]: { id: alight.id, name: alight.name } });
    const board = here && nearest(list.slice(0, alight.order), here, 700);
    if (here && !board) continue;
    const walk = alight.far + (board?.far ?? 0), old = best.get(no);
    if (!old || walk < old.walk) best.set(no, { no, variant, dir, board, alight, walk, count: board ? alight.order - board.order : null });
  }
  return [...best.values()].map((b) => ({ ...b, goals: goals.get(b.variant) })).sort((a, b) => here ? a.walk - b.walk || a.count - b.count : a.no.localeCompare(b.no, "ko", { numeric: true }));
}

/** 번호를 치는 동안 보여줄 노선. 앞에서부터 맞는 것이 먼저 온다. */
export function suggestRoutes({ routes }, text, limit = 8) {
  const wanted = squash(text).replace(/번?(버스)?$/, "");
  if (!wanted) return [];
  const all = [...new Set(routes.map(([, no]) => no))].filter((no) => squash(no).includes(wanted));
  return all.sort((a, b) => squash(b).startsWith(wanted) - squash(a).startsWith(wanted) || a.length - b.length || a.localeCompare(b, "ko", { numeric: true })).slice(0, limit);
}

export const sameStops = (a, b) => JSON.stringify(a.directions.map((d) => d.stops.map((s) => s.id))) === JSON.stringify(b.directions.map((d) => d.stops.map((s) => s.id)));
