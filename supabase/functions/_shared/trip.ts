// 여정 알림: 출발 시각 계산과, 타고 내리고 갈아타는 순서를 따라가며 보내는 알림. AI를 부르지 않는다.
// 화면도 같은 계산을 쓴다(web/lib/trip.js).
import type { BusArrival } from "./bus.ts";
import { kstDate, kstTime, linesOf, nextArrivals, resolveStation } from "./subway.ts";
import { UserError } from "./types.ts";

const MIN = 60_000;
export const SPARE = 10; // 약속보다 이만큼 일찍 도착하게 한다(분).
export const BUS_WAIT = 10; // 미리 계산할 때 버스를 기다리는 시간으로 잡는 값(분)
const LOOK = 20 * MIN; // 출발이 이만큼 남았을 때부터 실제 버스를 확인한다.
const TELL = 2 * MIN; // 내리기 이만큼 전에 알린다.
const GIVE_UP = 40 * MIN;
export const ANSWER = 7 * MIN; // 탔는지 묻고 이만큼 대답이 없으면 탄 것으로 본다.
const THRESHOLDS = [7, 5, 3, 1];

/** dir: 양방향이 함께 쓰는 정류소에서만 방향을 적는다. skip: 도착지까지 가지 않는 갈래 */
export type TripBus = { route_no: string; stop_id: string; dir: string | null; skip: string[] };
/** walk: 타는 곳까지 걷는 시간, minutes: 타고 가는 시간(분) */
export type Leg = { kind: "bus" | "subway"; from: string; to: string; walk: number; minutes: number; buses: TripBus[] };
export type Trip = { from: string; to: string; legs: Leg[]; walk_end: number; arrive_by: number | null; map?: boolean };
type Target = { at: number; name: string; vehicle: string };
export type TripState = {
  trip: Trip; stage: "wait" | "go"; depart: number;
  plan: number; // 처음 계산한 출발 시각. depart는 실제 버스를 보고 이보다 일러질 수 있다.
  i: number; // 지금 타려는 구간. legs.length면 마지막 차를 타고 가는 중이다.
  ready: number; // 타는 곳에 닿는 시각
  off: number; // 타고 있는 차에서 내리는 시각
  told: boolean; // 이 구간을 안내했는지. 앞차에서 내릴 때가 되기 전에는 다음 차를 알리지 않는다.
  target: Target | null; left: number[]; misses: number; checked: number;
  end: number | null; // 도착 예상 시각
  wake: number; // 이때까지는 할 일이 없다.
  ask?: number | null; // 탔는지 물어본 시각. 대답했거나 기다리는 시간이 지나면 null
  last?: string; // 탔다고 본 차
  skip?: string; // 못 탄 차. 다시 고르지 않는다.
};
type Arrivals = (stopId: string) => Promise<BusArrival[]>;

const after = (minutes: number) => THRESHOLDS.filter((t) => minutes > t);
const day = (ms: number) => kstDate(ms).slice(5).replace("-", "/").replace(/\b0/g, "");
/** 오늘이 아니면 날짜도 적는다. */
export const when = (ms: number, now: number) => `${kstDate(ms) === kstDate(now) ? "" : `${day(ms)} `}${kstTime(ms)}`;
const place = (leg: Leg) => leg.kind === "subway" ? `${leg.from}역` : leg.from;
const goal = (leg: Leg) => leg.kind === "subway" ? `${leg.to}역` : leg.to;
const about = (ms: number) => `${Math.max(1, Math.round(ms / MIN))}분`;

/** i번째 구간의 타는 곳에 ready에 닿을 때 목적지에 도착하는 시각. at은 이미 정해진 차의 시각 */
export function estimate({ legs, walk_end }: Trip, i: number, ready: number, at: number | null = null): number | null {
  let clock = ready;
  for (let k = i; k < legs.length; k++) {
    const leg = legs[k];
    const board = k === i && at !== null ? at : leg.kind === "bus" ? clock + BUS_WAIT * MIN : nextArrivals(leg.from, clock, leg.to, 1)[0]?.at;
    if (board === undefined) return null;
    clock = board + (leg.minutes + (legs[k + 1]?.walk ?? walk_end)) * MIN;
  }
  return clock;
}

