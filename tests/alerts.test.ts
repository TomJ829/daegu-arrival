import assert from "node:assert/strict";
import { test } from "node:test";
import { busAlert, subwayAlert, tick } from "../supabase/functions/_shared/alerts.ts";
import type { BusArrival } from "../supabase/functions/_shared/bus.ts";
import { boarding } from "../supabase/functions/_shared/boarding.ts";
import { nextArrivals } from "../supabase/functions/_shared/subway.ts";
import { UserError } from "../supabase/functions/_shared/types.ts";
import { MemoryRepo, T0 } from "./fakes.ts";

const bus = (minutes: number, vehicle = "A"): BusArrival => ({ routeNo: "401", direction: "1", state: "", minutes, vehicle, location: "" });
const train = (at: number) => ({ line: "1", trainNo: "1", station: "대구", toward: "하양", terminal: "하양", at });

class World {
  repo = new MemoryRepo();
  sent: [string, string][] = [];
  buses: BusArrival[] | Error = [];
  calls = 0;
  now = T0;
  deps = () => ({
    repo: this.repo, now: this.now,
    send: async (user: string, text: string) => { this.sent.push([user, text]); },
    bus: { arrivals: async () => { this.calls++; if (this.buses instanceof Error) throw this.buses; return this.buses; } },
  });
  async step(...buses: BusArrival[]) { this.buses = buses; this.now += 30_000; await tick(this.deps()); }
  subway(minutes: number, user = "u") { return this.repo.addAlert(subwayAlert(user, train(this.now + minutes * 60_000), this.now)); }
  bus(minutes: number, vehicle = "A", user = "u") { return this.repo.addAlert(busAlert(user, "대구역앞 401번", "S", bus(minutes, vehicle))); }
  minutes = () => this.sent.flatMap(([, t]) => t.match(/약 (\d+)분/)?.[1] ?? []).map(Number);
}

test("지하철은 7, 5, 3, 1분 전에 한 번씩", async () => {
  const w = new World();
  await w.subway(9);
  for (let i = 0; i < 22; i++) await w.step();
  assert.deepEqual(w.minutes(), [7, 5, 3, 1]);
  assert.ok(w.sent.slice(0, 4).every(([, t]) => t.includes("시간표 기준")));
  assert.deepEqual(w.sent.slice(4), [["u", "대구역 하양행 열차 타셨어요?"]]);
});

test("지난 시점은 건너뛴다", () => {
  const pending = (m: number) => subwayAlert("u", train(T0 + m * 60_000), T0).pending;
  assert.deepEqual([pending(9), pending(7), pending(6), pending(0.5)], [[7, 5, 3, 1, 0], [5, 3, 1, 0], [5, 3, 1, 0], [0]]);
});

test("실행이 겹쳐도 한 번만 보낸다", async () => {
  const w = new World();
  await w.subway(7.2);
  await w.bus(7.2);
  w.now += 30_000;
  w.buses = [bus(6.7)];
  await Promise.all([tick(w.deps()), tick(w.deps()), tick(w.deps())]);
  assert.deepEqual(w.minutes(), [7, 7]);
});

test("오래 멈췄다가 지나간 열차는 조용히 지운다", async () => {
  const w = new World();
  await w.subway(9);
  w.now += 30 * 60_000;
  await w.step();
  assert.deepEqual([w.sent, w.repo.list], [[], []]);
});

test("버스 시간이 건너뛰면 실제 시간으로 한 번만", async () => {
  const w = new World();
  await w.bus(8);
  for (const m of [7, 6.9, 4, 3.9, 3, 0.9]) await w.step(bus(m));
  assert.deepEqual(w.minutes(), [7, 4, 3, 1]);
  await w.step(); // 다 와서 목록에서 사라졌다.
  assert.equal(w.sent.at(-1)![1], "대구역앞 401번 버스 타셨어요?");
});

test("같은 차량을 따라간다", async () => {
  const w = new World();
  await w.bus(8, "A");
  await w.step(bus(2, "B"), bus(8, "A"));
  assert.deepEqual(w.sent, []);
});

