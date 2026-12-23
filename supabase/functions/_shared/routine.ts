// 자주 타는 차와, 정해 둔 요일과 시각마다 받는 알림
import { display, kstDate, linesOf, resolveStation } from "./subway.ts";
import { holidays, lines } from "./timetable.ts";
import { UserError } from "./types.ts";

/** 타는 곳과 가는 쪽. 차 한 대가 아니라 늘 타는 노선이다. to: 이 역까지 가는 열차만, direction: 비어 있으면 어느 방향이든 */
export type Ride =
  | { kind: "subway"; station: string; line: string; toward: string; to: string }
  | { kind: "bus"; stop_id: string; stop_name: string; route_no: string; direction: string };
/** minute: 한국 시간 자정부터 몇 분, days: 0(일)~6(토), next_at: 다음에 알릴 차를 찾는 기준 시각 */
export type Routine = { id: number; user_id: string; ride: Ride; minute: number; days: number[]; next_at: string };

export const LEAD = 10 * 60_000; // 정한 시각보다 이만큼 먼저 차를 찾아 7분 전 알림부터 보낸다.
const DAY = 86_400_000;

export const rideKey = (r: Ride) => r.kind === "subway" ? `subway:${r.station}:${r.line}:${r.to}` : `bus:${r.stop_id}:${r.route_no}:${r.direction}`;
export const rideLabel = (r: Ride) => r.kind === "subway" ? `${display(r.station, r.line)} → ${r.to}` : `${r.stop_name} ${r.route_no}번`;

// deno-lint-ignore no-explicit-any
export function parseRide(raw: any): Ride {
  const text = (v: unknown, max: number) => { if (typeof v !== "string" || !v.trim() || v.length > max) throw new UserError("타는 곳이 올바르지 않습니다. 다시 골라 주세요."); return v.trim(); };
  if (raw?.kind === "bus") {
    const stop_id = text(raw.stop_id, 15), direction = raw.direction ? text(raw.direction, 5) : "";
    if (!/^\w+$/.test(stop_id)) throw new UserError("정류소가 올바르지 않습니다.");
    return { kind: "bus", stop_id, stop_name: text(raw.stop_name, 60), route_no: text(raw.route_no, 20), direction };
  }
  const station = resolveStation(text(raw?.station, 30)), to = resolveStation(text(raw?.to, 30));
  const line = linesOf(station).find((l) => (!raw.line || l === raw.line) && linesOf(to).includes(l));
  if (!line || station === to) throw new UserError("한 번에 가는 열차가 있는 역을 골라 주세요.");
  const { stations } = lines[line];
  return { kind: "subway", station, line, to, toward: stations.indexOf(to) > stations.indexOf(station) ? stations.at(-1)! : stations[0] };
}

/** after보다 뒤에 처음 오는 알림 시각. 주말 없이 평일만 골랐으면 공휴일은 쉰다. */
export function nextTime(minute: number, days: number[], after: number): number {
  const workdays = !days.includes(0) && !days.includes(6);
  for (let i = 0; i < 30; i++) {
    const date = kstDate(after + i * DAY), at = Date.parse(`${date}T00:00:00+09:00`) + minute * 60_000;
    if (at > after && days.includes(new Date(date + "T00:00:00Z").getUTCDay()) && !(workdays && holidays.has(date))) return at;
  }
  throw new UserError("알림을 받을 요일을 골라 주세요.");
}

export const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function daysText(days: number[]): string {
  const has = [...days].sort().join("");
  return has === "0123456" ? "매일" : has === "12345" ? "평일" : has === "06" ? "주말" : [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => "일월화수목금토"[d]).join("·");
}
