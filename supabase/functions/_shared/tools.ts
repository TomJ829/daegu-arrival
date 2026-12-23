// AI가 부를 수 있는 도구. 사용자 ID는 모델이 정하지 못하게 코드가 넣는다.
import { boarding } from "./boarding.ts";
import { busAlert, subwayAlert } from "./alerts.ts";
import type { BusArrival, BusClient } from "./bus.ts";
import { addRoutine } from "./pick.ts";
import { clock, daysText, parseRide, type Ride, rideLabel } from "./routine.ts";
import type { Picker } from "./types.ts";
import * as subway from "./subway.ts";
import { type NewAlert, type Repo, UserError } from "./types.ts";

const text = (description?: string) => ({ type: "string", ...(description && { description }) });
const STATION = text("역 이름. 예: 대구역");
const ROUTE = text("버스 노선 번호만. 예: 401, 급행1");
const STOP_ID = text("find_bus_stop이 준 stop_id. 생략하면 이 노선의 저장된 정류소를 쓴다.");
const IN_MINUTES = { type: "integer", description: "사용자가 '10분 뒤에 도착하는'처럼 몇 분 뒤에 올 차를 원하는지 말했을 때만 그 숫자. 그때 오는 차가 없으면 바로 뒤 차를 고른다. 말하지 않았으면 생략하고, 그러면 가장 먼저 오는 차를 고른다." };

const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => (
  { name, description, parametersJsonSchema: { type: "object", properties, required } }
);

export const TOOL_SPECS = [
  tool("get_subway_arrivals", "대구 지하철 1~3호선 역에 다음으로 도착할 열차를 공식 시간표로 조회한다. 실시간 정보가 아니다. toward를 생략하면 양방향을 모두 준다.",
    { station: STATION, toward: text("가려는 역이나 행선지. 예: 하양, 설화명곡") }, ["station"]),
  tool("start_subway_alert", "역과 방향이 정해졌을 때 쓴다. 도착 시간을 알려주면서 도착 7, 5, 3, 1분 전 알림을 예약한다. 먼저 조회할 필요가 없다.",
    { station: STATION, toward: text("행선지. 예: 하양"), arrive_at: text("도착 시각을 말했을 때 HH:MM. 그때 오는 열차가 없으면 바로 뒤 열차를 고른다."), in_minutes: IN_MINUTES },
    ["station", "toward"]),
  tool("find_bus_stop", "노선이 지나는 정류소를 이름으로 찾는다. 이름이 같은 양방향 정류소는 next_stop(다음 정류소)으로 구분한다.",
    { route_no: ROUTE, stop_name: text() }, ["route_no", "stop_name"]),
  tool("get_bus_arrivals", "정류소에 도착할 버스를 실시간으로 조회한다.", { route_no: ROUTE, stop_id: STOP_ID }, ["route_no"]),
  tool("start_bus_alert", "노선과 정류소를 알 때 쓴다. 가장 먼저 올 버스의 도착 시간을 알려주면서 도착 7, 5, 3, 1분 전 알림을 예약한다. stop_name만 줘도 되고, 정류소가 여럿이면 고르는 화면이 열린다.",
    { route_no: ROUTE, stop_id: STOP_ID, stop_name: text("사용자가 말한 정류소 이름"), in_minutes: IN_MINUTES }, ["route_no"]),
  tool("open_picker", "사용자가 눌러서 고르는 화면을 띄운다. 버스는 route_no를 주면 정류소 목록이, to를 주면 그곳으로 가는 버스 목록이, 지하철은 노선도가, route는 길찾기가 열린다. station은 타는 역, to는 가려는 역이나 장소다. 아는 것만 준다.",
    { kind: { type: "string", enum: ["bus", "subway", "route"] }, route_no: ROUTE, station: text("타는 역. '대구역에서'"), to: text("가려는 역. '대구역으로 가는', '대구역까지'. bus나 route면 가려는 장소 이름. 예: 동성로"),
      from: text("route에서 출발하는 장소 이름. '여기'나 '지금 있는 곳'이면 '현재 위치'. 말하지 않았으면 생략한다."),
      arrive_by: text("route에서 그때까지 도착해야 하는 시각. 한국 시간으로 YYYY-MM-DDTHH:MM. 말하지 않았으면 생략한다.") }, ["kind"]),
  tool("save_favorite_stop", "이 노선을 주로 타는 정류소로 저장한다. 사용자가 원한다고 했을 때만 쓴다.",
    { route_no: ROUTE, stop_id: text(), stop_name: text() }, ["route_no", "stop_id", "stop_name"]),
  tool("answer_boarding", "차가 도착했을 때 탔는지 묻는 말에 사용자가 대답하면 쓴다. 탔으면 내릴 시각을, 못 탔으면 다음 차를 찾아 알려준다.", { boarded: { type: "boolean", description: "탔으면 true, 못 탔거나 놓쳤으면 false" } }, ["boarded"]),
  tool("add_routine", "정한 요일과 시각마다 그때 오는 차의 알림을 자동으로 받게 한다. 지하철은 station과 toward를, 버스는 route_no와 stop_id를 준다.",
    { station: STATION, toward: text("가려는 역이나 행선지. 예: 하양"), route_no: ROUTE, stop_id: STOP_ID, stop_name: text("정류소 이름"), time: text("한국 시간 HH:MM. 예: 08:00"),
      days: { type: "array", items: { type: "integer" }, description: "요일. 0은 일요일, 6은 토요일. 매일은 [0,1,2,3,4,5,6], 평일은 [1,2,3,4,5]" } }, ["time", "days"]),
  tool("remove_routine", "반복 알림을 지운다. routine_id는 list_alerts에 있다.", { routine_id: { type: "integer" } }, ["routine_id"]),
  tool("list_alerts", "예약된 알림과 반복 알림(routines) 목록을 본다."),
  tool("cancel_alert", "알림을 취소한다. alert_id를 생략하면 모두 취소한다.", { alert_id: { type: "integer" } }),
];