test("차량 번호가 없으면 다음 차로 넘어갈 때 마친다", async () => {
  const w = new World();
  await w.bus(4, "");
  await w.step(bus(3, ""));
  await w.step(bus(15, ""));
  assert.deepEqual(w.minutes(), [3]);
  assert.match(w.sent.at(-1)![1], /마칩니다/);
  assert.equal(w.repo.list.length, 0);
});

test("버스 조회 실패를 견디고, 계속되면 한 번만 알린다", async () => {
  const w = new World();
  await w.bus(8);
  await w.step();
  await w.step(bus(7));
  assert.deepEqual(w.minutes(), [7]);
  w.buses = new UserError("x");
  for (let i = 0; i < 13; i++) { w.now += 30_000; await tick(w.deps()); }
  assert.equal(w.sent.filter(([, t]) => t.includes("마칩니다")).length, 1);
});

test("한 알림의 오류가 다른 알림을 막지 않고, 같은 버스는 묶어서 조회한다", async () => {
  const w = new World();
  await w.bus(20, "A", "u1");
  await w.bus(20, "A", "u2");
  await w.subway(7.2, "u3");
  w.buses = new Error("예상 못한 오류");
  w.now += 30_000;
  await tick(w.deps());
  assert.equal(w.calls, 1);
  assert.deepEqual(w.sent.map(([u]) => u), ["u3"]);
});

// deno-lint-ignore no-explicit-any
const reply = (w: World, yes: boolean, id?: number) => boarding({ ...w.deps(), user: "u" } as any, yes, id);

test("버스 하나만 고른 알림도 탔는지 묻고, 대답이 없으면 조용히 마친다", async () => {
  const w = new World();
  await w.bus(2);
  await w.step(bus(0.2));
  assert.equal(w.sent.at(-1)![1], "대구역앞 401번 버스 타셨어요?");
  const calls = w.calls;
  for (let i = 0; i < 13; i++) await w.step(bus(9, "B"));
  assert.deepEqual([w.repo.list.length, w.sent.length, w.calls], [1, 1, calls]); // 기다리는 동안 버스를 조회하지 않는다.
  await w.step();
  assert.deepEqual([w.repo.list.length, w.sent.length], [0, 1]);
  await assert.rejects(reply(w, true), /확인할 차가 없/);
});

test("못 탔다고 하면 다음 버스를 따라간다", async () => {
  const w = new World();
  await w.bus(2);
  await w.step(bus(0.2));
  w.buses = [bus(0.1), bus(12, "B"), bus(30, "C")];
  assert.match((await reply(w, false)).message, /대구역앞 401번 약 12분 뒤 도착 \(\d\d:\d\d쯤, 실시간\)\n그다음은 약 30분 뒤 \(\d\d:\d\d쯤\)/);
  await w.step(bus(6.8, "B"));
  assert.deepEqual(w.minutes(), [7]);
  await w.step(bus(0.2, "B"));
  w.buses = [];
  assert.match((await reply(w, false)).message, /보이지 않아요/);
  await w.step(bus(1, "B")); // 놓친 버스는 다시 잡지 않는다.
  await w.step(bus(9, "C"));
  assert.match(w.sent.at(-1)![1], /^다음 대구역앞 401번 약 9분 뒤 도착/);
});

test("놓친 열차 다음에는 가려는 곳까지 가는 열차를 고른다", async () => {
  const w = new World(), first = nextArrivals("대구", T0, "하양", 1)[0];
  await w.repo.addAlert(subwayAlert("u", first, w.now));
  w.now = first.at;
  await w.step();
  assert.match(w.sent.at(-1)![1], /타셨어요/);
  const { message } = await reply(w, false), next = nextArrivals("대구", first.at + 1000, "하양", 1)[0];
  assert.equal(w.repo.list[0].kind === "subway" && w.repo.list[0].data.at, next.at);
  assert.match(message, /대구역 하양행 열차 약 \d+분 뒤 도착 \(\d\d:\d\d쯤, 시간표 기준\)/);
  await assert.rejects(reply(w, true, 999), /끝난/);
});