export const arriveIfLeaving = (trip: Trip, start: number) => estimate(trip, 0, start + trip.legs[0].walk * MIN);

/** 약속 10분 전까지 도착하려면 늦어도 언제 나가야 하는지 */
export function latestDeparture(trip: Trip): number | null {
  const goal = trip.arrive_by! - SPARE * MIN, shortest = trip.legs.reduce((sum, l) => sum + l.walk + l.minutes, trip.walk_end);
  let start = Math.floor((goal - shortest * MIN) / MIN) * MIN;
  for (let tries = 0; tries < 720; tries++, start -= MIN) { // 첫차 전이면 전날 막차까지 거슬러 갈 수 있다.
    const end = arriveIfLeaving(trip, start);
    if (end !== null && end <= goal) return start;
  }
  return null;
}

export function newTrip(trip: Trip, now: number): TripState {
  const state: TripState = {
    trip, stage: "go", depart: now, plan: now, i: 0, ready: now + trip.legs[0].walk * MIN, off: 0, told: false,
    target: null, left: [], misses: 0, checked: 0, end: null, wake: 0,
  };
  if (trip.arrive_by === null) return state;
  const depart = latestDeparture(trip);
  if (depart === null) throw new UserError("그 시간까지 도착하는 길을 계산하지 못했습니다. 시간을 바꿔 주세요.");
  if (depart <= now) return state; // 이미 나가야 할 때다.
  return { ...state, stage: "wait", depart, plan: depart, end: arriveIfLeaving(trip, depart) };
}

/** 이 구간에서 탈 수 있는 버스를 빠른 순서로 준다. 모든 조회가 실패하면 null. */
async function coming(leg: Leg, now: number, arrivals: Arrivals): Promise<Target[] | null> {
  const ids = [...new Set(leg.buses.map((b) => b.stop_id))];
  const stops = new Map(await Promise.all(ids.map(async (id) => [id, await arrivals(id).catch((error) => {
    console.warn("버스 조회 실패:", error.message);
    return null;
  })] as const)));
  if (ids.every((id) => stops.get(id) === null)) return null;
  return leg.buses.flatMap((b) => (stops.get(b.stop_id) ?? [])
    .filter((a) => a.minutes !== null && a.routeNo.replace(/\s/g, "") === b.route_no.replace(/\s/g, "") && (b.dir === null || a.direction === b.dir) && !b.skip.includes(a.variant))
    .map((a) => ({ at: now + a.minutes! * MIN, name: `${b.route_no}번`, vehicle: `${b.route_no}/${a.vehicle}` }))).sort((a, b) => a.at - b.at);
}

/** 버스가 뜸하면 10분 안에 안 올 수 있다. 다음 차로는 늦거나 다음 차를 알 수 없으면 지금 보이는 차에 맞춰 일찍 나가게 한다. */
async function refine(s: TripState, now: number, arrivals: Arrivals) {
  const leg = s.trip.legs[0], limit = s.trip.arrive_by! - SPARE * MIN;
  const found = await coming(leg, now, arrivals);
  if (!found) return;
  s.depart = s.plan;
  const buses = found.filter((b) => b.at >= now + leg.walk * MIN);
  const inTime = (at: number) => { const end = at < Infinity ? estimate(s.trip, 0, at, at) : null; return end !== null && end <= limit; };
  const last = buses.filter((b) => inTime(b.at)).at(-1);
  if (!last) return;
  const before = buses[buses.indexOf(last) - 1], next = buses[buses.indexOf(last) + 1]?.at ?? (before ? 2 * last.at - before.at : Infinity);
  if (!inTime(next)) s.depart = Math.min(s.depart, last.at - (leg.walk + 2) * MIN);
}

