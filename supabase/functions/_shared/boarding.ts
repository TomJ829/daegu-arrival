// "타셨어요?"에 대한 대답. 탔으면 이어가고, 못 탔으면 같은 곳에서 다음 차를 찾는다.
import { busAlert, seekBus, subwayAlert } from "./alerts.ts";
import type { BusClient } from "./bus.ts";
import { directions, kstTime } from "./subway.ts";
import { boarded, missed, rideText, step } from "./trip.ts";
import { type Alert, type ArrivalAlert, type NewAlert, type Repo, type TripAlert, UserError } from "./types.ts";

type Deps = { repo: Repo; bus: Pick<BusClient, "arrivals" | "stopArrivals">; user: string; now: number };
const askedAt = (a: Alert) => (a.kind === "trip" ? a.data.ask : a.data.asked) ?? 0;
const minutesText = (ms: number) => ms < 60_000 ? "곧" : `약 ${Math.floor(ms / 60_000)}분 뒤`;

/** id가 없으면 가장 최근에 물어본 알림에 대한 대답이다. */
export async function boarding(deps: Deps, yes: boolean, id?: number): Promise<{ message: string }> {
  const alerts = await deps.repo.alerts(deps.user);
  const alert = id === undefined ? alerts.filter(askedAt).sort((a, b) => askedAt(b) - askedAt(a))[0] : alerts.find((a) => a.id === id);
  if (!alert) throw new UserError(id === undefined ? "지금 확인할 차가 없습니다." : "이미 끝난 알림입니다.");
  const message = alert.kind === "trip" ? await answerTrip(deps, alert, yes) : yes ? await finish(deps, alert) : await nextVehicle(deps, alert);
  await deps.repo.addMessage(deps.user, "bot", message);
  return { message };
}

async function answerTrip({ repo, bus, now }: Deps, alert: TripAlert, yes: boolean): Promise<string> {
  const save = async (state: TripAlert["data"], done = false) => {
    if (!await repo.advanceAlert(alert, done ? [] : [alert.pending[0] + 1], state)) throw new UserError("잠시 뒤 다시 눌러 주세요.", 409);
  };
  if (yes) {
    const state = boarded(alert.data), arrived = state.i === state.trip.legs.length && state.told; // 내릴 안내까지 이미 했다.
    await save(state, arrived);
    return `좋아요! ${rideText(state)}`;
  }
  const { state, texts } = await step(missed(alert.data, now), now, (stop) => bus.stopArrivals(stop));
  await save(state);
  if (!state.target) return "지금은 다음 차가 보이지 않아요. 잡히면 바로 알려드릴게요.";
  const by = state.trip.arrive_by, late = by !== null && state.end !== null && state.end > by ? ` 약속보다 ${Math.ceil((state.end - by) / 60_000)}분 늦을 수 있어요.` : "";
  return `괜찮아요, 다음 차를 찾았어요.\n${texts.join("\n")}${state.end === null ? "" : `\n${kstTime(state.end)}쯤 ${state.trip.to}에 도착해요.`}${late}`;
}

/** 먼저 지우는 데 성공한 쪽만 이어간다. 두 번 눌러도 한 번만 처리된다. */
async function take({ repo, user }: Deps, alert: ArrivalAlert) {
  if (!await repo.cancelAlerts(user, alert.id)) throw new UserError("이미 끝난 알림입니다.");
}

async function finish(deps: Deps, alert: ArrivalAlert): Promise<string> {
  await take(deps, alert);
  return "좋아요! 조심히 가세요. 이 알림은 마칠게요.";
}

async function nextVehicle(deps: Deps, alert: ArrivalAlert): Promise<string> {
  const { now, user, repo } = deps, { data } = alert;
  const start = async (next: NewAlert) => { await take(deps, alert); await repo.addAlert(next); };
  const found = (label: string, at: number, basis: string, extra = "") => `괜찮아요, 다음 차를 찾았어요.\n${label} ${minutesText(at - now)} 도착 (${kstTime(at)}쯤, ${basis})${extra}\n도착하기 전에 다시 알려드릴게요.`;
  if (alert.kind === "bus") {
    const list = (await deps.bus.arrivals(data.stop_id!, data.route_no!)).filter((a) => a.minutes !== null && a.direction === data.direction && (!data.vehicle || a.vehicle !== data.vehicle));
    if (!list.length) {
      await start(seekBus(alert));
      return "지금은 다음 버스가 보이지 않아요. 잡히면 바로 알려드릴게요.";
    }
    await start(busAlert(user, alert.label, data.stop_id!, list[0]));
    return found(alert.label, now + list[0].minutes! * 60_000, "실시간", list[1] ? `\n그다음은 ${minutesText(list[1].minutes! * 60_000)} (${kstTime(now + list[1].minutes! * 60_000)}쯤)` : "");
  }
  const [station, line, toward] = alert.target.split(":");
  const trains = directions(station, line, now, 8).flatMap((d) => d.trains).filter((t) => t.toward === toward && t.at > Math.max(now, data.at!));
  // 도중에 끝나는 열차는 가려는 곳까지 안 갈 수 있다. 놓친 열차만큼 가는 열차를 고른다.
  const far = trains.find((t) => t.terminal === data.terminal || t.terminal === toward) ?? trains[0];
  if (!far) {
    await take(deps, alert);
    return "오늘은 다음 열차가 없어요.";
  }
  const next = subwayAlert(user, far, now), sooner = trains[0] === far ? "" : `\n그 전에 ${trains[0].terminal}행이 ${minutesText(trains[0].at - now)} 와요.`;
  await start(next);
  return found(next.label, far.at, "시간표 기준", sooner);
}
