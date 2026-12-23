import assert from "node:assert/strict";
import { test } from "node:test";
import { answer } from "../supabase/functions/_shared/gemini.ts";
import { hedged } from "../supabase/functions/_shared/hedge.ts";
import { BusClient } from "../supabase/functions/_shared/bus.ts";
import { pick } from "../supabase/functions/_shared/pick.ts";
import { Toolbox } from "../supabase/functions/_shared/tools.ts";
import { nextArrivals } from "../supabase/functions/_shared/subway.ts";
import { describe, quick } from "../web/quick.js";
import { MemoryRepo, T0 } from "./fakes.ts";

const wait = (ms: number, value: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => resolve(value), ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); });
});

test("늦으면 한 번 더 묻고 먼저 온 답을 쓴다", async () => {
  let calls = 0;
  assert.equal(await hedged((s) => wait(++calls === 1 ? 3000 : 10, `${calls}`, s), 30, 5000), "2");
  calls = 0;
  assert.equal(await hedged((s) => wait(5, `${++calls}`, s), 100, 5000), "1");
  assert.equal(calls, 1);
  calls = 0;
  assert.equal(await hedged(() => ++calls === 1 ? Promise.reject(new Error("끊김")) : Promise.resolve("다시"), 20, 5000), "다시");
  await assert.rejects(hedged(() => Promise.reject(new Error("끊김")), 5, 5000), /끊김/);
  await assert.rejects(hedged((s) => wait(3000, "", s), 10, 60));
});

const stops = [{ stop_id: "1", stop_name: "경북대북문앞" }, { stop_id: "2", stop_name: "경북대북문건너" }];
const bus = { findStops: async (_: string, name: string) => stops.filter((s) => s.stop_name.includes(name)), arrivals: async () => [{ routeNo: "401", direction: "1", state: "", minutes: 6.5, vehicle: "v", location: "여기", variant: "r" }], stopArrivals: async () => [] };

async function talk(repo: MemoryRepo, ...calls: [string, Record<string, unknown>][]) {
  let asked = 0;
  const box = new Toolbox(repo, bus as never, "u", () => T0);
  const fetcher = (async () => {
    asked++;
    const parts = asked === 1 ? calls.map(([name, args], i) => ({ functionCall: { id: `${i}`, name, args } })) : [{ text: "AI가 쓴 답" }];
    return Response.json({ candidates: [{ content: { role: "model", parts } }] });
  }) as typeof fetch;
  return { ...await answer("질문", [], box, { key: "K", model: "m", fetcher }), asked, box };
}

test("지난 노선 목록으로 먼저 답하고 새 목록은 뒤에서 받는다", async () => {
  const saved = new Map<string, unknown>(), old = { routes: [{ id: "1", no: "401", note: "" }] };
  const repo = { getCache: async (_: string, age: number) => age > 86_400_000 * 8 ? old : null, setCache: async (k: string, v: unknown) => void saved.set(k, v) };
  let finish = (_: Response) => {};
  const client = new BusClient("K", repo as never, (() => new Promise<Response>((resolve) => { finish = resolve; })) as typeof fetch);
  assert.equal((await client.variants("401"))[0].id, "1");
  finish(Response.json({ header: { success: true, resultCode: "0000" }, body: { items: { route: [{ routeId: "2", routeNo: "401" }] } } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((saved.get("bus_basic") as typeof old).routes[0].id, "2");
});

test("두 번째 요청이 한도에 걸려도 첫 번째 답을 쓴다", async () => {
  let calls = 0;
  const fetcher = (() => ++calls === 1 ? new Promise((resolve) => setTimeout(() => resolve(Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "답" }] } }] })), 1600)) : Promise.resolve(Response.json({}, { status: 429 }))) as unknown as typeof fetch;
  const { text } = await answer("질문", [], new Toolbox(new MemoryRepo(), bus as never, "u"), { key: "K", model: "m", fetcher });
  assert.deepEqual([text, calls], ["답", 2]);
});