/** 탈 차를 정하거나 도착 시각을 새로 고친다. 이미 떠났으면 true. */
async function track(s: TripState, now: number, arrivals: Arrivals): Promise<boolean> {
  const leg = s.trip.legs[s.i], from = Math.max(s.ready, now);
  const choose = (target: Target | null) => { s.target = target; s.misses = 0; s.left = target ? after((target.at - now) / MIN) : []; };
  if (leg.kind === "subway") {
    if (!s.target) {
      const train = nextArrivals(leg.from, from, leg.to, 2).find((t) => t.trainNo !== s.skip);
      choose(train ? { at: train.at, name: `${train.line}호선 ${train.terminal}행 열차`, vehicle: train.trainNo } : null);
    }
    return s.target !== null && s.target.at <= now;
  }
  const buses = await coming(leg, now, arrivals);
  if (!buses) return s.target !== null && s.target.at <= now; // 조회가 안 되면 마지막으로 안 시각을 믿는다.
  const catchable = buses.find((b) => b.at >= from && (b.vehicle !== s.skip || b.vehicle.endsWith("/"))) ?? null; // 차량 번호가 없으면 가려낼 수 없다.
  if (!s.target) { choose(catchable); return false; }
  const same = buses.find((b) => b.vehicle === s.target!.vehicle);
  if (!same) {
    if (s.target.at <= now + 1.5 * MIN) return true; // 목록에서 사라졌다. 방금 떠난 것이다.
    if (++s.misses >= 4) choose(catchable);
    return false;
  }
  s.misses = 0;
  if (same.at < s.ready - 2 * MIN) { choose(catchable); return false; } // 예상보다 빨라져 탈 수 없게 됐다.
  s.target.at = same.at;
  return same.at <= now + 0.3 * MIN;
}

/** 타고 있는 차가 언제 어디에 도착하는지 */
export function rideText({ trip, i, off, told, end }: TripState): string {
  const last = trip.legs[i - 1], next = trip.legs[i];
  const arrive = end === null ? "" : ` ${trip.to}에는 ${kstTime(end)}쯤 도착할 예정이에요.`;
  if (told) return next ? `${place(next)}에서 갈아탈 차를 계속 알려드릴게요.${arrive}` : "곧 내리세요. 조심히 가세요.";
  return `${goal(last)}에 ${kstTime(off)}쯤 도착해요. ${next ? `그때 ${place(next)}에서 갈아탈 차를 알려드릴게요.` : "내릴 때가 되면 알려드릴게요."}${arrive}`;
}

