import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { KakaoClient, parseRoutes } from "../supabase/functions/_shared/kakao.ts";
import { pick } from "../supabase/functions/_shared/pick.ts";
import { MemoryRepo, T0 } from "./fakes.ts";
// @ts-ignore 화면 코드는 JavaScript다.
import { firstStops, guide, mapLines, matchBus, matchSubway, plan, prepare } from "../web/directions.js";
// @ts-ignore
import { findRoute } from "../web/routes.js";
import { parseMap } from "../supabase/functions/_shared/pick.ts";

const data = JSON.parse(readFileSync(new URL("../web/routes.json", import.meta.url), "utf8"));
const MIN = 60_000;
type Stop = { id: string; name: string; x: number; y: number };
const side = (dir: number) => findRoute(data, "401").directions[dir] as { dir: string; stops: Stop[] };
const step = (type: string, names: string[], vehicles: string[], a: Stop, b: Stop, time = 600) => ({
  properties: { type, guidance: "", distance: 500, time, stops: names.map((name) => ({ name })), vehicles: vehicles.map((name) => ({ name, type: "간선" })) },
  path: { points: [[a.x, a.y], [b.x, b.y]] },
});
const payload = (steps: unknown[]) => ({
  status: "OK", properties: { total: 1, landingURL: "https://map.kakao.com/link/by/traffic/a" },
  routes: [{ properties: { type: "BUS", totalDistance: 1, totalTime: 1800, transfers: 1, fare: { value: 1500 } }, steps }],
});
const reply = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;

test("카카오 응답을 줄여서 준다", () => {
  const [a, b] = side(0).stops, { routes, url } = parseRoutes(payload([step("BUS", ["가", "나"], ["401"], a, b)]));
  assert.equal(url, "https://map.kakao.com/link/by/traffic/a");
  assert.deepEqual(routes[0], { minutes: 30, transfers: 1, fare: 1500, steps: [{ type: "BUS", minutes: 10, meters: 500, stops: ["가", "나"], vehicles: ["401"], start: { x: a.x, y: a.y }, end: { x: b.x, y: b.y }, path: [[a.x, a.y], [b.x, b.y]].map((p) => p.map((v) => Math.round(v * 1e5) / 1e5)) }] });
  assert.equal(parseRoutes({ ...payload([]), properties: { landingURL: "javascript:alert(1)" } }).url, "");
  for (const status of ["EQUAL_POINTS", "NO_RESULTS", "STARTNODES_NULL", "ENDNODES_NULL", "INVALID_REQUEST", undefined]) assert.throws(() => parseRoutes({ status }), { name: "Error" });
});

test("같은 노선의 갈래는 한 번만 보여준다", () => {
  const [a, b] = side(0).stops, { routes } = parseRoutes(payload([step("BUS", [], ["101", "101(휴일)", "101", "401(평일 오전)"], a, b)]));
  assert.deepEqual(routes[0].steps[0].vehicles, ["101", "401"]);
});

test("장소는 대구 안에서 찾고, 없으면 주소로 찾는다", async () => {
  const calls: URL[] = [], doc = (name: string, x: string, y: string) => ({ place_name: name, road_address_name: "길", category_group_name: "관광명소", x, y });
  const client = (keyword: unknown[]) => new KakaoClient("KEY", (async (input: string, init: RequestInit) => {
    calls.push(new URL(input));
    assert.equal((init.headers as Record<string, string>).authorization, "KakaoAK KEY");
    return Response.json({ documents: input.includes("keyword") ? keyword : [{ address_name: "대구 중구 1", x: "128.59", y: "35.86" }] });
  }) as unknown as typeof fetch);
  assert.deepEqual((await client([doc("동성로", "128.59", "35.87"), doc("서울", "127", "37.5")]).places("동성로")).map((p) => p.name), ["동성로"]);
  assert.equal(calls.length, 1);
  assert.deepEqual((await client([]).places("중구 1"))[0], { name: "대구 중구 1", address: "대구 중구 1", category: "", x: 128.59, y: 35.86 });
});

test("카카오 오류를 구분하고 키를 드러내지 않는다", async () => {
  const p = { x: 128.6, y: 35.8 };
  for (const [status, body, want] of [[400, { code: -10 }, /횟수/], [429, {}, /횟수/], [401, {}, /키/], [403, {}, /키/], [500, {}, /500/]] as const) {
    await assert.rejects(new KakaoClient("SECRET", reply(body, status)).routes(p, p), (e: Error) => want.test(e.message) && !e.message.includes("SECRET"));
  }
  await assert.rejects(new KakaoClient("").routes(p, p), /설정되지 않았/);
});

