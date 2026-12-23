import assert from "node:assert/strict";
import { test } from "node:test";
import { tick } from "../supabase/functions/_shared/alerts.ts";
import type { BusArrival } from "../supabase/functions/_shared/bus.ts";
import { pick } from "../supabase/functions/_shared/pick.ts";
import { daysText, nextTime, parseRide } from "../supabase/functions/_shared/routine.ts";
import { kstTime, nextArrivals } from "../supabase/functions/_shared/subway.ts";
import { Toolbox } from "../supabase/functions/_shared/tools.ts";
import { MemoryRepo, T0 } from "./fakes.ts";

const MIN = 60_000, at = (text: string) => Date.parse(`${text}:00+09:00`);
const SUBWAY = { kind: "subway", station: "대구", line: "1", to: "하양" }, BUS = { kind: "bus", stop_id: "7", stop_name: "대구역앞", route_no: "401", direction: "1" };
const WEEK = [1, 2, 3, 4, 5];

class World {
  repo = new MemoryRepo();
  now = T0; // 2026-12-23 수요일 12:00
  sent: string[] = [];
  buses: { at: number; vehicle: string }[] = [];
  calls = 0;
  bus = { arrivals: async () => { this.calls++; return this.buses.filter((b) => b.at > this.now).map((b): BusArrival => ({ routeNo: "401", direction: "1", state: "", minutes: (b.at - this.now) / MIN, vehicle: b.vehicle, location: "", variant: "" })); } };
  // deno-lint-ignore no-explicit-any
  ask = (action: string, params = {}, user = "u"): Promise<any> => pick({ repo: this.repo, bus: this.bus, map: {}, user, now: this.now } as any, { action, ...params });
  // deno-lint-ignore no-explicit-any
  tick = () => tick({ repo: this.repo, bus: this.bus, now: this.now, send: async (_: string, t: string) => { this.sent.push(t); } } as any);
  async until(time: number) { while (this.now < time) { this.repo.now = this.now += 30_000; await this.tick(); } }
}

test("다음 알림 시각: 요일을 지키고, 평일만 고르면 공휴일은 쉰다", () => {
  assert.equal(nextTime(8 * 60, WEEK, at("2026-12-23T07:59")), at("2026-12-23T08:00"));
  assert.equal(nextTime(8 * 60, WEEK, at("2026-12-23T08:00")), at("2026-12-24T08:00"));
  assert.equal(nextTime(8 * 60, WEEK, at("2026-12-24T09:00")), at("2026-12-28T08:00")); // 성탄절과 주말을 건너뛴다.
  assert.equal(nextTime(8 * 60, [0, 1, 2, 3, 4, 5, 6], at("2026-12-24T09:00")), at("2026-12-25T08:00"));
  assert.throws(() => nextTime(0, [], T0), /요일/);
  assert.deepEqual([[6, 0], WEEK, [0, 1, 2, 3, 4, 5, 6], [3, 1]].map(daysText), ["주말", "평일", "매일", "월·수"]);
});

test("타는 곳을 확인하고 방향을 정한다", () => {
  assert.deepEqual(parseRide({ kind: "subway", station: "대구역", to: "하양" }), { ...SUBWAY, toward: "하양" });
  for (const bad of [null, { kind: "subway", station: "대구", to: "대구" }, { kind: "subway", station: "대구", to: "문양" }, { ...BUS, stop_id: "a b" }, { ...BUS, route_no: "" }]) assert.throws(() => parseRide(bad));
});

test("매일 알림: 정한 시각에 오는 열차를 10분 전부터 알려주고 다음 날로 넘긴다", async () => {
  const w = new World();
  const { message } = await w.ask("routine_add", { ride: SUBWAY, minute: 13 * 60, days: WEEK });
  assert.match(message, /^평일 13:00 알림을 만들었어요/);
  await w.until(at("2026-12-23T12:49"));
  assert.equal(w.sent.length, 0);
  const train = nextArrivals("대구", at("2026-12-23T13:00") - 1, "하양", 1)[0];
  await w.until(train.at + MIN);
  assert.ok(w.sent[0].startsWith(`대구역 → 하양 ${kstTime(train.at)} 도착 예정이에요.`), w.sent[0]);
  assert.deepEqual(w.sent.slice(1, 5).map((t) => t.match(/약 (\d)분/)?.[1]), ["7", "5", "3", "1"]);
  assert.match(w.sent[5], /타셨어요/);
  assert.equal(w.repo.routines_[0].next_at, new Date(at("2026-12-24T13:00")).toISOString());
});

