// 눌러서 고르는 화면의 요청을 처리한다. AI를 부르지 않아 빠르고 질문 횟수에도 들어가지 않는다.
import { boarding } from "./boarding.ts";
import { busAlert, rideAlert, subwayAlert } from "./alerts.ts";
import type { BusClient, RouteStop } from "./bus.ts";
import type { KakaoClient, Point } from "./kakao.ts";
import { clock, daysText, nextTime, parseRide, type Ride, rideKey, rideLabel } from "./routine.ts";
import * as subway from "./subway.ts";
import { newTrip, parseTrip, SPARE, step, when } from "./trip.ts";
import { type MapLine, type NewAlert, type Repo, UserError } from "./types.ts";

type Deps = {
  repo: Repo; bus: Pick<BusClient, "variants" | "routeStops" | "arrivals" | "stopArrivals" | "positions">;
  map: Pick<KakaoClient, "places" | "routes" | "walk">; user: string; now: number;
};
type Body = Record<string, unknown>;

function str(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim() || value.length > 50) throw new UserError(`${key} 값이 올바르지 않습니다.`);
  return value.trim();
}

/** 방향은 그 방향의 마지막 정류소 이름으로 부른다. */
function byDirection(stops: RouteStop[]) {
  return [...Map.groupBy(stops, (s) => s.dir)].map(([dir, list]) => ({ dir, name: list.at(-1)!.name, stops: list }));
}

/** 화면에 미리 넣어 둔 목록이 지금과 다른지 확인할 때 쓴다. */
async function busRoute({ bus }: Deps, body: Body) {
  const variants = await bus.variants(str(body, "route_no")), route = variants.find((v) => v.id === body.variant) ?? variants[0];
  const stops = await bus.routeStops(route.id);
  if (!stops.length) throw new UserError("이 노선의 정류소 정보가 없습니다.", 502);
  return {
    route_no: route.no, variant: route.id, variants: variants.map(({ id, note }) => ({ id, note: note || "기본 노선" })),
    directions: byDirection(stops),
  };
}

/** 방향은 종점처럼 양방향이 같은 정류소를 쓸 때만 온다. */
async function coming({ bus }: Deps, body: Body) {
  const dir = body.direction == null ? null : str(body, "direction");
  return (await bus.arrivals(str(body, "stop_id"), str(body, "route_no"))).filter((a) => dir === null || a.direction === dir);
}

async function busArrivals(deps: Deps, body: Body) {
  return { buses: (await coming(deps, body)).map(({ minutes, state, location, vehicle }) => ({ minutes, state, location, vehicle })) };
}

function point(body: Body, key: string): Point {
  const { x, y } = (body[key] ?? {}) as Point;
  if (!(x > 124 && x < 132 && y > 33 && y < 39)) throw new UserError("출발지나 도착지의 위치가 올바르지 않습니다.");
  return { x, y };
}

/** 길찾기에서 처음 탈 정류소들. 하루 조회 한도가 있어 한 번에 3곳까지만 묻는다. */
async function stopArrivals({ bus }: Deps, body: Body) {
  const ids = body.stop_ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || ids.some((id) => typeof id !== "string" || !/^\d{1,15}$/.test(id))) throw new UserError("정류소가 올바르지 않습니다.");
  const found = await Promise.allSettled(ids.map((id) => bus.stopArrivals(id)));
  if (found.every((f) => f.status === "rejected")) throw (found[0] as PromiseRejectedResult).reason;
  // 못 받은 정류소는 null. "오는 버스 없음"과 구분한다.
  return { stops: Object.fromEntries(ids.map((id, i) => { const f = found[i]; return [id, f.status === "fulfilled" ? f.value : null]; })) };
}

async function reserve({ repo, user, now }: Deps, ride: Ride, alert: NewAlert, minutes: number, basis: string) {
  const before = alert.pending.filter((t) => t > 0);
  await Promise.all([repo.addAlert(alert), repo.useRide(user, ride)]);
  const when = minutes < 1 ? "곧" : `약 ${Math.floor(minutes)}분 뒤`;
  const next = before.length ? `${before.join(", ")}분 전에 알려드릴게요.` : "도착하면 타셨는지 여쭤볼게요.";
  const message = `${alert.label} ${when} 도착합니다 (${subway.kstTime(now + minutes * 60_000)}쯤, ${basis}).\n${next}`;
  await repo.addMessage(user, "bot", message);
  return { alerts: before, message };
}

