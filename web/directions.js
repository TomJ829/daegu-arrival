// 카카오 길찾기 결과를 우리 정류소와 시간표에 맞춘다. 화면과 상관없는 계산만 둔다.
import { nextArrivals } from "./lib/subway.js";
import { connect, linesOf } from "./map.js";
import { findRoute } from "./routes.js";

const WALK = 67; // 1분에 걷는 거리(m)
const squash = (text) => text.replace(/\s/g, "");

/** 두 지점 사이의 거리(m). 한 도시 안에서는 평면으로 계산해도 충분하다. */
export const distance = (a, b) => Math.hypot((a.x - b.x) * 111_320 * Math.cos(a.y * Math.PI / 180), (a.y - b.y) * 110_950);

const stationName = (name = "") => {
  const short = squash(name).replace(/\(.*?\)/g, "");
  return [short, short.replace(/역$/, "")].find((s) => linesOf(s).length) ?? "";
};

/** 버스 구간의 노선마다 타는 정류소를 찾는다. 이름은 서로 다를 수 있어 위치와 운행 순서로 맞춘다. */
export function matchBus(data, step) {
  if (!step.start || !step.end) return [];
  return step.vehicles.flatMap((name) => {
    const no = name.replace(/\(.*?\)|번$/g, ""), base = findRoute(data, no);
    if (!base) return [];
    let best = null;
    const variants = []; // 도착지까지 가는 갈래만 모은다.
    for (const { id } of base.variants) {
      const route = findRoute(data, no, id);
      let mine = null;
      for (const direction of route.directions) {
        let from = null;
        direction.stops.forEach((stop) => {
          const off = distance(stop, step.end); // 앞에서 탄 뒤에 나오는 정류소에서만 내릴 수 있다.
          if (from && off <= 300 && (!mine || from.far + off < mine.cost)) mine = { route, direction, stop: from.stop, cost: from.far + off };
          const far = distance(stop, step.start);
          if (far <= 200 && (!from || far < from.far)) from = { stop, far };
        });
      }
      if (!mine) continue;
      variants.push(id);
      if (!best || mine.cost < best.cost) best = mine;
    }
    return best ? [{ route: best.route, direction: best.direction, stop: best.stop, variants, others: base.variants.map((v) => v.id).filter((id) => !variants.includes(id)) }] : [];
  });
}

/** 지하철 구간의 타는 역과 방향. 대구 1~3호선이 아니면 null. */
export function matchSubway(step) {
  const station = stationName(step.stops[0]), to = stationName(step.stops.at(-1));
  if (!station || !to || station === to) return null;
  const { line, toward } = connect(station, to);
  return line ? { station, to, line, toward } : null;
}

/** 걷는 구간이 빠져 있으면 거리로 어림잡아 채우고, 타는 구간에 우리 정류소와 역을 붙인다. */
export function prepare(data, route, from, to) {
  const steps = route.steps.filter((s) => s.type !== "WALKING" || s.minutes >= 0.5).map((s) => ({ ...s, buses: s.type === "BUS" ? matchBus(data, s) : [], subway: s.type === "SUBWAY" ? matchSubway(s) : null }));
  const walk = (a, b) => {
    const meters = a && b ? distance(a, b) * 1.3 : 0; // 길을 따라 걸으므로 직선보다 조금 길다.
    return meters > 60 ? [{ type: "WALKING", minutes: meters / WALK, meters, stops: [], vehicles: [], buses: [], subway: null, guess: true, start: a, end: b }] : [];
  };
  if (steps.length && steps[0].type !== "WALKING") steps.unshift(...walk(from, steps[0].start));
  if (steps.length && steps.at(-1).type !== "WALKING") steps.push(...walk(steps.at(-1).end, to));
  return { ...route, steps };
}

/** 처음 탈 버스의 정류소. 한 번에 물어볼 수 있는 만큼만 고른다. */
export function firstStops(routes, limit = 3) {
  const ids = routes.flatMap(({ steps }) => (steps.find((s) => s.type !== "WALKING")?.buses ?? []).map((b) => b.stop.id));
  return [...new Set(ids)].slice(0, limit);
}

