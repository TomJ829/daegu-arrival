// 도착 7, 5, 3, 1분 전 알림. AI를 부르지 않는다.
import type { BusArrival, BusClient } from "./bus.ts";
import { LEAD, nextTime, type Ride, rideLabel, type Routine } from "./routine.ts";
import { type Arrival, display, kstTime, nextArrivals } from "./subway.ts";
import { ANSWER, step } from "./trip.ts";
import { type Alert, type AlertData, type ArrivalAlert, type NewAlert, type Repo, type TripAlert, UserError } from "./types.ts";

export const THRESHOLDS = [7, 5, 3, 1];
const BUS_MAX_AGE = 2 * 3_600_000;
const BUS_MAX_MISSES = 10; // 30초마다 확인하므로 약 5분

/** 아직 지나지 않은 알림 시점 */
export const pendingAfter = (minutes: number) => THRESHOLDS.filter((t) => minutes > t);

export function subwayAlert(user_id: string, { station, line, toward, terminal, at }: Arrival, now: number): NewAlert {
  return {
    user_id, kind: "subway", target: `${station}:${line}:${toward}`, label: `${display(station, line)} ${terminal}행 열차`,
    data: { at, terminal }, pending: [...pendingAfter((at - now) / 60_000), 0],
  };
}

export function busAlert(user_id: string, label: string, stop_id: string, a: BusArrival): NewAlert {
  return {
    user_id, kind: "bus", target: `${stop_id}:${a.routeNo}:${a.direction}`, label, pending: [...pendingAfter(a.minutes ?? 0), 0],
    data: { stop_id, route_no: a.routeNo, direction: a.direction, vehicle: a.vehicle, last: a.minutes ?? 0, misses: 0 },
  };
}

/** 이 차의 다음 열차나 버스에 대한 알림. at 이후에 오는 것 중 가장 빠른 것을 고른다. */
export async function rideAlert(bus: Pick<BusClient, "arrivals">, user: string, ride: Ride, at: number, now: number): Promise<{ alert: NewAlert; at: number; basis: string } | null> {
  if (ride.kind === "subway") {
    const train = nextArrivals(ride.station, Math.max(at - 1, now), ride.to, 1)[0];
    return train && { alert: subwayAlert(user, train, now), at: train.at, basis: "시간표 기준" };
  }
  const list = (await bus.arrivals(ride.stop_id, ride.route_no)).filter((a) => a.minutes !== null && (!ride.direction || a.direction === ride.direction));
  const next = list.find((a) => now + a.minutes! * 60_000 >= at);
  return next ? { alert: busAlert(user, rideLabel(ride), ride.stop_id, next), at: now + next.minutes! * 60_000, basis: "실시간" } : null;
}

/** 놓친 버스 다음에 올 버스가 아직 보이지 않을 때, 나타나기를 기다리는 알림 */
export function seekBus({ user_id, target, label, data }: ArrivalAlert): NewAlert {
  return { user_id, kind: "bus", target, label, pending: [...THRESHOLDS, 0], data: { ...data, asked: undefined, seek: true, misses: 0 } };
}

type Deps = { repo: Repo; bus: Pick<BusClient, "arrivals" | "stopArrivals">; /** ask: 탔는지 묻는 말이면 그 알림의 번호 */ send: (userId: string, text: string, ask?: number) => Promise<void>; now: number };

async function notify({ repo, send, now }: Deps, alert: ArrivalAlert, minutes: number, basis: string) {
  const left = alert.pending.filter((t) => minutes > t);
  // 먼저 기록을 바꾸고 보낸다. 실행이 겹쳐도 바꾸는 데 성공한 쪽만 보내므로 중복되지 않는다.
  const mine = await repo.advanceAlert(alert, left, alert.data);
  if (mine && left.length < alert.pending.length) {
    await send(alert.user_id, `${alert.label} 약 ${Math.max(1, Math.ceil(minutes))}분 뒤 도착 (${kstTime(now + minutes * 60_000)}쯤, ${basis})`);
  }
}

