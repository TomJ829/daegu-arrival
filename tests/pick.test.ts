import assert from "node:assert/strict";
import { test } from "node:test";
import { BusClient } from "../supabase/functions/_shared/bus.ts";
import { pick } from "../supabase/functions/_shared/pick.ts";
import { directions } from "../supabase/functions/_shared/subway.ts";
import { MemoryRepo, T0 } from "./fakes.ts";

const ok = (items: unknown) => Response.json({ header: { resultCode: "0000" }, body: { items } });
const row = (bsId: string, bsNm: string, moveDir: string, seq: string) => ({ bsId, bsNm, moveDir, seq, xPos: 128.6, yPos: 35.8 });
const arrival = (vhcNo2: string, moveDir: string, arrTime: number) => ({ routeNo: "401", arrState: "", moveDir, vhcNo2, bsNm: "교동", arrTime });

function setup() {
  const repo = new MemoryRepo(), calls: string[] = [];
  const bus = new BusClient("K", repo, (async (input: string) => {
    const url = new URL(input), operation = url.pathname.split("/").at(-1)!;
    calls.push(operation);
    if (operation === "getBasic02") return ok({ route: [{ routeId: "R2", routeNo: "401", routeNote: "맞춤" }, { routeId: "R1", routeNo: "401 " }] });
    if (operation === "getBs02") return ok([row("B", "중간건너", "1", "2"), row("Z", "종점", "1", "1"), row("A", "기점", "0", "1"), row("Z", "종점", "0", "3"), row("C", "중간", "0", "2"), row("A", "기점", "1", "3")]);
    if (operation === "getPos02") return ok([{ routeId: "R1", moveDir: "0", seq: 2, bsId: "C", vhcNo2: "1246" }]);
    return ok([{ routeNo: "401", arrList: [arrival("v1", "0", 300), arrival("v2", "1", 500)] }]);
  }) as unknown as typeof fetch);
  // deno-lint-ignore no-explicit-any
  return { repo, calls, ask: (action: string, body = {}, user = "u"): Promise<any> => pick({ repo, bus, user, now: T0 }, { action, ...body }) };
}
const at = (stop_id: string, direction?: string) => ({ route_no: "401", variant: "R1", stop_id, direction });

test("노선의 정류소를 방향별 순서로 주고, 두 번째부터는 다시 조회하지 않는다", async () => {
  const { ask, calls } = setup(), route = await ask("bus_route", { route_no: "401" });
  assert.equal(route.variant, "R1"); // 기본 노선이 먼저
  assert.deepEqual(route.directions.map((d: { name: string; stops: { name: string }[] }) => [d.name, d.stops.map((s) => s.name)]),
    [["종점", ["기점", "중간", "종점"]], ["기점", ["종점", "중간건너", "기점"]]]);
  const before = calls.length;
  await ask("bus_route", { route_no: "401" });
  assert.equal(calls.length, before);
  await assert.rejects(ask("bus_route", { route_no: "512" }), /목록에 없습니다/);
});

test("양방향이 같은 정류소를 쓰면 고른 방향의 버스만 보여준다", async () => {
  const { ask } = setup();
  const vehicles = async (stop: string, dir?: string) => (await ask("bus_arrivals", at(stop, dir))).buses.map((b: { vehicle: string }) => b.vehicle);
  assert.deepEqual([await vehicles("A", "0"), await vehicles("A", "1"), await vehicles("C")], [["v1"], ["v2"], ["v1", "v2"]]);
});

test("운행 중인 버스의 위치", async () => {
  assert.deepEqual(await setup().ask("bus_positions", { variant: "R1" }), { buses: [{ stop_id: "C", dir: "0", vehicle: "1246" }] });
});

test("고른 버스로 알림을 예약하고 정류소를 기억한다", async () => {
  const { ask, repo } = setup();
  assert.deepEqual(await ask("bus_alert", { ...at("C"), vehicle: "v2" }), { alerts: [7, 5, 3, 1], message: repo.messages[0][2] });
  assert.equal(repo.list[0].label, "중간 401번");
  assert.equal(repo.list[0].data.vehicle, "v2");
  assert.match(repo.messages[0][2], /약 8분 뒤 도착합니다 \(\d\d:\d\d쯤, 실시간\)/);
  assert.deepEqual((await ask("favorites")).favorites, [{ route_no: "401", stop_id: "C", stop_name: "중간" }]);
  assert.deepEqual((await ask("favorites", {}, "other")).favorites, []);
  await assert.rejects(ask("bus_alert", { ...at("C"), vehicle: "없음" }), /지나갔거나/);
  await assert.rejects(ask("bus_alert", at("없는곳")), /없는 정류소/);
});

test("지하철은 노선과 방향을 골라 열차 하나를 예약한다", async () => {
  const { ask, repo } = setup(), where = { station: "반월당", line: "2" };
  const both = directions("반월당", "2", T0), train = both[1].trains[2];
  assert.deepEqual(both.map((d) => d.toward), ["영남대", "문양"]);
  await ask("subway_alert", { ...where, train_no: train.trainNo, at: train.at });
  assert.deepEqual([repo.list[0].label, repo.list[0].target, repo.list[0].data.at], ["반월당역 2호선 문양행 열차", "반월당:2:문양", train.at]);
  assert.match(repo.messages[0][2], /시간표 기준/);
  await assert.rejects(ask("subway_alert", { ...where, train_no: "9999", at: train.at }), /이미 떠났습니다/);
  await assert.rejects(ask("subway_alert", { station: "대구", line: "2" }), /2호선이 없습니다/);
});

test("잘못된 요청은 거절한다", async () => {
  const { ask } = setup();
  for (const [action, body] of [["constructor", {}], ["bus_route", {}], ["bus_route", { route_no: 401 }], ["subway_alert", { station: "x".repeat(51), line: "1" }]] as const) {
    await assert.rejects(ask(action, body), (e: Error) => e.constructor.name === "UserError", action);
  }
});