/** 30초마다 한 걸음 나아간다. done이면 여정이 끝났다. ask면 마지막 글이 탔는지 묻는 말이다. */
export async function step(before: TripState, now: number, arrivals: Arrivals): Promise<{ state: TripState; texts: string[]; done: boolean; ask: boolean }> {
  const s = structuredClone(before), { trip } = s, { legs } = trip, texts: string[] = [];
  const result = (done = false, ask = false) => ({ state: s, texts, done, ask });
  s.wake = 0;
  if (s.stage === "wait") {
    const bus = legs[0].kind === "bus";
    if (bus && s.depart - now <= LOOK && now < s.depart && now - s.checked >= 2 * MIN) {
      s.checked = now;
      await refine(s, now, arrivals);
    }
    if (now < s.depart) {
      s.wake = !bus ? s.depart : s.depart - now > LOOK ? s.depart - LOOK : Math.min(s.depart, s.checked + 2 * MIN);
      return result();
    }
    s.stage = "go";
    s.ready = now + legs[0].walk * MIN;
  }

  const waited = !s.ask || now >= s.ask + ANSWER; // 물어본 것에 대답했거나 충분히 기다렸다.
  if (s.told && s.i === legs.length) { // 내릴 안내까지 했고, 못 탔다는 대답만 기다린다.
    if (waited) return result(true);
    s.wake = s.ask! + ANSWER;
    return result();
  }
  const intro = !s.told;
  if (intro && s.i > 0) {
    if (now < s.off - TELL) {
      if (s.ask && waited) {
        s.ask = null;
        if (s.off - TELL - now > MIN) texts.push(`대답이 없어 탄 것으로 볼게요. ${rideText(s)}`);
      }
      s.wake = s.ask ? Math.min(s.off - TELL, s.ask + ANSWER) : s.off - TELL;
      return result();
    }
    if (s.i === legs.length) {
      s.end = s.off + trip.walk_end * MIN;
      texts.push(`곧 ${goal(legs.at(-1)!)}에 도착해요. 내려서 ${trip.to}까지 ${trip.walk_end >= 1 ? `걸어서 ${about(trip.walk_end * MIN)}, ` : ""}${kstTime(s.end)}쯤 도착할 예정이에요.`);
      if (waited) return result(true);
      Object.assign(s, { told: true, wake: s.ask! + ANSWER }); // 짧은 구간은 대답을 기다리는 동안 도착한다.
      return result();
    }
  }
  if (waited) s.ask = null;
  const leg = legs[s.i], had = s.target !== null;
  const gone = await track(s, now, arrivals), basis = leg.kind === "bus" ? "실시간" : "시간표 기준";
  s.end = estimate(trip, s.i, s.ready, s.target?.at ?? null);
  const minutes = s.target ? (s.target.at - now) / MIN : 0;

  if (intro) {
    s.told = true;
    const vehicle = s.target ? `${s.target.name} ${minutes < 1 ? "곧" : `약 ${Math.floor(minutes)}분 뒤`} 도착 (${kstTime(s.target.at)}쯤, ${basis})` : leg.kind === "bus" ? "아직 오는 버스가 없어요. 잡히면 알려드릴게요." : "지금은 열차가 없어요.";
    const late = trip.arrive_by !== null && s.end !== null && s.end > trip.arrive_by ? ` 약속보다 ${about(s.end - trip.arrive_by)} 늦을 수 있어요.` : "";
    const walk = `${place(leg)}까지 걸어서 ${about(leg.walk * MIN)}`;
    if (s.i > 0) texts.push(`곧 ${goal(legs[s.i - 1])}에 도착해요. 내려서 갈아타세요.\n${walk} · ${vehicle}${s.end === null ? "" : `\n${trip.to}에는 ${kstTime(s.end)}쯤 도착할 예정이에요.`}`);
    else texts.push(`지금 출발하세요!${s.end === null ? "" : ` ${kstTime(s.end)}쯤 ${trip.to}에 도착해요${trip.arrive_by === null ? "" : ` (약속 ${kstTime(trip.arrive_by)})`}.`}${late}\n${walk} · ${vehicle}`);
  } else if (s.target && !had) {
    texts.push(`${place(leg)}에서 ${s.target.name} 약 ${about(s.target.at - now)} 뒤 도착 (${kstTime(s.target.at)}쯤, ${basis})`);
  } else if (s.target) {
    const left = s.left.filter((t) => minutes > t);
    if (left.length < s.left.length && !gone) texts.push(`${place(leg)}에서 ${s.target.name} 약 ${Math.max(1, Math.ceil(minutes))}분 뒤 도착 (${kstTime(s.target.at)}쯤, ${basis})${s.end === null ? "" : `\n${trip.to}에는 ${kstTime(s.end)}쯤 도착할 예정이에요.`}`);
    s.left = left;
  }

  if (gone && s.target) { // 탔는지 묻고, 대답을 기다리는 동안에도 탔다고 보고 다음 구간을 준비한다.
    texts.push(`${place(leg)}에서 ${s.target.name}${leg.kind === "bus" ? " 버스" : ""} 타셨어요?`);
    s.off = s.target.at + leg.minutes * MIN;
    s.i++;
    s.ready = s.off + (legs[s.i]?.walk ?? trip.walk_end) * MIN;
    s.end = estimate(trip, s.i, s.ready); // 마지막 차면 내려서 걸어간 시각이다.
    Object.assign(s, { told: false, target: null, left: [], misses: 0, ask: now, last: s.target.vehicle, skip: undefined, wake: Math.min(s.off - TELL, now + ANSWER) });
    return result(false, true);
  } else if (!s.target && now - s.ready > GIVE_UP) {
    texts.push(`${place(leg)}에서 탈 차가 조회되지 않아 ${trip.to} 가는 길 알림을 마칩니다.`);
    return result(true);
  }
  return result();
}