test("길찾기 요청을 확인한다", async () => {
  const asked: string[] = [], point = { x: 128.6, y: 35.8 };
  const bus = { stopArrivals: async (id: string) => { asked.push(id); if (id === "2") throw new Error("x"); return []; } };
  // deno-lint-ignore no-explicit-any
  const ask = (action: string, body = {}): Promise<any> => pick({ repo: new MemoryRepo(), bus, map: { routes: async () => "R", places: async () => [] }, user: "u", now: T0 } as any, { action, ...body });
  assert.equal(await ask("directions", { from: point, to: point }), "R");
  for (const body of [{}, { from: point }, { from: point, to: { x: "128", y: null } }, { from: { x: 0, y: 0 }, to: point }]) await assert.rejects(ask("directions", body), /위치/);
  assert.deepEqual(await ask("stop_arrivals", { stop_ids: ["1", "2"] }), { stops: { 1: [], 2: null } });
  for (const stop_ids of [undefined, [], ["1", "2", "3", "4"], ["1&x=2"], [1]]) await assert.rejects(ask("stop_arrivals", { stop_ids }), /정류소/);
  assert.deepEqual(asked, ["1", "2"]);
});

test("버스 구간을 운행 방향에 맞는 정류소에 맞춘다", () => {
  for (const dir of [0, 1]) {
    const { stops, dir: want } = side(dir), a = stops[20], b = stops[30];
    const [found] = matchBus(data, parseRoutes(payload([step("BUS", ["이름이", "다름"], ["401"], a, b)])).routes[0].steps[0]);
    assert.deepEqual([found.stop.id, found.direction.dir], [a.id, want]);
    assert.ok(found.variants.length);
  }
  const { stops } = side(0), far = { ...stops[0], x: 128.3, y: 36.2 };
  assert.deepEqual(matchBus(data, parseRoutes(payload([step("BUS", [], ["401"], far, stops[5])])).routes[0].steps[0]), []);
  assert.deepEqual(matchBus(data, parseRoutes(payload([step("BUS", [], ["없는버스"], stops[0], stops[5])])).routes[0].steps[0]), []);
});

test("모든 노선에서 탈 정류소를 거의 찾는다", () => {
  let total = 0, good = 0;
  for (const [id, no] of data.routes) {
    for (const { stops, dir } of findRoute(data, no, id).directions) {
      if (stops.length < 12) continue;
      const a = stops[3], b = stops[10], [found] = matchBus(data, { vehicles: [no], start: a, end: b });
      total++;
      if (found?.stop.id === a.id && found.direction.dir === dir) good++;
    }
  }
  assert.ok(total > 400 && good / total > 0.97, `${good}/${total}`);
});

test("지하철 구간", () => {
  assert.deepEqual(matchSubway({ stops: ["반월당역", "중앙로역", "대구역"] }), { station: "반월당", to: "대구", line: "1", toward: "하양" });
  assert.equal(matchSubway({ stops: ["서울역", "시청"] }), null);
  assert.equal(matchSubway({ stops: [] }), null);
});

test("걸어갈 시간을 빼고 탈 수 있는 버스를 고르고, 갈아탈 열차까지 이어서 계산한다", () => {
  const { stops, dir } = side(0), a = stops[20], b = stops[30], walk = step("WALKING", [], [], a, a, 300);
  const [raw] = parseRoutes(payload([walk, step("BUS", ["가", "나"], ["401"], a, b), walk, step("SUBWAY", ["반월당역", "대구역"], ["1호선"], b, b)])).routes;
  const route = prepare(data, raw, a, b), id = firstStops([route])[0];
  assert.equal(id, a.id);
  const bus = (vehicle: string, minutes: number | null, extra = {}) => ({ routeNo: "401", direction: dir, minutes, vehicle, location: "", state: "", variant: route.steps[1].buses[0].route.variant, ...extra });
  const { legs, end } = plan(route.steps, { [id]: [bus("v1", 3), bus("v2", 12), bus("v3", null), bus("v4", 6, { routeNo: "618" })] }, T0);
  assert.deepEqual(legs[1].options.map((o: { bus: { vehicle: string }; late: boolean }) => [o.bus.vehicle, o.late]), [["v1", true], ["v2", false]]);
  const ready = T0 + (12 + 10 + 5) * MIN, train = legs[3].next;
  assert.equal(legs[3].ready, ready);
  assert.ok(train.at > ready && train.at < ready + 15 * MIN);
  assert.equal(end, train.at + 10 * MIN);
  // 도착 정보가 없으면 뒤의 시각을 지어내지 않는다.
  for (const arrivals of [null, {}, { [id]: null }, { [id]: [] }]) {
    const p = plan(route.steps, arrivals, T0);
    assert.deepEqual([p.end, p.legs[3].options, p.legs[1].next], [null, [], null]);
    assert.equal(p.legs[1].unknown, JSON.stringify(arrivals) !== JSON.stringify({ [id]: [] }));
  }
});

test("걷는 구간이 빠져 있으면 거리로 채운다", () => {
  const { stops } = side(0), a = stops[20], b = stops[30], [raw] = parseRoutes(payload([step("BUS", [], ["401"], a, b)])).routes;
  const { steps } = prepare(data, raw, { x: a.x + 0.005, y: a.y }, b);
  assert.deepEqual(steps.map((s: { type: string }) => s.type), ["WALKING", "BUS"]);
  assert.ok(steps[0].guess && steps[0].minutes > 5 && steps[0].minutes < 12);
});

