import assert from "node:assert/strict";
import { test } from "node:test";
import { tick } from "../supabase/functions/_shared/alerts.ts";
import type { BusArrival } from "../supabase/functions/_shared/bus.ts";
import { pick } from "../supabase/functions/_shared/pick.ts";
import { arriveIfLeaving, latestDeparture, parseTrip, type Trip, type TripState } from "../supabase/functions/_shared/trip.ts";
import { MemoryRepo, T0 } from "./fakes.ts";

const MIN = 60_000;
const SUBWAY = { kind: "subway", from: "대구", to: "반월당", walk: 5, minutes: 4, buses: [] };
const BUS = { kind: "bus", from: "반월당앞", to: "수성못", walk: 3, minutes: 20, buses: [{ route_no: "401", stop_id: "7", dir: null, skip: ["X"] }] };
const trip = (legs: unknown[], arrive_by: number | null = null) => ({ from: "집", to: "수성못", legs, walk_end: 6, arrive_by });
const clock = (text: string) => Date.parse(`2026-12-24T${text}:00+09:00`); // 목요일

/** 정해진 시각에 정류소에 오는 버스들로 30초마다 시계를 돌린다. */
class World {
  repo = new MemoryRepo();
  sent: { at: number; text: string; ask?: number }[] = [];
  now = T0;
  calls = 0;
  fail = false;
  buses: { at: number; vehicle: string; variant?: string }[] = [];
  bus = {
    stopArrivals: async (id: string): Promise<BusArrival[]> => {
      assert.equal(id, "7");
      this.calls++;
      if (this.fail) throw new Error("x");
      return this.buses.filter((b) => b.at > this.now && b.at < this.now + 40 * MIN)
        .map((b) => ({ routeNo: "401", direction: "0", state: "", location: "", variant: b.variant ?? "", vehicle: b.vehicle, minutes: (b.at - this.now) / MIN }));
    },
  };
  // deno-lint-ignore no-explicit-any
  ask = (action: string, body: unknown): Promise<any> => pick({ repo: this.repo, bus: this.bus, user: "u", now: this.now } as any, { action, ...body as object });
  // deno-lint-ignore no-explicit-any
  tick = () => tick({ repo: this.repo, bus: this.bus, now: this.now, send: async (_: string, text: string, ask?: number) => { this.sent.push({ at: this.now, text, ask }); } } as any);
  async run(until: () => boolean, max = 600) { for (let i = 0; i < max && !until(); i++) { this.now += 30_000; await this.tick(); } assert.ok(until(), "끝나지 않음"); }
  get state() { return this.repo.list[0]?.data as TripState; }
}
const done = (w: World) => () => !w.repo.list.length;

test("갈아탈 버스는 지하철에서 내릴 때부터, 내린 뒤에 탈 수 있는 것만 알린다", async () => {
  const w = new World();
  const { message } = await w.ask("trip_start", { trip: trip([SUBWAY, BUS]) });
  assert.match(message, /^지금 출발하세요! .*쯤 수성못에 도착해요\.\n대구역까지 걸어서 5분 · 1호선 .*행 열차 약 \d+분 뒤 도착 \(\d\d:\d\d쯤, 시간표 기준\)$/);
  const board = w.state.target!.at, off = board + 4 * MIN, ready = off + 3 * MIN;
  assert.ok(board >= T0 + 5 * MIN);
  // 지하철과 같은 때 오는 버스, 내려서 걷는 동안 떠나는 버스, 탈 수 있는 버스
  w.buses = [{ at: board, vehicle: "a" }, { at: ready - MIN, vehicle: "b" }, { at: ready + MIN, vehicle: "z", variant: "X" }, { at: ready + 8 * MIN, vehicle: "c" }];
  await w.run(done(w));
  const asked = w.sent.filter((s) => s.ask), told = w.sent.filter((s) => !s.ask && !s.text.startsWith("대답이 없어"));
  assert.deepEqual(asked.map((s) => s.text.replace(/호선.*열차/, "호선 열차")), ["대구역에서 1호선 열차 타셨어요?", "반월당앞에서 401번 버스 타셨어요?"]);
  const early = told.filter((s) => s.at < off - 2 * MIN), rest = told.slice(early.length).map((s) => s.text);
  assert.ok(early.every((s) => s.text.includes("1호선") && !s.text.includes("401")), JSON.stringify(early));
  assert.match(rest[0], /^곧 반월당역에 도착해요\. 내려서 갈아타세요\.\n반월당앞까지 걸어서 3분 · 401번 약 1[23]분 뒤/);
  assert.deepEqual(rest.slice(1, 5).map((t) => t.match(/^반월당앞에서 401번 약 (\d)분/)?.[1]), ["7", "5", "3", "1"]);
  assert.equal(rest.length, 6);
  const last = w.sent.at(-1)!, end = ready + 8 * MIN + 20 * MIN;
  assert.match(last.text, /^곧 수성못에 도착해요.*걸어서 6분/);
  assert.ok(Math.abs(last.at - (end - 2 * MIN)) <= MIN);
  // 목적지 도착 예상 시각은 실제 버스를 안 뒤에는 끝까지 맞는다.
  const hhmm = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(11, 16), final = end + 6 * MIN;
  assert.ok(rest[4].endsWith(`수성못에는 ${hhmm(final)}쯤 도착할 예정이에요.`) || rest[4].endsWith(`수성못에는 ${hhmm(final - MIN)}쯤 도착할 예정이에요.`), rest[4]);
});