/** 종점처럼 양방향이 함께 쓰는 정류소인지. 그럴 때만 방향을 가려야 한다. */
const isShared = ({ route, stop }) => route.directions.flatMap((d) => d.stops).filter((s) => s.id === stop.id).length > 1;

/** 서버가 따라갈 수 있는 여정으로 바꾼다. 도착을 알 수 없는 구간이 있으면 null. */
export function toTrip(route, from, to, arrive_by = null) {
  const legs = [], name = (text) => text.trim().slice(0, 60);
  let walk = 0;
  for (const step of route.steps) {
    if (step.type === "WALKING") { walk += step.minutes; continue; }
    if (step.subway) legs.push({ kind: "subway", from: step.subway.station, to: step.subway.to, walk, minutes: step.minutes, buses: [] });
    else {
      const stops = [...new Set(step.buses.map((b) => b.stop.id))].slice(0, 2); // 하루 조회 한도를 아낀다.
      if (!stops.length) return null;
      legs.push({
        kind: "bus", from: name(step.stops[0] ?? step.buses[0].stop.name), to: name(step.stops.at(-1) ?? "내리는 곳"), walk, minutes: step.minutes,
        buses: step.buses.filter((b) => stops.includes(b.stop.id)).slice(0, 20).map((b) => ({ route_no: b.route.route_no, stop_id: b.stop.id, dir: isShared(b) ? b.direction.dir : null, skip: b.others })),
      });
    }
    walk = 0;
  }
  return legs.length ? { from: name(from.name), to: name(to.name), legs, walk_end: walk, arrive_by } : null;
}

/** 이 구간에 올 버스. arrivals는 정류소별 도착 정보. 아직 모르면 null. */
export function comingBuses(step, arrivals) {
  const known = step.buses.filter((b) => arrivals?.[b.stop.id]);
  if (!known.length) return null;
  return known.flatMap((b) => {
    const shared = isShared(b);
    return arrivals[b.stop.id].filter((a) => squash(a.routeNo) === squash(b.route.route_no) && a.minutes !== null && !b.others.includes(a.variant) && (!shared || a.direction === b.direction.dir))
      .map((a) => ({ ...a, match: b, shared }));
  }).sort((a, b) => a.minutes - b.minutes);
}

/**
 * 구간마다 언제 무엇을 타는지 계산한다. 시각(at)은 ms.
 * 나중에 갈아탈 버스는 아직 알 수 없으므로 그 뒤의 시각은 비워 둔다.
 */
export function plan(steps, arrivals, now) {
  let clock = now, ridden = false;
  const legs = steps.map((step) => {
    const ready = clock, leg = { step, ready, options: [], next: null };
    if (step.type === "WALKING") { if (clock !== null) clock += step.minutes * 60_000; return leg; }
    if (step.subway && ready !== null) {
      leg.options = nextArrivals(step.subway.station, ready, step.subway.to, 3).map((t) => ({ kind: "subway", at: t.at, train: t, late: false }));
    } else if (step.type === "BUS" && !ridden) {
      const buses = comingBuses(step, arrivals);
      leg.unknown = !buses;
      leg.options = (buses ?? []).map((bus) => ({ kind: "bus", at: now + bus.minutes * 60_000, bus, late: now + bus.minutes * 60_000 < ready }));
    }
    leg.next = leg.options.find((o) => !o.late) ?? null;
    ridden = true;
    clock = leg.next ? leg.next.at + step.minutes * 60_000 : null;
    return leg;
  });
  return { legs, first: legs.find((l) => l.step.type !== "WALKING") ?? null, end: clock };
}

