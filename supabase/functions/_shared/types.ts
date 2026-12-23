import type { Ride, Routine } from "./routine.ts";
import type { TripState } from "./trip.ts";

/** 사용자에게 그대로 보여줄 수 있는 오류. 인증키나 URL을 넣지 않는다. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type AlertData = {
  at?: number; // 지하철: 도착 시각(ms)
  stop_id?: string; route_no?: string; direction?: string; vehicle?: string; // 버스
  last?: number; misses?: number;
  terminal?: string; // 지하철: 종착역
  asked?: number; // 탔는지 물어본 시각(ms)
  seek?: boolean; // 다음 버스가 나타나기를 기다리는 중
  after?: number; // 기다릴 때, 이 시각(ms)부터 오는 버스만 고른다.
};
/** pending은 7, 5, 3, 1분 중 남은 알림과 0(도착하면 탔는지 묻기). 물어본 뒤에는 -1 하나만 남는다. 여정은 바뀔 때마다 1씩 느는 번호 하나를 넣어 겹친 실행을 가려낸다. */

type Row<Kind, Data> = { id: number; user_id: string; kind: Kind; target: string; label: string; data: Data; pending: number[]; created_at: string };
export type ArrivalAlert = Row<"subway" | "bus", AlertData>;
export type TripAlert = Row<"trip", TripState>;
export type Alert = ArrivalAlert | TripAlert;
export type NewAlert = Omit<ArrivalAlert, "id" | "created_at"> | (Omit<TripAlert, "id" | "created_at"> & { map?: MapLine[] | null });
/** 지도에 그릴 구간 하나. 화면의 directions.js가 만든다. */
export type MapLine = { kind: "walk" | "bus" | "subway"; line: number | null; name: string; label: string; from: string; to: string; rough: boolean; path: [number, number][] };
export type Favorite = { stop_id: string; stop_name: string };
/** 사용자가 눌러서 고르는 화면 */
export type Picker = { kind: "bus"; route_no?: string; to?: string } | { kind: "subway"; station?: string; to?: string } | { kind: "route"; from?: string; to?: string; arrive_by?: number };
export type Subscription = { endpoint: string; p256dh: string; auth: string };
// deno-lint-ignore no-explicit-any
export type Content = { role: string; parts: any[] };

/** 저장소. 실제로는 Supabase, 테스트에서는 메모리를 쓴다. */
export interface Repo {
  getCache<T>(key: string, maxAgeMs: number): Promise<T | null>;
  setCache(key: string, value: unknown): Promise<void>;

  addMessage(userId: string, role: "user" | "bot", content: string): Promise<void>;
  /** AI 없이 바로 답한 질문과 답. 답은 없을 수도 있다. */
  addNote(userId: string, question: string, reply?: string): Promise<void>;
  countQuestions(userId: string, since: number): Promise<number>;
  recentTurns(userId: string, limit: number): Promise<Content[][]>;
  addTurn(userId: string, contents: Content[]): Promise<void>;

  favorite(userId: string, routeNo: string): Promise<Favorite | null>;
  favorites(userId: string): Promise<(Favorite & { route_no: string })[]>;
  saveFavorite(userId: string, routeNo: string, favorite: Favorite): Promise<void>;

  /** 이 차의 알림을 받을 때마다 횟수를 센다. */
  useRide(userId: string, ride: Ride): Promise<void>;
  /** 자주 탄 순서 */
  rides(userId: string, limit: number): Promise<Ride[]>;
  routines(userId: string): Promise<Routine[]>;
  /** 시각이 until 이전인 모든 사용자의 반복 알림 */
  dueRoutines(until: number): Promise<Routine[]>;
  addRoutine(routine: Omit<Routine, "id">): Promise<void>;
  removeRoutine(userId: string, id: number): Promise<boolean>;
  /** 다음 시각으로 넘긴다. 다른 실행이 먼저 했으면 false */
  advanceRoutine(routine: Routine, next: number): Promise<boolean>;

  addAlert(alert: NewAlert): Promise<void>;
  alerts(userId?: string): Promise<Alert[]>;
  cancelAlerts(userId: string, id?: number): Promise<number>;
  /** 다른 실행이 먼저 처리했으면 false. 같은 알림이 두 번 가지 않게 한다. */
  advanceAlert(alert: Alert, pending: number[], data: Alert["data"]): Promise<boolean>;

  subscriptions(userId: string): Promise<Subscription[]>;
  removeSubscription(endpoint: string): Promise<void>;
}