async function busReserve(deps: Deps, body: Body) {
  const vehicle = typeof body.vehicle === "string" ? body.vehicle : "", stopId = str(body, "stop_id"), routeNo = str(body, "route_no");
  const [arrivals, stops] = await Promise.all([coming(deps, body), deps.bus.routeStops(str(body, "variant"))]);
  const stop = stops.find((s) => s.id === stopId);
  if (!stop) throw new UserError("이 노선에 없는 정류소입니다.");
  const known = arrivals.filter((a) => a.minutes !== null), arrival = vehicle ? known.find((a) => a.vehicle === vehicle) : known[0];
  if (!arrival) throw new UserError("이 버스는 방금 지나갔거나 더 이상 조회되지 않습니다. 새로고침해 주세요.");
  const [result] = await Promise.all([
    reserve(deps, { kind: "bus", stop_id: stop.id, stop_name: stop.name, route_no: routeNo, direction: arrival.direction }, busAlert(deps.user, `${stop.name} ${routeNo}번`, stop.id, arrival), arrival.minutes!, "실시간"),
    deps.repo.saveFavorite(deps.user, routeNo, { stop_id: stop.id, stop_name: stop.name }), // 다음에 바로 고를 수 있게 한다.
  ]);
  return result;
}

function subwayReserve(deps: Deps, body: Body) {
  const trains = subway.directions(str(body, "station"), str(body, "line"), deps.now, 60).flatMap((d) => d.trains);
  const train = trains.find((t) => t.trainNo === body.train_no && t.at === body.at);
  if (!train) throw new UserError("이 열차는 이미 떠났습니다. 다른 열차를 골라 주세요.");
  const { station, line } = train, to = body.to == null ? train.terminal : str(body, "to"); // 가려는 역을 모르면 이 열차의 종착역으로 기억한다.
  return reserve(deps, parseRide({ kind: "subway", station, line, to }), subwayAlert(deps.user, train, deps.now), (train.at - deps.now) / 60_000, "시간표 기준");
}

/** 자주 타는 차는 한 번 눌러 다음 차의 알림을 받는다. 1분 안에 오는 차는 타기 어려우니 건너뛴다. */
async function rideReserve(deps: Deps, body: Body) {
  const ride = parseRide(body.ride), found = await rideAlert(deps.bus, deps.user, ride, deps.now + 60_000, deps.now);
  if (!found) throw new UserError("지금은 오는 차가 없습니다. 운행 시간이 아닐 수 있습니다.");
  return await reserve(deps, ride, found.alert, (found.at - deps.now) / 60_000, found.basis);
}

const MAX_ROUTINES = 10;

export async function addRoutine({ repo, user, now }: Pick<Deps, "repo" | "user" | "now">, body: Body) {
  const ride = parseRide(body.ride), { minute } = body, days = [...new Set(Array.isArray(body.days) ? body.days : [])];
  if (!Number.isInteger(minute) || (minute as number) < 0 || (minute as number) > 1439) throw new UserError("알림을 받을 시각을 골라 주세요.");
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new UserError("알림을 받을 요일을 골라 주세요.");
  const at = nextTime(minute as number, days, now), first = ride.kind === "subway" ? subway.nextArrivals(ride.station, at - 1, ride.to, 1)[0] : null;
  if (first && first.at - at >= 3_600_000) throw new UserError(`그 시간대에는 열차가 없습니다. 가장 가까운 열차는 ${subway.kstTime(first.at)}입니다.`);
  const all = await repo.routines(user), same = all.find((r) => r.minute === minute && rideKey(r.ride) === rideKey(ride));
  if (same) await repo.removeRoutine(user, same.id); // 요일만 바꾸는 것으로 본다.
  else if (all.length >= MAX_ROUTINES) throw new UserError(`반복 알림은 ${MAX_ROUTINES}개까지 만들 수 있습니다. 쓰지 않는 것을 지워 주세요.`);
  await repo.addRoutine({ user_id: user, ride, minute: minute as number, days, next_at: new Date(at).toISOString() });
  return { message: `${daysText(days)} ${clock(minute as number)} 알림을 만들었어요.\n${rideLabel(ride)}: 그 시각부터 가장 먼저 오는 차를 찾아 7, 5, 3, 1분 전에 알려드릴게요.` };
}

const MAX_TRIPS = 10;