/** 지도에 그릴 구간. 길 모양을 모르면 두 곳을 곧게 잇고 rough로 표시한다. */
export function mapLines(route, from, to) {
  const dot = (p) => [p.x, p.y], { steps } = route;
  const edges = steps.map((s) => s.path?.length > 1 ? s.path : s.start && s.end ? [dot(s.start), dot(s.end)] : null);
  return steps.map((s, i) => {
    const prev = steps[i - 1], next = steps[i + 1], walk = s.type === "WALKING";
    const path = edges[i] ?? [edges[i - 1]?.at(-1) ?? dot(from), edges[i + 1]?.[0] ?? dot(to)];
    const boards = (r) => r.subway ? `${r.subway.station}역` : r.stops[0] ?? "타는 곳", leaves = (r) => r.subway ? `${r.subway.to}역` : r.stops.at(-1) ?? "내리는 곳";
    const name = s.subway ? `${s.subway.line}호선` : walk ? "걷기" : `${s.vehicles[0] ?? "버스"}번${s.vehicles.length > 1 ? " 등" : ""}`;
    return {
      kind: walk ? "walk" : s.type === "SUBWAY" ? "subway" : "bus", line: s.subway ? Number(s.subway.line) : null, name, path, rough: !(s.path?.length > 1),
      label: walk ? `${Math.max(1, Math.round(s.minutes))}분` : name,
      from: walk ? prev ? leaves(prev) : from.name : boards(s), to: walk ? next ? boards(next) : to.name : leaves(s),
    };
  });
}

/** 점에서 길까지의 거리(m)와, 길을 따라 끝까지 남은 거리(m) */
function along(path, me) {
  const k = 111_320 * Math.cos(me.y * Math.PI / 180), flat = path.map(([x, y]) => [(x - me.x) * k, (y - me.y) * 110_950]);
  let best = { off: Infinity, left: 0 }, left = 0;
  for (let i = flat.length - 2; i >= 0; i--) {
    const [ax, ay] = flat[i], dx = flat[i + 1][0] - ax, dy = flat[i + 1][1] - ay, size = Math.hypot(dx, dy);
    const t = size ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / size ** 2)) : 0, off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { off, left: left + (1 - t) * size };
    left += size;
  }
  return { ...best, total: left };
}

const metersText = (m) => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)}m` : `${(m / 1000).toFixed(1)}km`;
const NEAR = 50; // 이만큼 가까우면 다 온 것으로 본다(m). 휴대폰 위치의 오차를 생각한 값이다.

/** 내 위치에서 다음에 할 일. walkTo가 있으면 그곳까지 걸어야 한다. */
export function guide(lines, me) {
  const spots = lines.map((l) => along(l.path, me));
  let i = spots.reduce((best, s, j) => s.off < spots[best].off ? j : best, 0);
  while (i + 1 < lines.length && spots[i].left < NEAR && spots[i + 1].off < NEAR) i++; // 구간이 만나는 곳에서는 다음 구간을 안내한다.
  const line = lines[i], { off, left, total } = spots[i], end = line.path.at(-1), last = i === lines.length - 1;
  const walk = (name, point, meters) => ({ icon: "walk", text: `${name}까지 걸어가세요`, detail: `약 ${metersText(meters)} · 걸어서 ${Math.max(1, Math.round(meters / WALK))}분`, walkTo: { name, point } });
  const direct = (point) => distance(me, { x: point[0], y: point[1] }) * 1.3;
  if (last && left < NEAR && off < NEAR) return { icon: "pin", text: `${line.to}에 도착했어요`, detail: "여기까지예요" };
  if (off > 300) {
    const first = lines[0], ride = first.kind === "walk" && lines[1] ? { name: first.to, point: first.path.at(-1) } : { name: first.kind === "walk" ? first.to : first.from, point: first.kind === "walk" ? first.path.at(-1) : first.path[0] };
    return { ...walk(ride.name, ride.point, direct(ride.point)), text: "경로에서 떨어져 있어요", detail: `${ride.name}까지 약 ${metersText(direct(ride.point))}` };
  }
  if (line.kind === "walk") return walk(line.to, end, Math.max(left * (line.rough ? 1.3 : 1), 0) + off);
  if (total - left < NEAR) return off < NEAR ? { icon: line.kind, text: `여기서 ${line.name} 타세요`, detail: `${line.to}에서 내려요` } : walk(line.from, line.path[0], direct(line.path[0]));
  return { icon: line.kind, text: `${line.to}에서 내리세요`, detail: `${line.name} 타고 약 ${metersText(left)} 남았어요` };
}