test("결과가 분명하면 AI를 한 번만 부른다", async () => {
  const repo = new MemoryRepo();
  let r = await talk(repo, ["start_subway_alert", { station: "대구역", toward: "하양" }]);
  assert.equal(r.asked, 1);
  assert.match(r.text, /대구역 .+행이 약 \d+분 뒤, 12:\d\d쯤 와요\. \(시간표 기준\)/);
  assert.equal(r.turn.at(-1)!.role, "model");
  assert.equal(repo.list.length, 1);
  r = await talk(repo, ["start_bus_alert", { route_no: "401", stop_name: "경북대북문앞" }]);
  assert.match(r.text, /경북대북문앞 401번 버스가 약 6분 뒤, 12:06쯤 와요\. \(실시간, 지금 여기\)\n도착 5, 3, 1분 전/);
  r = await talk(repo, ["start_bus_alert", { route_no: "401", stop_name: "경북대북문" }]); // 양방향이면 고르게 한다.
  assert.deepEqual([r.text, r.box.picker], ["화면에서 골라 주세요.", { kind: "bus", route_no: "401", to: undefined }]);
  r = await talk(repo, ["cancel_alert", {}]);
  assert.deepEqual([r.text, r.asked, repo.list.length], ["알림 2개를 취소했어요.", 1, 0]);
});

test("조회 결과나 오류가 섞이면 AI가 답을 쓴다", async () => {
  for (const calls of [[["get_subway_arrivals", { station: "대구역" }]], [["cancel_alert", {}], ["get_subway_arrivals", { station: "대구역" }]], [["start_subway_alert", { station: "없는역", toward: "하양" }]]] as [string, Record<string, unknown>][][]) {
    const r = await talk(new MemoryRepo(), ...calls);
    assert.deepEqual([r.text, r.asked], ["AI가 쓴 답", 2]);
  }
});

test("바로 답한 질문을 기록에 남긴다", async () => {
  const repo = new MemoryRepo(), deps = { repo, user: "u", now: T0 } as never, question = "대구역으로 가는 버스가 뭐가있을까?";
  await pick(deps, { action: "note", question, reply: describe(quick(question, () => true)) });
  assert.deepEqual(repo.messages, [["u", "user", question], ["u", "bot", "대구역까지 가는 버스를 화면에 띄웠어요."]]);
  assert.equal(repo.turns.length, 1);
  await pick(deps, { action: "note", question: "탔어" });
  assert.equal(repo.messages.length, 3);
  await assert.rejects(pick(deps, { action: "note", question: " " }));
});

test("원하는 때에 오는 차를 예약하고, 없으면 바로 뒤 차를 고른다", async () => {
  const repo = new MemoryRepo(), subway = { station: "대구역", toward: "하양" };
  const at = async (args: Record<string, unknown>) => { const { text } = await talk(repo, ["start_subway_alert", { ...subway, ...args }]); return [new Date(repo.list.at(-1)!.data.at! + 9 * 3_600_000).toISOString().slice(11, 16), text] as const; };
  const [first] = await at({}), all = nextArrivals("대구", T0, "하양", 10).map((t) => (t.at - T0) / 60_000);
  assert.equal(first, "12:03");
  const best = all.find((m) => m >= 8)!, [picked, text] = await at({ in_minutes: 10 });
  assert.equal(picked, new Date(T0 + best * 60_000 + 9 * 3_600_000).toISOString().slice(11, 16));
  assert.notEqual(picked, first);
  assert.match(text, /^말씀하신 때에 맞는 열차가 없어서 그 뒤에 처음 오는 차로 잡았어요\.\n.+\n다른 열차는 .+12:03/);
  assert.equal((await at({ arrive_at: "12:19" }))[0], "12:19");
  assert.equal((await at({ arrive_at: "12:18" }))[0], "12:19"); // 조금 틀리게 말해도 바로 뒤 열차
  assert.equal(repo.list.length, 1);
  const two = { ...bus, arrivals: async () => [2, 13].map((minutes, i) => ({ routeNo: "401", direction: "1", state: "", minutes, vehicle: `v${i}`, location: "여기", variant: "r" })) };
  const box = new Toolbox(new MemoryRepo(), two as never, "u", () => T0);
  await box.call("start_bus_alert", { route_no: "401", stop_name: "경북대북문앞", in_minutes: 10 });
  assert.match(box.finish(1)!, /약 13분 뒤, 12:13쯤 와요.+\n다른 버스는 약 2분 뒤에 와요/);
  for (const bad of [{ in_minutes: -1 }, { arrive_at: "저녁" }]) assert.ok("error" in await box.call("start_subway_alert", { ...subway, ...bad }));
});