export const SYSTEM_PROMPT = `\
너는 대구 버스와 지하철의 도착 시간을 알려주는 챗봇이다. 한국어로 짧고 분명하게 답한다. 표나 마크다운은 쓰지 않는다.

- 도착 시간은 반드시 도구 결과로만 말한다. 시간은 계속 바뀌므로 이전에 조회한 값을 다시 쓰지 말고 물을 때마다 새로 조회한다. 조회에 실패하면 이유를 말하고, 시간을 추측하지 않는다.
- 지하철은 시간표 기준이므로 답할 때 항상 "시간표 기준"이라고 밝힌다. 버스는 실시간 정보다.
- 도착 시간은 몇 분 뒤인지와 도착 예상 시각(arrive_at)을 함께 말한다. 예: "약 5분 뒤, 17:28쯤 도착해요."
- 1호선 하양 방면 열차 중에는 안심까지만 가는 열차가 많다. 열차의 종착역을 함께 알려준다.
- 사용자는 급하다. 타는 역, 지하철 방향, 버스 정류소를 모르면 글로 되묻지 말고 open_picker를 부른 뒤 "화면에서 골라 주세요."라고만 답한다. 사용자가 가려는 역만 말했으면 station 없이 to만 준다.
- 한 번에 끝낼 수 있게 필요한 도구를 한꺼번에 부른다. 두 가지를 부탁하면 도구도 함께 부른다.
- 지하철 역과 방향이 정해져 있으면 바로 start_subway_alert를, 버스 노선과 정류소를 알면 바로 start_bus_alert를 부른다. 이 도구들이 도착 시간도 알려준다. 사용자가 "10분 뒤에 도착하는 열차"처럼 원하는 때를 말하면 반드시 in_minutes나 arrive_at으로 넘긴다. "5분 전에 알려줘"는 알리는 때이지 원하는 차가 아니므로 넘기지 않는다. 몇 분 전에 알릴지는 예약 결과의 alerts_minutes_before에 있는 숫자만 말한다. 사용자가 알림이 필요 없다고 하거나 첫차, 막차처럼 다른 것을 물으면 예약하지 않고 조회만 한다.
- 버스는 정류소를 알아야 한다. 정류소를 말하지 않으면 open_picker를 부른다.
- 어떤 곳으로 가는 버스가 무엇인지 물으면 open_picker를 kind=bus로 부르고 to에 그곳을 넣는다. 지하철을 물으면 kind=subway로 부른다.
- 어떤 장소에 가는 방법이나 길을 물으면 직접 설명하지 말고 open_picker를 kind=route로 부르고 to에 도착지, 말했으면 from에 출발지를 넣는다. 몇 시까지 가야 한다고 하면 arrive_by도 넣는다. 날짜가 없으면 앞으로 올 가장 가까운 그 시각으로 정한다. 출발 시각은 화면이 계산하므로 "화면에서 길을 골라 알림을 눌러 주세요."라고만 답한다. 노선이나 소요 시간을 추측하지 않는다.
- "매일 8시에", "평일 아침마다"처럼 되풀이되는 알림을 부탁하면 add_routine을 쓴다. 시각을 말하지 않았으면 묻는다. 반복 알림을 없애 달라고 하면 remove_routine을 쓴다.
- 지금 예약된 알림은 아래에 적혀 있다. 취소할 때는 거기서 번호를 찾아 바로 부른다.
- 사용자가 탔다거나 못 탔다, 놓쳤다고 하면 answer_boarding을 부르고 결과의 message를 그대로 전한다.
- 버스와 지하철 도착 정보나 길찾기와 관계없는 부탁은 할 수 없다고 짧게 말한다.`;