async function askBoarding({ repo, send, now }: Deps, alert: ArrivalAlert) {
  if (await repo.advanceAlert(alert, [-1], { ...alert.data, asked: now })) await send(alert.user_id, `${alert.label}${alert.kind === "bus" ? " 버스" : ""} 타셨어요?`, alert.id);
}

async function tickSubway(deps: Deps, alert: ArrivalAlert) {
  const minutes = (alert.data.at! - deps.now) / 60_000;
  if (minutes > 0) return notify(deps, alert, minutes, "시간표 기준");
  if (minutes > -10 && alert.pending.includes(0)) return askBoarding(deps, alert);
  await deps.repo.advanceAlert(alert, [], alert.data); // 오래 멈췄다가 다시 돌면 조용히 지운다.
}

/** 다음 버스가 나타나면 그 버스를 따라간다. */
async function seek({ repo, send, now }: Deps, alert: ArrivalAlert, same: BusArrival[]) {
  const next = same.find((a) => (!alert.data.vehicle || a.vehicle !== alert.data.vehicle) && now + a.minutes! * 60_000 >= (alert.data.after ?? 0));
  if (next) {
    const { data, pending } = busAlert(alert.user_id, alert.label, alert.data.stop_id!, next);
    if (await repo.advanceAlert(alert, pending, data as AlertData)) await send(alert.user_id, `다음 ${alert.label} 약 ${Math.max(1, Math.floor(next.minutes!))}분 뒤 도착 (${kstTime(now + next.minutes! * 60_000)}쯤, 실시간)`);
  } else if (now - Date.parse(alert.created_at) > 40 * 60_000 && await repo.advanceAlert(alert, [], alert.data)) {
    await send(alert.user_id, `${alert.label} 다음 버스가 조회되지 않아 알림을 마칩니다.`);
  }
}

async function tickBus(deps: Deps, alert: ArrivalAlert, arrivals: BusArrival[]) {
  const { data } = alert;
  const same = arrivals.filter((a) => a.minutes !== null && (!data.direction || a.direction === data.direction));
  if (data.seek) return seek(deps, alert, same);
  let match = data.vehicle ? same.find((a) => a.vehicle === data.vehicle) : same[0];
  let misses = (data.misses ?? 0) + 1;
  if (match && !data.vehicle && match.minutes! >= data.last! + 3) { // 갑자기 늘었으면 다음 차다.
    match = undefined;
    misses = BUS_MAX_MISSES;
  }
  // 다 왔거나, 다 와서 목록에서 사라졌다.
  if (alert.pending.includes(0) && (match ? match.minutes! <= 0.3 : data.last! <= 1.5)) return askBoarding(deps, alert);
  if (match) {
    alert.data = { ...data, last: match.minutes!, misses: 0 };
    return notify(deps, alert, match.minutes!, "실시간");
  }
  if (misses < BUS_MAX_MISSES && deps.now - Date.parse(alert.created_at) <= BUS_MAX_AGE) {
    await deps.repo.advanceAlert(alert, alert.pending, { ...data, misses });
  } else if (await deps.repo.advanceAlert(alert, [], data)) {
    await deps.send(alert.user_id, `${alert.label} 버스가 더 이상 조회되지 않아 알림을 마칩니다. 이미 지나갔을 수 있습니다.`);
  }
}

async function tickTrip({ repo, bus, send, now }: Deps, alert: TripAlert) {
  if (alert.data.wake > now) return;
  const { state, texts, done, ask } = await step(alert.data, now, (id) => bus.stopArrivals(id));
  if (await repo.advanceAlert(alert, done ? [] : [alert.pending[0] + 1], state)) {
    for (const [i, text] of texts.entries()) await send(alert.user_id, text, ask && i === texts.length - 1 ? alert.id : undefined);
  }
}