test("길 모양을 줄여도 굽은 길은 그대로다", () => {
  const [a, b] = side(0).stops, big = step("BUS", [], ["401"], a, b);
  // 곧은 길 500점, 직각으로 꺾어 곧은 길 500점, 끝에서 작은 굽이
  big.path.points = [...Array.from({ length: 500 }, (_, i) => [128 + i / 10_000, 35]), ...Array.from({ length: 500 }, (_, i) => [128.05, 35 + i / 10_000]), [128.0502, 35.05]];
  const { path } = parseRoutes(payload([big])).routes[0].steps[0];
  for (const corner of [[128, 35], [128.05, 35], [128.05, 35.0499], [128.0502, 35.05]]) assert.ok(path.some((p) => p[0] === corner[0] && p[1] === corner[1]), `${corner}`);
  assert.ok(path.length < 10);
  big.path.points = [];
  assert.deepEqual(parseRoutes(payload([big])).routes[0].steps[0].path, []);
});

test("걷는 길을 이어 붙이고, 못 찾으면 비운다", async () => {
  const p = { x: 128.6, y: 35.87 }, found = { status: "OK", route: { legs: [{ steps: [{ path: { points: [[128.6, 35.87], [128.601, 35.87]] } }, { path: { points: [[128.601, 35.87], [128.601, 35.871]] } }] }] } };
  assert.deepEqual((await new KakaoClient("K", reply(found)).walk(p, p)).path.filter(([x, y], i, all) => !i || x !== all[i - 1][0] || y !== all[i - 1][1]), [[128.6, 35.87], [128.601, 35.87], [128.601, 35.871]]);
  assert.deepEqual(await new KakaoClient("K", reply({ status: "TOO_FAR_AWAY" })).walk(p, p), { path: [] });
  await assert.rejects(new KakaoClient("K", reply({}, 429)).walk(p, p), /횟수/);
});

// 걷기(동쪽 400m) → 1호선(동쪽 2km) → 걷기(북쪽 300m)
const M = 1 / (111_320 * Math.cos(35.87 * Math.PI / 180)), N = 1 / 110_950, spot = (east: number, north = 0) => ({ x: 128.6 + east * M, y: 35.87 + north * N });
const ride = { type: "SUBWAY", minutes: 5, meters: 2000, stops: ["동대구역", "중앙로역"], vehicles: ["1호선"], start: spot(400), end: spot(2400), path: [400, 1000, 2400].map((e) => [spot(e).x, spot(e).y]) };
const lines = () => { const from = { name: "집", ...spot(0) }, to = { name: "가게", ...spot(2400, 300) }; return mapLines(prepare(data, { steps: [ride] }, from, to), from, to); };

test("걷는 길까지 이어서 그린다", () => {
  const all = lines();
  assert.deepEqual(all.map((l: { kind: string; from: string; to: string }) => [l.kind, l.from, l.to]), [["walk", "집", "동대구역"], ["subway", "동대구역", "중앙로역"], ["walk", "중앙로역", "가게"]]);
  assert.deepEqual(all[0].path, [[spot(0).x, spot(0).y], [spot(400).x, spot(400).y]]);
  assert.equal(all[1].line, 1);
  assert.deepEqual(all.map((l: { rough: boolean }) => l.rough), [true, false, true]); // 모르는 길은 실제 길처럼 그리지 않는다.
});

test("내 위치에 맞춰 다음에 갈 곳을 알려준다", () => {
  const say = (east: number, north = 0) => guide(lines(), spot(east, north));
  assert.equal(say(0).text, "동대구역까지 걸어가세요");
  assert.match(say(0).detail, /약 520m · 걸어서 8분/);
  assert.equal(say(0).walkTo.name, "동대구역");
  assert.equal(say(390).text, "여기서 1호선 타세요");
  assert.equal(say(1400).text, "중앙로역에서 내리세요");
  assert.match(say(1400).detail, /1.0km/);
  assert.equal(say(2390).text, "가게까지 걸어가세요");
  assert.equal(say(2400, 290).text, "가게에 도착했어요");
  assert.match(say(-3000).text, /떨어져/);
  assert.equal(say(-3000).walkTo.name, "동대구역");
});

test("지하철이 있는 길도 서버가 지도를 받아 준다", () => {
  const step = { type: "SUBWAY", minutes: 5, stops: ["반월당역", "대구역"], vehicles: ["1호선"], path: [[128.59, 35.86], [128.6, 35.87]], buses: [] };
  const all = mapLines({ steps: [{ ...step, subway: matchSubway(step) }] }, { name: "집", x: 128.59, y: 35.86 }, { name: "가게", x: 128.6, y: 35.87 });
  assert.equal(all[0].line, 1);
  assert.deepEqual(parseMap(all), all);
});