type Args = Record<string, unknown>;

function str(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new UserError(`도구 인자 ${key}이(가) 필요합니다.`);
  return value.trim();
}
const optional = (args: Args, key: string) => args[key] == null || args[key] === "" ? undefined : str(args, key);

/** 원하는 때에 오는 차. 앞차는 놓치기 쉬우므로 2분까지만 봐주고 그 뒤에 처음 오는 차를 고른다. 뒤에 없으면 마지막 차. gap: 원하는 때보다 몇 ms 늦은지 */
const suitable = <T>(list: T[], gap: (item: T) => number): T | undefined => list.find((item) => gap(item) >= -2 * 60_000) ?? list.at(-1);
const mismatch = (gap: number, what: string) => Math.abs(gap) < 3 * 60_000 ? "" : `말씀하신 때에 맞는 ${what} 없어서 ${gap > 0 ? "그 뒤에 처음 오는" : "가장 늦게 오는"} 차로 잡았어요.\n`;
const left = (minutes: number) => minutes < 1 ? "곧" : `약 ${minutes}분 뒤`;
const before = (times: number[]) => times.length ? `도착 ${times.join(", ")}분 전에 알려드릴게요.` : "곧 도착해서 미리 알리지 않고, 도착하면 타셨는지 여쭤볼게요.";

export class Toolbox {
  /** AI가 띄우기로 한 고르기 화면 */
  picker?: Picker;
  #said: string[] = [];
  #repo: Repo;
  #bus: Pick<BusClient, "findStops" | "arrivals" | "stopArrivals">;
  #user: string;
  #now: () => number;

  constructor(repo: Repo, bus: Pick<BusClient, "findStops" | "arrivals" | "stopArrivals">, userId: string, now: () => number = Date.now) {
    this.#repo = repo;
    this.#bus = bus;
    this.#user = userId;
    this.#now = now;
  }

  async call(name: string, args: Args): Promise<{ result: unknown } | { error: string }> {
    try {
      return { result: await this.#run(name, args) };
    } catch (error) {
      if (error instanceof UserError) return { error: error.message };
      console.error(`도구 ${name} 실패:`, error);
      return { error: "도구 실행 중 오류가 났습니다." };
    }
  }

  /** 이번에 부른 도구 calls개가 모두 스스로 답을 냈으면 그 답을, 아니면 null을 준다. */
  finish(calls: number): string | null {
    const said = this.#said;
    this.#said = [];
    return said.length === calls ? [...new Set(said)].join("\n") : null;
  }

  #say<T>(text: string, result: T): T {
    this.#said.push(text);
    return result;
  }

