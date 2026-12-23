import assert from "node:assert/strict";
import { test } from "node:test";
import { answer } from "../supabase/functions/_shared/gemini.ts";
import { Toolbox, TOOL_SPECS } from "../supabase/functions/_shared/tools.ts";
import type { Content } from "../supabase/functions/_shared/types.ts";
import { MemoryRepo, T0 } from "./fakes.ts";

const fakeBus = {
  findStops: async () => [{ stop_id: "S", stop_name: "대구역앞", next_stop: "교동" }],
  arrivals: async (_: string, routeNo: string) => [{ routeNo, direction: "1", state: "8분", minutes: 7.6, vehicle: "A", location: "교동" }],
};
const says = (...parts: unknown[]) => Response.json({ candidates: [{ content: { role: "model", parts } }] });
const call = (id: string, name: string, args = {}) => ({ functionCall: { id, name, args }, thoughtSignature: "sig" });

function chat(...replies: Response[]) {
  const repo = new MemoryRepo(), requests: { contents: Content[] }[] = [];
  const fetcher = (async (_: unknown, init: RequestInit) => { requests.push(JSON.parse(String(init.body))); return replies.shift()!; }) as typeof fetch;
  const box = new Toolbox(repo, fakeBus, "u", () => T0);
  return { repo, requests, ask: (past: Content[][] = []) => answer("대구역 하양행 언제 와?", past, box, { key: "K", model: "m", fetcher, retryDelay: 0 }) };
}

test("도구를 부르고 답하고 알림을 예약한다", async () => {
  const c = chat(says(call("c1", "get_subway_arrivals", { station: "대구역", toward: "하양행" }), call("c2", "start_subway_alert", { station: "대구역", toward: "하양", arrive_at: "12:19" })),
    says({ text: "생각", thought: true }, { text: "3분 뒤 도착" }));
  const { text, turn } = await c.ask();
  assert.equal(text, "3분 뒤 도착");
  assert.equal(turn.length, 4);
  const [, model, results] = c.requests[1].contents;
  assert.equal(model.parts[0].thoughtSignature, "sig"); // 받은 그대로 돌려보낸다.
  assert.deepEqual(results.parts.map((p) => p.functionResponse.id), ["c1", "c2"]);
  const { basis, trains } = results.parts[0].functionResponse.response.result;
  assert.equal(basis, "시간표 기준");
  assert.deepEqual(trains[0], { minutes: 3, arrive_at: "12:03", terminal: "하양" });
  assert.deepEqual(c.repo.list[0].pending, [7, 5, 3, 1, 0]);
});

test("혼잡하면 다시 시도하고, 다른 실패는 이유를 알린다", async () => {
  const error = (status: number) => Response.json({ error: { message: "x" } }, { status });
  assert.equal((await chat(error(503), says({ text: "ok" })).ask()).text, "ok");
  await assert.rejects(chat(error(503), error(503), error(503)).ask(), /혼잡/);
  await assert.rejects(chat(error(429)).ask(), /한도/);
  await assert.rejects(chat(error(400)).ask(), /오류/);
  await assert.rejects(chat(Response.json({ candidates: [] })).ask(), /답하지 못/);
  await assert.rejects(chat(...Array.from({ length: 9 }, () => says(call("c", "list_alerts")))).ask(), /구체적/);
});

const box = (repo = new MemoryRepo(), user = "u") => new Toolbox(repo, fakeBus, user, () => T0);
// deno-lint-ignore no-explicit-any
const use = async (b: Toolbox, name: string, args = {}): Promise<any> => { const r = await b.call(name, args); return "error" in r ? r.error : r.result; };

test("방향이 없으면 양방향", async () => {
  assert.deepEqual(Object.keys((await use(box(), "get_subway_arrivals", { station: "대구역" })).directions), ["하양 방면", "설화명곡 방면"]);
});

test("버스는 정류소를 묻고, 저장하면 다음부터 쓴다", async () => {
  const repo = new MemoryRepo(), mine = box(repo), other = box(repo, "other");
  assert.match(await use(mine, "get_bus_arrivals", { route_no: "401" }), /정류소/);
  await use(mine, "save_favorite_stop", { route_no: "401", stop_id: "S", stop_name: "대구역앞" });
  assert.equal((await use(mine, "get_bus_arrivals", { route_no: "401" })).buses[0].minutes, 7);
  assert.match(await use(other, "get_bus_arrivals", { route_no: "401" }), /정류소/);
  assert.deepEqual((await use(mine, "start_bus_alert", { route_no: "401" })).alerts_minutes_before, [7, 5, 3, 1]);
  assert.equal(repo.list[0].label, "대구역앞 401번");
  assert.deepEqual(await use(other, "cancel_alert", { alert_id: repo.list[0].id }), { cancelled: 0 }); // 남의 알림
  assert.deepEqual(await use(mine, "cancel_alert"), { cancelled: 1 });
});

test("잘못된 호출은 오류로 돌려준다", async () => {
  for (const [name, args] of [["get_subway_arrivals", { station: "서울역" }], ["get_subway_arrivals", {}], ["get_bus_arrivals", { route_no: 401 }],
    ["cancel_alert", { alert_id: "1" }], ["open_picker", { kind: "x" }], ["constructor", {}]] as const) assert.equal(typeof await use(box(), name, args), "string", name);
  for (const { name } of TOOL_SPECS) assert.doesNotMatch(String(await use(box(), name)), /없는 도구/);
});

test("AI가 고르기 화면을 띄운다", async () => {
  const b = box();
  await use(b, "open_picker", { kind: "bus", route_no: "401" });
  assert.deepEqual(b.picker, { kind: "bus", route_no: "401", to: undefined });
  await use(b, "open_picker", { kind: "bus", to: "대구역" });
  assert.deepEqual(b.picker, { kind: "bus", route_no: undefined, to: "대구역" });
  await use(b, "open_picker", { kind: "subway", station: "반월당역" });
  assert.deepEqual(b.picker, { kind: "subway", station: "반월당", to: undefined });
  await use(b, "open_picker", { kind: "route", to: "동성로" });
  assert.deepEqual(b.picker, { kind: "route", from: undefined, to: "동성로", arrive_by: undefined });
  await use(b, "open_picker", { kind: "route", from: "대구역", to: "수성못", arrive_by: "2026-12-24T09:00" });
  assert.deepEqual(b.picker, { kind: "route", from: "대구역", to: "수성못", arrive_by: Date.parse("2026-12-24T09:00:00+09:00") });
  for (const arrive_by of ["2026-12-20T09:00", "내일"]) assert.equal(typeof await use(b, "open_picker", { kind: "route", to: "수성못", arrive_by }), "string");
});