/** 타고 가는 중인지 (못 탔다고 알릴 수 있는 때) */
export const riding = (s: TripState) => s.stage === "go" && s.i > 0 && !s.told;

/** 못 탔으면 앞 구간으로 돌아가 다음 차를 찾는다. */
export function missed(s: TripState, now: number): TripState {
  if (!riding(s) && !(s.i > 0 && s.ask && now < s.ask + ANSWER)) throw new UserError("지금은 타고 가는 중이 아닙니다.");
  return { ...s, i: s.i - 1, ready: now, told: true, target: null, left: [], misses: 0, wake: 0, ask: null, skip: s.last };
}

/** 탔다고 대답했다. */
export function boarded(s: TripState): TripState {
  if (s.stage !== "go" || s.i === 0) throw new UserError("아직 탈 차가 오지 않았습니다.");
  return { ...s, ask: null, wake: s.told ? 0 : s.off - TELL };
}

/** 화면이 보낸 여정을 확인한다. */
// deno-lint-ignore no-explicit-any
export function parseTrip(raw: any, now: number): Trip {
  const bad = () => new UserError("여정 정보가 올바르지 않습니다. 길찾기를 다시 해 주세요.");
  const text = (v: unknown, max = 60) => { if (typeof v !== "string" || !v.trim() || v.length > max) throw bad(); return v.trim(); };
  const list = (v: unknown, max: number, min = 0): unknown[] => { if (!Array.isArray(v) || v.length > max || v.length < min) throw bad(); return v; };
  const minutes = (v: unknown) => { if (typeof v !== "number" || !(v >= 0 && v <= 300)) throw bad(); return v; };
  // deno-lint-ignore no-explicit-any
  const legs = list(raw?.legs, 6, 1).map((l: any): Leg => {
    const base = { from: text(l?.from), to: text(l?.to), walk: minutes(l?.walk), minutes: minutes(l?.minutes) };
    if (l.kind === "subway") {
      const from = resolveStation(base.from), to = resolveStation(base.to);
      if (from === to || !linesOf(from).some((x) => linesOf(to).includes(x))) throw bad();
      return { ...base, kind: "subway", from, to, buses: [] };
    }
    if (l.kind !== "bus") throw bad();
    // deno-lint-ignore no-explicit-any
    const buses = list(l.buses, 20, 1).map((b: any): TripBus => {
      if (!/^\d{1,15}$/.test(b?.stop_id)) throw bad();
      return { route_no: text(b.route_no, 20), stop_id: b.stop_id, dir: b.dir == null ? null : text(b.dir, 5), skip: list(b.skip, 40).map((v) => text(v, 20)) };
    });
    if (new Set(buses.map((b) => b.stop_id)).size > 2) throw bad(); // 하루 조회 한도를 아낀다.
    return { ...base, kind: "bus", buses };
  });
  const by = raw.arrive_by ?? null;
  if (by !== null && !(Number.isFinite(by) && by > now && by < now + 14 * 86_400_000)) throw new UserError("도착 시간은 지금부터 2주 안에서 골라 주세요.");
  return { from: text(raw.from), to: text(raw.to), legs, walk_end: minutes(raw.walk_end), arrive_by: by };
}