/** 정해 둔 시각이 다가오면 그때 오는 차의 알림을 시작한다. 그 뒤는 직접 고른 알림과 같다. */
async function tickRoutine({ repo, bus, send, now }: Deps, routine: Routine, alerts: Alert[]) {
  const { ride, user_id, minute, days } = routine, time = Date.parse(routine.next_at), label = rideLabel(ride);
  if (!await repo.advanceRoutine(routine, nextTime(minute, days, Math.max(time, now))) || now > time + 20 * 60_000) return; // 오래 멈췄다가 다시 돌면 지난 것은 건너뛴다.
  const found = await rideAlert(bus, user_id, ride, time, now).catch((error) => {
    if (!(error instanceof UserError)) throw error;
    console.warn("버스 조회 실패:", error.message);
    return null;
  });
  if (found && found.at - time < 3_600_000) {
    const same = (a: Alert) => a.user_id === user_id && a.kind === found.alert.kind && a.target === found.alert.target;
    const data = found.alert.data as AlertData;
    // 이미 직접 고른 같은 차의 알림이 있으면 두 번 보내지 않는다.
    if (alerts.some((a) => same(a) && (a.kind === "subway" ? a.data.at === data.at : a.kind === "bus" && !!data.vehicle && a.data.vehicle === data.vehicle))) return;
    await repo.addAlert({ ...found.alert, target: `${found.alert.target}:r${routine.id}` } as NewAlert);
    return send(user_id, `${label} ${kstTime(found.at)}${found.basis === "실시간" ? "쯤" : ""} 도착 예정이에요. (약 ${Math.max(1, Math.floor((found.at - now) / 60_000))}분 뒤, ${found.basis})`);
  }
  if (ride.kind === "subway") return send(user_id, `${label} 열차가 지금 시간대에는 없어요.`);
  const { stop_id, route_no, direction } = ride;
  await repo.addAlert({ user_id, kind: "bus", target: `${stop_id}:${route_no}:${direction}:r${routine.id}`, label, pending: [...THRESHOLDS, 0], data: { stop_id, route_no, direction, last: 0, misses: 0, seek: true, after: time } });
}

export async function tick(deps: Deps): Promise<void> {
  const work: Promise<unknown>[] = [], groups = new Map<string, ArrivalAlert[]>();
  const [alerts, routines] = await Promise.all([deps.repo.alerts(), deps.repo.dueRoutines(deps.now + LEAD)]);
  for (const routine of routines) work.push(tickRoutine(deps, routine, alerts));
  for (const alert of alerts) {
    if (alert.kind === "trip") {
      work.push(tickTrip(deps, alert));
      continue;
    }
    if (alert.data.asked) { // 대답이 없으면 탄 것으로 보고 마친다.
      if (deps.now - alert.data.asked >= ANSWER) work.push(deps.repo.advanceAlert(alert, [], alert.data));
      continue;
    }
    if (alert.kind === "bus") {
      const key = `${alert.data.stop_id}|${alert.data.route_no}`; // 같은 정류소와 노선은 한 번만 조회한다.
      groups.set(key, [...(groups.get(key) ?? []), alert]);
      continue;
    }
    work.push(tickSubway(deps, alert));
  }
  for (const alerts of groups.values()) {
    work.push((async () => {
      const { stop_id, route_no } = alerts[0].data;
      const arrivals = await deps.bus.arrivals(stop_id!, route_no!).catch((error) => {
        if (!(error instanceof UserError)) throw error;
        console.warn("버스 조회 실패:", error.message);
        return [];
      });
      await Promise.all(alerts.map((alert) => tickBus(deps, alert, arrivals)));
    })());
  }
  for (const result of await Promise.allSettled(work)) { // 하나가 실패해도 나머지는 처리한다.
    if (result.status === "rejected") console.error("알림 처리 실패:", result.reason);
  }
}