/** 여정을 따라가는 알림을 시작하거나, 도착 시간을 정했으면 출발할 때까지 기다린다. */
/** 지도에 그릴 길. 모양이 이상하면 저장하지 않는다. 길을 몰라 곧게 이은 구간(rough)은 화면에서 점선으로 그린다. 지도가 없어도 알림은 받을 수 있다. */
export function parseMap(raw: unknown): MapLine[] | null {
  const text = (v: unknown) => typeof v === "string" && v.length <= 60;
  const spot = (p: unknown) => Array.isArray(p) && p.length === 2 && p[0] > 124 && p[0] < 132 && p[1] > 33 && p[1] < 39;
  if (!Array.isArray(raw) || !raw.length || raw.length > 14) return null;
  const lineOf = (l: { line?: unknown }) => l.line == null ? null : Number(l.line); // 예전 화면은 호선을 글자("1")로 보낸다.
  let points = 0;
  for (const l of raw) {
    if (!["walk", "bus", "subway"].includes(l?.kind) || ![null, 1, 2, 3].includes(lineOf(l)) || ![l.name, l.label, l.from, l.to].every(text)) return null;
    if (!Array.isArray(l.path) || l.path.length < 2 || (points += l.path.length) > 6000 || !l.path.every(spot)) return null;
  }
  return raw.map(({ kind, line, name, label, from, to, rough, path }) => ({ kind, line: lineOf({ line }), name, label, from, to, rough: Boolean(rough), path }));
}

async function tripStart({ repo, bus, user, now }: Deps, body: Body) {
  const map = parseMap(body.map), trip = { ...parseTrip(body.trip, now), map: map !== null }, start = newTrip(trip, now);
  const target = trip.arrive_by === null ? "now" : `${trip.to}:${trip.arrive_by}`; // 지금 가는 길은 한 번에 하나만 따라간다.
  if ((await repo.alerts(user)).filter((a) => a.kind === "trip" && a.target !== target).length >= MAX_TRIPS) throw new UserError("예약이 너무 많습니다. 쓰지 않는 예약을 취소해 주세요.");
  let state = start, message = "";
  if (start.stage === "wait") {
    message = `${trip.to} 가는 길을 예약했어요. ${when(trip.arrive_by!, now)} 약속이면 ${when(start.depart, now)}에 출발하세요.\n${SPARE}분 일찍 도착하도록 계산했고, 출발할 때 알려드릴게요.`;
  } else {
    const first = await step(start, now, (id) => bus.stopArrivals(id));
    state = first.state;
    message = first.texts.join("\n");
  }
  await repo.addAlert({ user_id: user, kind: "trip", target, label: `${trip.from} → ${trip.to}`, data: state, pending: [1], map });
  await repo.addMessage(user, "bot", message);
  return { message };
}

/** 화면이 AI 없이 바로 답한 질문을 남긴다. 이어서 묻는 말을 AI가 알아듣게 대화 기록에도 넣는다. */
async function note({ repo, user }: Deps, body: Body) {
  const text = (key: string, max: number) => typeof body[key] === "string" ? (body[key] as string).trim().slice(0, max) : "";
  const question = text("question", 500), reply = text("reply", 200);
  if (!question) throw new UserError("질문이 비어 있습니다.");
  await Promise.all([repo.addNote(user, question, reply || undefined),
    reply && repo.addTurn(user, [{ role: "user", parts: [{ text: question }] }, { role: "model", parts: [{ text: reply }] }])]);
  return { saved: true };
}

export async function pick(deps: Deps, body: Body): Promise<unknown> {
  switch (body.action) {
    case "favorites": {
      const [favorites, rides, routines] = await Promise.all([deps.repo.favorites(deps.user), deps.repo.rides(deps.user, 4), deps.repo.routines(deps.user)]);
      return { favorites, rides, routines: routines.map(({ id, ride, minute, days }) => ({ id, ride, minute, days })) };
    }
    case "note": return await note(deps, body);
    case "ride_alert": return await rideReserve(deps, body);
    case "routine_add": {
      const result = await addRoutine(deps, body);
      await deps.repo.addMessage(deps.user, "bot", result.message);
      return result;
    }
    case "routine_remove": {
      if (!Number.isInteger(body.id) || !await deps.repo.removeRoutine(deps.user, body.id as number)) throw new UserError("이미 지운 알림입니다.");
      return { removed: true };
    }
    case "bus_route": return await busRoute(deps, body);
    case "bus_positions": return { buses: await deps.bus.positions(str(body, "variant")) };
    case "bus_arrivals": return await busArrivals(deps, body);
    case "bus_alert": return await busReserve(deps, body);
    case "places": return { places: await deps.map.places(str(body, "query")) };
    case "directions": return await deps.map.routes(point(body, "from"), point(body, "to"));
    case "walk": return await deps.map.walk(point(body, "from"), point(body, "to"));
    case "stop_arrivals": return await stopArrivals(deps, body);
    case "trip_start": return await tripStart(deps, body);
    case "boarding": {
      if (typeof body.boarded !== "boolean" || !Number.isInteger(body.id)) throw new UserError("대답이 올바르지 않습니다.");
      return await boarding(deps, body.boarded, body.id as number);
    }
    case "trip_missed": return await boarding(deps, false, body.id as number); // 예전 화면
    case "subway_alert": return await subwayReserve(deps, body);
    default: throw new UserError("알 수 없는 요청입니다.");
  }
}
