import assert from "node:assert/strict";
import { test } from "node:test";
import { BusClient, parseArrivals } from "../supabase/functions/_shared/bus.ts";
import { MemoryRepo } from "./fakes.ts";

const ok = (items: unknown) => ({ header: { resultCode: "0000" }, body: { items } });
const ARRIVALS = ok([{ routeNo: "401", arrList: [ // 2026-12-23의 실제 응답 형식
  { routeNo: "401", arrState: "12분", moveDir: "1", vhcNo2: "B", bsNm: "만평네거리", arrTime: 690 },
  { routeNo: "401", arrState: "전전", moveDir: "1", vhcNo2: "A", bsNm: "교동", arrTime: 510 },
  { routeNo: "401", arrState: "기점출발예정", moveDir: "0", bsNm: "12:01 기점출발예정", arrTime: 360 }] }]);

function client(handler: (url: URL) => unknown, key = "KEY") {
  const respond = async (input: unknown) => {
    const body = handler(new URL(String(input)));
    return body instanceof Response ? body : Response.json(body);
  };
  return new BusClient(key, new MemoryRepo(), respond as typeof fetch);
}

test("운행이 끝난 노선은 오는 버스로 보지 않는다", () => {
  const end = { routeNo: "401", arrState: "운행종료", moveDir: "1", bsNm: "운행종료", bsGap: -1, arrTime: 100001 }, run = { routeNo: "349", arrState: "8분", moveDir: "1", vhcNo2: "C", bsNm: "대구고교", arrTime: 443 };
  const found = parseArrivals({ header: { resultCode: "0000" }, body: { items: [{ routeNo: "401", arrList: [end] }, { routeNo: "349", arrList: [run] }] } });
  assert.deepEqual(found.map((a) => a.routeNo), ["349"]);
});

test("남은 시간은 arrTime으로 계산하고 빠른 순서로 준다", () => {
  assert.deepEqual(parseArrivals(ARRIVALS).map((a) => [a.minutes, a.vehicle]), [[8.5, "A"], [11.5, "B"], [null, ""]]);
  assert.deepEqual(parseArrivals(ok([])), []);
});

test("모르는 형식은 오류", () => {
  for (const bad of [{}, [], null, { header: { resultCode: "99" } }, ok([{ foo: 1 }])]) assert.throws(() => parseArrivals(bad), { name: "Error" });
});

test("정류소 찾기: 앞부분이 맞는 이름 먼저, 갈래 합치기, 방향 표시", async () => {
  const bus = client((url) => {
    if (url.pathname.endsWith("getBasic02")) return ok({ route: [{ routeId: "A", routeNo: "1" }, { routeId: "B", routeNo: "1 " }] });
    const rows = [{ bsId: "1", bsNm: "동대구역", moveDir: "0" }, { bsId: "2", bsNm: "대구역앞", moveDir: "0" }, { bsId: "9", bsNm: "회차", moveDir: "1" }];
    return ok(url.searchParams.get("routeId") === "B" ? [...rows.slice(0, 2), { bsId: "3", bsNm: "교동", moveDir: "0" }] : rows);
  });
  assert.deepEqual((await bus.findStops("1", "대구역")).map((s) => [s.stop_id, s.next_stop]), [["2", "교동"], ["1", "대구역앞"]]);
  await assert.rejects(bus.findStops("999", "대구역"), /목록에 없습니다/);
});

test("인코딩된 키와 아닌 키가 같게 전달된다", async () => {
  const seen: (string | null)[] = [];
  for (const key of ["a%2Fb%3D%3D", "a/b=="]) await client((url) => (seen.push(url.searchParams.get("serviceKey")), ARRIVALS), key).arrivals("1", "401");
  assert.deepEqual(seen, ["a/b==", "a/b=="]);
});

test("한국어로 달라고 요청한다", async () => {
  let language;
  const fetcher = (async (_: unknown, init: RequestInit) => { language = new Headers(init.headers).get("accept-language"); return Response.json(ARRIVALS); }) as typeof fetch;
  await new BusClient("K", new MemoryRepo(), fetcher).arrivals("1", "401");
  assert.match(language!, /^ko/);
});

test("오류에 인증키가 드러나지 않는다", async () => {
  const failures = [() => new Response("SERVICE_KEY_IS_NOT_REGISTERED_ERROR", { status: 403 }), () => new Response("x", { status: 500 }),
    () => new Response("<xml/>"), (url: URL) => { throw new Error(String(url)); }];
  for (const failure of failures) {
    await assert.rejects(client(failure, "SECRET").arrivals("1", "401"), (e: Error) => e.constructor.name === "UserError" && !e.message.includes("SECRET"));
  }
  await assert.rejects(client(() => ARRIVALS, "").arrivals("1", "401"), /설정되지/);
});