test("도착 시간을 정하면 10분 전에 도착하도록 출발을 알린다", async () => {
  const w = new World(), by = clock("09:00");
  const { message } = await w.ask("trip_start", { trip: trip([SUBWAY, BUS], by) });
  const depart = w.state.depart, planned = parseTrip(trip([SUBWAY, BUS], by), T0);
  assert.match(message, /12\/24 09:00 약속이면 12\/24 07:\d\d에 출발하세요/);
  assert.ok(arriveIfLeaving(planned, depart)! <= by - 10 * MIN);
  assert.ok(arriveIfLeaving(planned, depart + MIN)! > by - 10 * MIN); // 1분만 늦어도 안 되는 가장 늦은 시각
  w.now = depart - 3 * MIN;
  await w.run(() => w.sent.length > 0, 10);
  assert.ok(Math.abs(w.sent[0].at - depart) <= 30_000);
  assert.match(w.sent[0].text, /^지금 출발하세요! 08:\d\d쯤 수성못에 도착해요 \(약속 09:00\)\.\n대구역까지/);
  assert.equal(w.calls, 0); // 지하철을 먼저 타므로 미리 버스를 묻지 않는다.
});

test("첫 버스가 뜸하면 일찍 나가게 하고, 멀리 있는 예약은 조회하지 않는다", async () => {
  const w = new World(), by = clock("09:00"), first = { ...BUS, walk: 4 };
  await w.ask("trip_start", { trip: trip([first], by) });
  const depart = w.state.depart;
  assert.equal(depart, by - (10 + 6 + 20 + 10 + 4) * MIN);
  await w.tick();
  assert.equal(w.calls, 0);
  assert.equal(w.state.wake, depart - 20 * MIN);
  w.now = depart - 21 * MIN;
  w.buses = [{ at: depart - 8 * MIN, vehicle: "a" }, { at: depart + 32 * MIN, vehicle: "b" }];
  await w.run(() => w.sent.length > 0);
  assert.ok(Math.abs(w.sent[0].at - (depart - 14 * MIN)) <= 30_000);
  assert.match(w.sent[0].text, /401번 약 [56]분 뒤/);
  assert.ok(w.calls <= 6, String(w.calls));
});

test("자주 오는 버스면 계산한 시각에 출발한다", async () => {
  const w = new World(), by = clock("09:00");
  await w.ask("trip_start", { trip: trip([BUS], by) });
  const depart = w.state.depart;
  w.now = depart - 21 * MIN;
  w.buses = Array.from({ length: 12 }, (_, i) => ({ at: depart + (i * 8 - 30) * MIN, vehicle: `v${i}` }));
  await w.run(() => w.sent.length > 0);
  assert.ok(Math.abs(w.sent[0].at - depart) <= 30_000);
});

test("이미 늦었으면 바로 알리고 얼마나 늦는지 말한다", async () => {
  const w = new World();
  const { message } = await w.ask("trip_start", { trip: trip([SUBWAY, BUS], T0 + 20 * MIN) });
  assert.match(message, /약속보다 \d+분 늦을 수 있어요/);
  assert.equal(w.state.stage, "go");
});

test("못 탔으면 같은 구간에서 다음 차를 찾는다", async () => {
  const w = new World();
  await w.ask("trip_start", { trip: trip([SUBWAY, BUS]) });
  const { id } = w.repo.list[0], board = w.state.target!.at;
  await assert.rejects(w.ask("trip_missed", { id }), /타고 가는 중이 아닙니다/);
  await w.run(() => w.state.i === 1);
  await assert.rejects(w.ask("trip_missed", { id: 999 }), /끝난/);
  const { message } = await w.ask("trip_missed", { id });
  assert.equal(w.state.i, 0);
  assert.ok(w.state.target!.at > board);
  assert.match(message, /다음 차를 찾았어요\.\n대구역에서 1호선 .*뒤 도착.*\n\d\d:\d\d쯤 수성못에 도착해요/s);
  await w.run(() => w.state.i === 1); // 다음 차에도 다시 묻는다.
  assert.match(w.sent.at(-1)!.text, /타셨어요/);
});