test("매일 알림: 버스는 정한 시각부터 오는 것을 고르고, 아직 없으면 나타날 때 알린다", async () => {
  const w = new World();
  await w.ask("routine_add", { ride: BUS, minute: 13 * 60, days: [3] });
  w.buses = [{ at: at("2026-12-23T12:55"), vehicle: "이른 차" }];
  await w.until(at("2026-12-23T12:52"));
  assert.deepEqual([w.sent.length, w.repo.list.length], [0, 1]);
  w.buses.push({ at: at("2026-12-23T13:04"), vehicle: "맞는 차" });
  await w.until(at("2026-12-23T12:53"));
  assert.match(w.sent[0], /^다음 대구역앞 401번 약 1\d분 뒤 도착 \(13:04쯤/);
  const early = new World();
  await early.ask("routine_add", { ride: BUS, minute: 13 * 60, days: [3] });
  early.buses = [{ at: at("2026-12-23T12:55"), vehicle: "a" }, { at: at("2026-12-23T13:02"), vehicle: "b" }];
  await early.until(at("2026-12-23T12:51"));
  assert.match(early.sent[0], /대구역앞 401번 13:02쯤 도착 예정/);
});

test("매일 알림: 겹쳐 실행해도 한 번만, 오래 멈췄으면 건너뛰고, 이미 고른 같은 열차는 또 알리지 않는다", async () => {
  const w = new World();
  await w.ask("routine_add", { ride: SUBWAY, minute: 13 * 60, days: WEEK });
  w.now = at("2026-12-23T12:51");
  await Promise.all([w.tick(), w.tick()]);
  assert.equal(w.sent.length, 1);
  const late = new World();
  await late.ask("routine_add", { ride: SUBWAY, minute: 13 * 60, days: WEEK });
  late.now = at("2026-12-23T15:00");
  await late.tick();
  assert.deepEqual([late.sent.length, late.repo.list.length, late.repo.routines_[0].next_at], [0, 0, new Date(at("2026-12-24T13:00")).toISOString()]);
  const both = new World(), train = nextArrivals("대구", at("2026-12-23T13:00") - 1, "하양", 1)[0];
  await both.ask("routine_add", { ride: SUBWAY, minute: 13 * 60, days: WEEK });
  await both.ask("subway_alert", { station: "대구", line: "1", train_no: train.trainNo, at: train.at });
  await both.until(at("2026-12-23T12:51"));
  assert.deepEqual([both.sent.length, both.repo.list.length], [0, 1]);
});

test("매일 알림: 잘못된 값과 열차가 없는 시간은 거절하고, 남의 것은 지울 수 없다", async () => {
  const w = new World(), add = (p: object) => w.ask("routine_add", { ride: SUBWAY, minute: 480, days: WEEK, ...p });
  for (const bad of [{ minute: null }, { minute: 1440 }, { days: [] }, { days: [7] }, { ride: null }]) await assert.rejects(add(bad));
  await assert.rejects(add({ minute: 180 }), /열차가 없습니다/);
  await add({});
  await add({ days: [1] }); // 같은 시각이면 요일만 바꾼다.
  const { routines } = await w.ask("favorites");
  assert.deepEqual([routines.length, routines[0].days], [1, [1]]);
  await assert.rejects(w.ask("routine_remove", { id: routines[0].id }, "other"), /이미/);
  await w.ask("routine_remove", { id: routines[0].id });
  assert.equal(w.repo.routines_.length, 0);
  for (let i = 0; i < 10; i++) await add({ minute: 480 + i });
  await assert.rejects(add({ minute: 600 }), /10개까지/);
});

test("자주 타는 차: 많이 탄 순서로 보여주고 한 번에 다음 차를 예약한다", async () => {
  const w = new World();
  w.buses = [{ at: T0 + 30_000, vehicle: "너무 이름" }, { at: T0 + 8 * MIN, vehicle: "b" }];
  await w.ask("ride_alert", { ride: SUBWAY });
  await w.ask("ride_alert", { ride: BUS });
  assert.match((await w.ask("ride_alert", { ride: BUS })).message, /약 8분 뒤/);
  assert.deepEqual((await w.ask("favorites")).rides.map((r: { kind: string }) => r.kind), ["bus", "subway"]);
  assert.deepEqual((await w.ask("favorites", {}, "other")).rides, []);
  w.buses = [];
  await assert.rejects(w.ask("ride_alert", { ride: BUS }), /오는 차가 없습니다/);
});

test("채팅으로 매일 알림을 만들고 지운다", async () => {
  const w = new World();
  // deno-lint-ignore no-explicit-any
  const box = new Toolbox(w.repo, w.bus as any, "u", () => w.now), use = async (name: string, args = {}): Promise<any> => await box.call(name, args);
  assert.match((await use("add_routine", { station: "대구역", toward: "하양", time: "08:00", days: WEEK })).result.message, /평일 08:00/);
  assert.match((await use("add_routine", { route_no: "401", time: "8:00", days: WEEK })).error, /open_picker/);
  assert.match((await use("add_routine", { station: "대구역", toward: "하양", time: "25:00", days: WEEK })).error, /HH:MM/);
  const { routines } = (await use("list_alerts")).result;
  assert.deepEqual(routines, [{ routine_id: routines[0].routine_id, label: "대구역 → 하양", when: "평일 08:00" }]);
  assert.deepEqual((await use("remove_routine", { routine_id: routines[0].routine_id })).result, { removed: true });
});
