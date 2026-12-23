// 대구 1~3호선 시간표 조회. 실시간이 아니라 공식 시간표로 계산한다.
import { holidays, lines, type Run } from "./timetable.ts";
import { UserError } from "./types.ts";

/** toward: 이 방향의 끝 역, terminal: 이 열차가 실제로 끝나는 역 */
export type Arrival = { line: string; trainNo: string; station: string; toward: string; terminal: string; at: number };

const DAY = 86_400_000;
const KST = 9 * 3_600_000; // 한국은 서머타임이 없다.

/** 한국 시간 기준 날짜(YYYY-MM-DD) */
export const kstDate = (ms: number) => new Date(ms + KST).toISOString().slice(0, 10);
/** 한국 시간 기준 시각(HH:MM) */
export const kstTime = (ms: number) => new Date(ms + KST).toISOString().slice(11, 16);
const midnight = (date: string) => Date.parse(date + "T00:00:00Z") - KST;

export function cleanName(raw: string): string {
  const name = raw.replace(/\(.*?\)|\s/g, "").replace(/(행|방면|방향|쪽)$/, "").replace(/\d+$/, "");
  return name.length > 1 && name.endsWith("역") ? name.slice(0, -1) : name;
}

export const linesOf = (station: string) => Object.keys(lines).filter((line) => lines[line].stations.includes(station));

/** 환승역이면 몇 호선인지도 적는다. */
export const display = (station: string, line?: string) => `${station}역${line && linesOf(station).length > 1 ? ` ${line}호선` : ""}`;

export function resolveStation(raw: string): string {
  const exact = raw.replace(/\(.*?\)|\s/g, ""); // "대구은행"의 "행"은 행선지 표시가 아니다.
  const name = [exact, exact.replace(/역$/, ""), cleanName(raw)].find((n) => linesOf(n).length);
  if (name) return name;
  throw new UserError(`'${raw}'은(는) 대구 지하철 1~3호선 역이 아닙니다.`);
}

export function dayKind(date: string): string {
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  if (weekday === 0 || holidays.has(date)) return "휴일";
  return weekday === 6 ? "토요일" : "평일";
}

function search(line: string, station: string, now: number, limit: number, accept: (run: Run, position: number) => boolean): Arrival[] {
  const { stations, runs } = lines[line], index = stations.indexOf(station);
  const found: Arrival[] = [];
  for (const offset of [-1, 0, 1]) { // 어제 운행분의 자정 이후 열차와 내일 첫차까지 본다.
    const date = kstDate(now + offset * DAY);
    for (const run of runs[dayKind(date)]) {
      const [trainNo, first, step, arrive] = run;
      const position = (index - first) * step;
      if (position < 0 || position >= arrive.length - 1) continue; // 서지 않거나 여기가 종착이다.
      const at = midnight(date) + arrive[position] * 1000;
      if (at > now && accept(run, position)) {
        const toward = step > 0 ? stations.at(-1)! : stations[0];
        found.push({ line, trainNo, station, toward, terminal: stations[first + step * (arrive.length - 1)], at });
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, limit);
}

/** toward까지 실제로 가는 열차만 고른다. 하양행을 물으면 안심까지만 가는 열차는 빠진다. */
export function nextArrivals(from: string, now: number, to: string, limit = 3): Arrival[] {
  const station = resolveStation(from), toward = resolveStation(to);
  if (station === toward) throw new UserError("출발역과 가려는 역이 같습니다.");
  const line = linesOf(station).find((l) => lines[l].stations.includes(toward));
  if (!line) {
    const via = [...new Set(linesOf(station).flatMap((l) => lines[l].stations.filter((s) => linesOf(s).some((other) => linesOf(toward).includes(other)))))];
    throw new UserError(`${display(station)}에서 ${display(toward)}까지 한 번에 가는 열차는 없습니다. ${via.map((s) => display(s)).join("이나 ")}에서 갈아타야 합니다.`);
  }
  const target = lines[line].stations.indexOf(toward);
  return search(line, station, now, limit, ([, first, step, arrive], position) => {
    const at = (target - first) * step;
    return at > position && at < arrive.length;
  });
}

/** 한 노선의 양방향 열차. 중간에서 끝나는 열차도 포함한다. */
export function directions(from: string, line: string, now: number, limit = 3): { toward: string; trains: Arrival[] }[] {
  const station = resolveStation(from);
  if (!linesOf(station).includes(line)) throw new UserError(`${display(station)}에는 ${line}호선이 없습니다.`);
  const { stations } = lines[line];
  return ([[stations.at(-1)!, 1], [stations[0], -1]] as const).filter(([end]) => end !== station)
    .map(([toward, direction]) => ({ toward, trains: search(line, station, now, limit, ([, , step]) => step === direction) }));
}

/** 역을 지나는 모든 노선의 양방향 열차 */
export function bothDirections(from: string, now: number, limit = 3): Record<string, Arrival[]> {
  const station = resolveStation(from), all = linesOf(station), result: Record<string, Arrival[]> = {};
  for (const line of all) {
    for (const { toward, trains } of directions(station, line, now, limit)) result[`${all.length > 1 ? `${line}호선 ` : ""}${toward} 방면`] = trains;
  }
  return result;
}

/** from을 지나 to로 가는 중. progress는 0(from 도착)부터 1(to 도착)까지 */
export type Position = { trainNo: string; terminal: string; from: string; to: string; progress: number };

/** 지금 달리는 열차들의 위치. 실시간이 아니라 시간표대로 달린다고 보고 계산한다. */
export function positions(line: string, now: number): Position[] {
  const { stations, runs } = lines[line], found: Position[] = [];
  for (const offset of [-1, 0]) { // 자정을 넘긴 어제 열차도 본다.
    const date = kstDate(now + offset * DAY), seconds = (now - midnight(date)) / 1000;
    for (const [trainNo, first, step, arrive] of runs[dayKind(date)]) {
      const next = arrive.findIndex((at) => at > seconds);
      if (next < 1) continue; // 아직 출발하지 않았거나 이미 끝났다.
      found.push({
        trainNo, terminal: stations[first + step * (arrive.length - 1)], from: stations[first + step * (next - 1)], to: stations[first + step * next],
        progress: (seconds - arrive[next - 1]) / (arrive[next] - arrive[next - 1]),
      });
    }
  }
  return found;
}