const LONG = { ...BUS, from: "출발지", to: "환승지", walk: 0, minutes: 30 };
/** 버스가 와서 탔는지 묻는 데까지 간다. */
async function arrive(legs: unknown[]) {
  const w = new World();
  w.buses = [{ at: T0 + 5 * MIN, vehicle: "a" }, { at: T0 + 17 * MIN, vehicle: "b" }];
  await w.ask("trip_start", { trip: trip(legs) });
  await w.run(() => w.sent.some((s) => s.ask));
  return { w, id: w.repo.list[0].id };
}

test("길 모양은 예약과 함께 저장하고, 이상하면 지도만 뺀다", async () => {
  const line = { kind: "bus", line: null, name: "401번", label: "401번", from: "출발지", to: "환승지", rough: false, path: [[128.6, 35.87], [128.61, 35.88]] };
  const start = async (map: unknown) => {
    const w = new World();
    await w.ask("trip_start", { trip: trip([SUBWAY, BUS]), map });
    // deno-lint-ignore no-explicit-any
    return { w, row: w.repo.list[0] as any };
  };
  const { w, row } = await start([{ ...line, extra: "버림" }]);
  assert.deepEqual([row.map, row.data.trip.map], [[line], true]);
  await w.run(() => w.state.i === 1);
  assert.equal(w.state.trip.map, true);
  // 길을 모르는 구간이 있어도, 예전 화면이 호선을 글자로 보내도 지도는 남긴다.
  assert.deepEqual((await start([{ ...line, rough: true }])).row.map, [{ ...line, rough: true }]);
  assert.deepEqual((await start([{ ...line, kind: "subway", line: "1" }])).row.map, [{ ...line, kind: "subway", line: 1 }]);
  for (const bad of [undefined, [], [{ ...line, line: 4 }], [{ ...line, path: [[1, 2], [3, 4]] }], [{ ...line, name: 3 }], [{ ...line, path: Array(7000).fill([128.6, 35.8]) }]]) {
    const { row } = await start(bad);
    assert.deepEqual([row.map, row.data.trip.map], [null, false]);
  }
});

test("탔다고 하면 환승할 곳에 언제 닿는지 알려준다", async () => {
  const { w, id } = await arrive([LONG, SUBWAY]), asked = w.now;
  assert.equal(w.sent.at(-1)!.ask, id);
  assert.match((await w.ask("boarding", { id, boarded: true })).message, /^좋아요! 환승지에 12:3\d쯤 도착해요\. 그때 대구역에서 갈아탈 차를 알려드릴게요\. 수성못에는 1\d:\d\d쯤 도착할 예정이에요\.$/);
  const before = w.sent.length;
  await w.run(() => w.sent.length > before);
  assert.match(w.sent.at(-1)!.text, /^곧 환승지에 도착해요\. 내려서 갈아타세요/); // 다시 묻거나 "대답이 없어"라고 하지 않는다.
  assert.ok(w.now - asked > 25 * MIN);
});

test("7분 동안 대답이 없으면 탄 것으로 본다", async () => {
  const { w, id } = await arrive([LONG, SUBWAY]), asked = w.now, before = w.sent.length;
  await w.run(() => w.sent.length > before);
  assert.ok(Math.abs(w.now - asked - 7 * MIN) <= 30_000);
  assert.match(w.sent.at(-1)!.text, /^대답이 없어 탄 것으로 볼게요\. 환승지에/);
  assert.equal(w.state.i, 1);
  await w.ask("boarding", { id, boarded: false }); // 그 뒤에도 타고 가는 동안에는 바로잡을 수 있다.
  assert.equal(w.state.i, 0);
});