  #run(name: string, args: Args): Promise<unknown> {
    switch (name) {
      case "get_subway_arrivals": return this.#subwayArrivals(args);
      case "start_subway_alert": return this.#startSubway(args);
      case "find_bus_stop": return this.#findStop(args);
      case "get_bus_arrivals": return this.#busArrivals(args);
      case "start_bus_alert": return this.#startBus(args);
      case "open_picker": return this.#openPicker(args);
      case "save_favorite_stop": return this.#saveStop(args);
      case "answer_boarding": return this.#answer(args);
      case "add_routine": return this.#addRoutine(args);
      case "remove_routine": return this.#removeRoutine(args);
      case "list_alerts": return this.#listAlerts();
      case "cancel_alert": return this.#cancel(args);
      default: throw new UserError(`없는 도구입니다: ${name}`);
    }
  }

  #train(a: subway.Arrival) {
    const now = this.#now(), date = subway.kstDate(a.at);
    return {
      minutes: Math.floor((a.at - now) / 60_000), arrive_at: subway.kstTime(a.at), terminal: a.terminal,
      ...(date !== subway.kstDate(now) && { date }),
    };
  }

  // deno-lint-ignore require-await
  async #subwayArrivals(args: Args) {
    const now = this.#now(), station = subway.resolveStation(str(args, "station")), toward = optional(args, "toward");
    const base = { station: subway.display(station), basis: "시간표 기준", now: subway.kstTime(now) };
    if (toward) {
      return { ...base, toward: subway.resolveStation(toward), trains: subway.nextArrivals(station, now, toward).map((a) => this.#train(a)) };
    }
    const directions = Object.entries(subway.bothDirections(station, now)).map(([k, v]) => [k, v.map((a) => this.#train(a))]);
    return { ...base, directions: Object.fromEntries(directions) };
  }

  async #startSubway(args: Args) {
    const now = this.#now(), station = subway.resolveStation(str(args, "station")), toward = subway.resolveStation(str(args, "toward"));
    const want = this.#wanted(args), trains = subway.nextArrivals(station, want === null ? now : Math.max(now, want - 40 * 60_000), toward, 30);
    const train = suitable(trains, (t) => t.at - (want ?? now));
    if (!train) throw new UserError("해당하는 열차를 시간표에서 찾지 못했습니다.");
    const info = this.#train(train), reserved = await this.#reserve(subwayAlert(this.#user, train, now), parseRide({ kind: "subway", station, line: train.line, to: toward }));
    const at = trains.indexOf(train), others = (want === null ? [trains[at + 1]] : [trains[at - 1], trains[at + 1]]).filter(Boolean).map((t) => `${t.terminal}행 ${subway.kstTime(t.at)}`);
    return this.#say(`${want === null ? "" : mismatch(train.at - want, "열차가")}${subway.display(station)} ${train.terminal}행이 ${left(info.minutes)}, ${info.date ? `${info.date} ` : ""}${info.arrive_at}쯤 와요. (시간표 기준)${
      others.length ? `\n${want === null ? "그다음은" : "다른 열차는"} ${others.join(", ")}이에요.` : ""}\n${before(reserved.alerts_minutes_before)}`, { ...info, ...reserved });
  }

  /** 사용자가 원하는 도착 시각(ms). 말하지 않았으면 null */
  #wanted(args: Args): number | null {
    const now = this.#now(), minutes = args.in_minutes, time = optional(args, "arrive_at");
    if (minutes != null) {
      if (typeof minutes !== "number" || !(minutes >= 0 && minutes <= 720)) throw new UserError("in_minutes는 0~720 사이의 숫자여야 합니다.");
      return now + minutes * 60_000;
    }
    if (!time) return null;
    const at = /^([01]?\d|2[0-3]):[0-5]\d$/.test(time) ? Date.parse(`${subway.kstDate(now)}T${time.padStart(5, "0")}:00+09:00`) : NaN;
    if (Number.isNaN(at)) throw new UserError("arrive_at은 HH:MM로 적어야 합니다.");
    return at < now - 60_000 ? at + 86_400_000 : at; // 이미 지난 시각이면 내일
  }

  async #reserve(alert: NewAlert, ride: Ride | null) {
    await Promise.all([this.#repo.addAlert(alert), ride && this.#repo.useRide(this.#user, ride)]);
    const before = alert.pending.filter((t) => t > 0);
    return { alerts_minutes_before: before, ...(!before.length && { note: "곧 도착하므로 미리 알리지 않고, 도착하면 탔는지 묻는다." }) };
  }

  async #stop(args: Args, routeNo: string) {
    const stop_id = optional(args, "stop_id");
    if (stop_id) return { stop_id, stop_name: optional(args, "stop_name") ?? "" };
    const saved = await this.#repo.favorite(this.#user, routeNo), named = optional(args, "stop_name"), plain = (s: string) => s.replace(/\s/g, "");
    if (saved && (!named || plain(saved.stop_name) === plain(named))) return saved;
    if (named) {
      const stops = await this.#bus.findStops(routeNo, named), exact = stops.filter((s) => plain(s.stop_name) === plain(named)), found = exact.length ? exact : stops;
      if (found.length === 1) return { stop_id: found[0].stop_id, stop_name: found[0].stop_name };
      return null; // 양방향 정류소는 이름이 같아 화면에서 골라야 한다.
    }
    throw new UserError(`${routeNo}번을 어느 정류소에서 타는지 모릅니다. open_picker로 고르게 하세요.`);
  }

  #busInfo = (a: BusArrival) => ({ minutes: a.minutes === null ? null : Math.floor(a.minutes), arrive_at: a.minutes === null ? null : subway.kstTime(this.#now() + a.minutes * 60_000), state: a.state, location: a.location });

  async #findStop(args: Args) {
    return { stops: (await this.#bus.findStops(str(args, "route_no"), str(args, "stop_name"))).slice(0, 20) };
  }

  async #busArrivals(args: Args) {
    const routeNo = str(args, "route_no"), stop = await this.#stop(args, routeNo);
    if (!stop) return this.#openPicker({ kind: "bus", route_no: routeNo });
    const buses = (await this.#bus.arrivals(stop.stop_id, routeNo)).map(this.#busInfo);
    return {
      ...stop, basis: "실시간", buses,
      ...(!buses.length && { note: "도착 예정 버스가 없습니다. 운행 시간이 아니거나 이 정류소에 서지 않는 노선일 수 있습니다." }),
    };
  }

  async #startBus(args: Args) {
    const routeNo = str(args, "route_no"), stop = await this.#stop(args, routeNo);
    if (!stop) return this.#openPicker({ kind: "bus", route_no: routeNo });
    const want = this.#wanted(args), coming = (await this.#bus.arrivals(stop.stop_id, routeNo)).filter((a) => a.minutes !== null);
    const arrival = suitable(coming, (a) => a.minutes! * 60_000 - (want === null ? 0 : want - this.#now()));
    if (!arrival) throw new UserError("도착 시간을 알 수 있는 버스가 없어 알림을 예약하지 못했습니다.");
    const stop_name = optional(args, "stop_name") ?? stop.stop_name, label = `${stop_name} ${routeNo}번`.trim();
    const ride = stop_name ? parseRide({ kind: "bus", stop_id: stop.stop_id, stop_name, route_no: routeNo, direction: arrival.direction }) : null;
    const info = this.#busInfo(arrival), reserved = await this.#reserve(busAlert(this.#user, label, stop.stop_id, arrival), ride);
    return this.#say(`${want === null ? "" : mismatch(arrival.minutes! * 60_000 - (want - this.#now()), "버스가")}${label} 버스가 ${left(info.minutes!)}, ${info.arrive_at}쯤 와요. (실시간${info.location ? `, 지금 ${info.location}` : ""})${
      want !== null && coming.length > 1 ? `\n다른 버스는 ${coming.filter((a) => a !== arrival).map((a) => left(Math.floor(a.minutes!))).join(", ")}에 와요.` : ""}\n${before(reserved.alerts_minutes_before)}`, { ...info, ...reserved });
  }

  // deno-lint-ignore require-await
  async #openPicker(args: Args) {
    const kind = str(args, "kind"), station = optional(args, "station"), to = optional(args, "to");
    if (kind === "bus") this.picker = { kind, route_no: optional(args, "route_no"), to };
    else if (kind === "subway") this.picker = { kind, station: station && subway.resolveStation(station), to: to && subway.resolveStation(to) };
    else if (kind === "route") {
      const time = optional(args, "arrive_by"), arrive_by = time === undefined ? undefined : Date.parse(`${time.slice(0, 16)}:00+09:00`);
      if (arrive_by !== undefined && !(arrive_by > this.#now())) throw new UserError("arrive_by는 앞으로 올 시각을 YYYY-MM-DDTHH:MM로 적어야 합니다.");
      this.picker = { kind, from: optional(args, "from"), to, arrive_by };
    }
    else throw new UserError("kind는 bus, subway, route 중 하나여야 합니다.");
    return this.#say(kind === "route" ? "화면에서 길을 골라 알림을 눌러 주세요." : "화면에서 골라 주세요.", { opened: true });
  }

  async #saveStop(args: Args) {
    await this.#repo.saveFavorite(this.#user, str(args, "route_no"), { stop_id: str(args, "stop_id"), stop_name: str(args, "stop_name") });
    return this.#say("자주 타는 정류소로 저장했어요.", { saved: true });
  }

  async #answer(args: Args) {
    if (typeof args.boarded !== "boolean") throw new UserError("boarded는 true나 false여야 합니다.");
    const result = await boarding({ repo: this.#repo, bus: this.#bus, user: this.#user, now: this.#now() }, args.boarded);
    return this.#say(result.message, result);
  }

  async #addRoutine(args: Args) {
    const [, hour, minute] = str(args, "time").match(/^(\d{1,2}):(\d{2})$/) ?? [], station = optional(args, "station");
    if (!hour || +hour > 23 || +minute > 59) throw new UserError("time은 HH:MM로 적어야 합니다.");
    let ride: unknown;
    if (station) ride = { kind: "subway", station, to: str(args, "toward") };
    else {
      const route_no = str(args, "route_no"), stop = await this.#stop(args, route_no);
      if (!stop) return this.#openPicker({ kind: "bus", route_no });
      ride = { kind: "bus", route_no, stop_id: stop.stop_id, stop_name: stop.stop_name || str(args, "stop_name") };
    }
    const result = await addRoutine({ repo: this.#repo, user: this.#user, now: this.#now() }, { ride, minute: +hour * 60 + +minute, days: args.days });
    return this.#say(result.message, result);
  }

  async #removeRoutine(args: Args) {
    if (!Number.isInteger(args.routine_id) || !await this.#repo.removeRoutine(this.#user, args.routine_id as number)) throw new UserError("그런 반복 알림이 없습니다.");
    return this.#say("반복 알림을 지웠어요.", { removed: true });
  }

  async #listAlerts() {
    const [alerts, routines] = await Promise.all([this.#repo.alerts(this.#user), this.#repo.routines(this.#user)]);
    return { routines: routines.map((r) => ({ routine_id: r.id, label: rideLabel(r.ride), when: `${daysText(r.days)} ${clock(r.minute)}` })), alerts: alerts.map((a) => ({
      alert_id: a.id, label: a.label,
      ...(a.kind === "trip" ? { depart_at: subway.kstTime(a.data.depart), arrive_at: a.data.end && subway.kstTime(a.data.end) } : { minutes_before: a.pending.filter((t) => t > 0) }),
    })) };
  }

  async #cancel(args: Args) {
    const id = args.alert_id;
    if (id != null && !Number.isInteger(id)) throw new UserError("alert_id는 숫자여야 합니다.");
    const cancelled = await this.#repo.cancelAlerts(this.#user, id as number | undefined);
    return this.#say(cancelled ? `알림 ${cancelled}개를 취소했어요.` : "취소할 알림이 없어요.", { cancelled });
  }
}