test("못 탔다고 하면 놓친 차를 빼고 다음 버스를 찾고, 없으면 나타날 때 알린다", async () => {
  const { w, id } = await arrive([LONG]);
  w.buses[0].at = w.now + 2 * MIN; // 놓친 버스가 아직 목록에 남아 있어도 고르지 않는다.
  assert.match((await w.ask("boarding", { id, boarded: false })).message, /출발지에서 401번 약 1[12]분 뒤/);
  assert.equal(w.state.target!.vehicle, "401/b");
  const none = await arrive([LONG]);
  none.w.buses = [];
  assert.match((await none.w.ask("boarding", { id: none.id, boarded: false })).message, /보이지 않아요/);
  none.w.buses = [{ at: none.w.now + 20 * MIN, vehicle: "c" }];
  const before = none.w.sent.length;
  await none.w.run(() => none.w.sent.length > before, 3);
  assert.match(none.w.sent.at(-1)!.text, /401번 약 \d+분 뒤/);
});

test("금방 내리는 구간도 대답할 때까지 기다렸다가 마친다", async () => {
  const short = { ...LONG, minutes: 3 }, { w, id } = await arrive([short]);
  await w.run(() => /조심히|곧 환승지에 도착/.test(w.sent.at(-1)!.text));
  assert.equal(w.repo.list.length, 1);
  assert.match((await w.ask("boarding", { id, boarded: false })).message, /다음 차를 찾았어요/);
  const quiet = await arrive([short]), asked = quiet.w.now;
  await quiet.w.run(done(quiet.w));
  assert.ok(quiet.w.now - asked >= 7 * MIN);
  const yes = await arrive([short]);
  await yes.w.run(() => /곧 환승지에 도착/.test(yes.w.sent.at(-1)!.text));
  await yes.w.ask("boarding", { id: yes.id, boarded: true });
  assert.equal(yes.w.repo.list.length, 0);
  await assert.rejects(yes.w.ask("boarding", { id: yes.id, boarded: true }), /끝난/);
  await assert.rejects(yes.w.ask("boarding", { id: yes.id, boarded: "네" }), /올바르지/);
});

test("버스 조회가 끊겨도 마지막으로 안 시각으로 이어가고, 끝내 안 오면 마친다", async () => {
  const w = new World();
  w.buses = [{ at: T0 + 9 * MIN, vehicle: "a" }];
  await w.ask("trip_start", { trip: trip([BUS]) });
  w.fail = true;
  await w.run(() => w.state.i === 1);
  assert.ok(Math.abs(w.now - (T0 + 9 * MIN)) <= 30_000);
  const none = new World();
  assert.match((await none.ask("trip_start", { trip: trip([BUS]) })).message, /아직 오는 버스가 없어요/);
  await none.run(done(none));
  assert.match(none.sent.at(-1)!.text, /알림을 마칩니다/);
});

test("실행이 겹쳐도 한 번만 보낸다", async () => {
  const w = new World();
  await w.ask("trip_start", { trip: trip([SUBWAY], clock("09:00")) });
  w.now = w.state.depart;
  await Promise.all([w.tick(), w.tick()]);
  assert.equal(w.sent.length, 1);
});

test("지금 가는 길은 하나만, 예약은 여러 개", async () => {
  const w = new World();
  for (const by of [null, null, clock("09:00"), clock("10:00"), clock("10:00")]) await w.ask("trip_start", { trip: trip([SUBWAY], by) });
  assert.equal(w.repo.list.length, 3);
});

test("전날 막차까지 거슬러 올라가 계산한다", () => {
  const depart = latestDeparture(parseTrip(trip([SUBWAY], clock("05:20")), T0) as Trip)!;
  assert.ok(depart > clock("00:00") - 90 * MIN && depart < clock("00:30"), new Date(depart).toISOString());
});

test("잘못된 여정은 받지 않는다", () => {
  const ok = trip([SUBWAY, BUS]);
  assert.ok(parseTrip(ok, T0));
  const bad = [null, {}, { ...ok, legs: [] }, { ...ok, legs: Array(7).fill(SUBWAY) }, { ...ok, to: "x".repeat(61) }, { ...ok, walk_end: "1" }, { ...ok, arrive_by: T0 - 1 }, { ...ok, arrive_by: T0 + 15 * 86_400_000 },
    trip([{ ...SUBWAY, from: "서울" }]), trip([{ ...SUBWAY, to: "대구" }]), trip([{ ...SUBWAY, to: "범어" }]), trip([{ ...BUS, kind: "x" }]), trip([{ ...BUS, buses: [] }]), trip([{ ...BUS, minutes: NaN }]),
    trip([{ ...BUS, buses: [{ route_no: "401", stop_id: "7&a=1", dir: null, skip: [] }] }]), trip([{ ...BUS, buses: ["1", "2", "3"].map((stop_id) => ({ route_no: "401", stop_id, dir: null, skip: [] })) }])];
  for (const b of bad) assert.throws(() => parseTrip(b, T0), { name: "Error" }, JSON.stringify(b));
});
