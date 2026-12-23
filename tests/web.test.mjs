import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, layout, linesOf, VIEW } from "../web/map.js";
import { readFileSync } from "node:fs";
import { browserModule, MODULES } from "../scripts/build_web.mjs";
import { busesTo, findRoute, sameStops, suggestRoutes } from "../web/routes.js";
import { answer, quick, samePlace } from "../web/quick.js";
import { byDay, rideOf } from "../web/history.js";
import { LINES } from "../web/stations.js";

const ask = (text) => quick(text, (name) => linesOf(name).length > 0);

test("간단한 질문은 바로 고르기 화면을 연다", () => {
  for (const text of ["401번 버스 언제 와?", "401번", "401번 언제와", "401 버스 몇 분 뒤에 와?", " 401번 버스는 언제 도착해?"]) assert.deepEqual(ask(text), { kind: "bus", route_no: "401" }, text);
  assert.deepEqual(ask("급행 8-1번 버스 언제 와?"), { kind: "bus", route_no: "급행8-1" });
  assert.deepEqual(ask("버스 언제 와?"), { kind: "bus" });
  assert.deepEqual(ask("지하철 언제 와?"), { kind: "subway" });
  assert.deepEqual(ask("1호선 지하철"), { kind: "subway" });
  for (const text of ["대구역 지하철 언제 와?", "대구역에서 지하철 언제 와?", "대구역", "대구 1호선 대구역 언제 와"]) assert.deepEqual(ask(text), { kind: "subway", station: "대구" }, text);
});

test("가려는 역을 말하면 방향이나 환승역을 정한다", () => {
  for (const text of ["대구역으로 가는 지하철 언제 와?", "대구역 가는 지하철".replace("역 ", "역으로 "), "대구역까지", "대구역으로 가고 싶어"]) assert.deepEqual(ask(text), { kind: "subway", to: "대구" }, text);
  assert.deepEqual(connect("반월당", "대구"), { line: "1", toward: "하양" });
  assert.deepEqual(connect("영남대", "문양"), { line: "2", toward: "문양" });
  assert.deepEqual(connect("대구", "영남대"), { via: ["반월당"] });
  assert.deepEqual(connect("용지", "대구"), { via: ["명덕"] });
});

test("어디에서 어디로 가는지 말하면 바로 길을 찾는다", () => {
  for (const [text, from, to] of [["동대구역에서 동성로로 가고 싶어 길 찾아줘", "동대구역", "동성로"], ["대구역에서 동성로 가는 길 알려줘", "대구역", "동성로"], ["대구공항에서 수성못까지 어떻게 가?", "대구공항", "수성못"],
    ["여기에서 서문시장으로 가는 방법", "현재 위치", "서문시장"], ["계명대에서 이월드로 가려면", "계명대", "이월드"], ["경북대에서 팔공산 길 찾아줘", "경북대", "팔공산"], ["현재 위치에서 서울로 가는 길", "현재 위치", "서울"]]) assert.deepEqual(ask(text), { kind: "route", from, to }, text);
  for (const text of ["내일 9시까지 대구역에서 수성못에 가려고 해", "대구역에서 버스로 가는 길", "대구역에서 반월당역으로 가는 지하철 길 알려줘"]) assert.equal(ask(text), null, text);
});

test("버스와 지하철을 함께 묻거나 가는 길을 물으면 내 위치에서 길을 찾는다", () => {
  for (const [text, to] of [["대구가톨릭대학교로 가는 버스나 지하철을 보여줘", "대구가톨릭대학교"], ["동성로로 가는 지하철이나 버스 알려줘", "동성로"], ["대구역으로 가는 버스랑 지하철", "대구역"], ["수성못까지 가는 대중교통 알려줘", "수성못"], ["수성못 어떻게 가?", "수성못"], ["서문시장으로 가는 길 알려줘", "서문시장"], ["동성로 가고 싶어", "동성로"], ["이월드까지 길 찾아줘", "이월드"]]) assert.deepEqual(ask(text), { kind: "route", from: "현재 위치", to }, text);
  for (const text of ["수성못으로 가는 버스 말고 지하철", "빠른 길 찾아줘", "빨리 가는 길 알려줘", "여기 어떻게 가?", "매일 수성못 가는 버스랑 지하철 알려줘", "내일 수성못 가고 싶어", "버스 어떻게 가?"]) assert.notEqual(ask(text)?.kind, "route", text);
  assert.deepEqual(ask("수성못으로 가는 버스 보여줘"), { kind: "bus", to: "수성못" });
  assert.deepEqual(ask("대구역으로 가고 싶어"), { kind: "subway", to: "대구" });
});

test("가는 곳을 말하면 그곳으로 가는 버스를 찾는다", () => {
  for (const [text, to] of [["대구역으로 가는 버스가 뭐가있을까?", "대구역"], ["동성로 가는 버스 알려줘", "동성로"], ["수성못까지 가는 버스", "수성못"], ["서문시장에 갈 수 있는 버스 뭐 있어?", "서문시장"], ["경북대병원 가는 버스 언제 와?", "경북대병원"]]) assert.deepEqual(ask(text), { kind: "bus", to }, text);
  for (const text of ["수성못에서 대구역 가는 버스", "어디 가는 버스야?", "대구역 가는 버스 매일 알려줘", "대구역 가는 버스 8시에 알려줘"]) assert.equal(ask(text), null, text);
});

test("한 번에 가는 버스만, 타는 곳이 내리는 곳보다 앞일 때 보여준다", () => {
  const data = JSON.parse(readFileSync(new URL("../web/routes.json", import.meta.url), "utf8")), end = { x: 128.5961, y: 35.8757 }, here = { x: 128.6285, y: 35.8793 }; // 대구역, 동대구역
  const all = busesTo(data, end), near = busesTo(data, end, here);
  assert.ok(all.length === near.length && near.length > 0); // 먼 정류소에서 타는 버스도 빠지지 않는다.
  assert.ok(near.every((b, i) => !i || near[i - 1].board.far <= b.board.far), "가까운 순서");
  assert.ok(near.some((b) => b.board.far > 700) && near[0].board.far <= 700);
  for (const b of near) {
    const { stops } = findRoute(data, b.no, b.variant).directions.find((d) => d.dir === b.dir), at = (s) => stops.findIndex((x) => x.id === s.id);
    assert.ok(at(b.board) >= 0 && at(b.board) < at(b.alight) && b.alight.far <= 500, b.no);
  }
  assert.equal(new Set(all.map((b) => b.no)).size, all.length);
  const both = busesTo(data, { x: 128.6177, y: 35.8306 }).find((b) => b.no === "401"); // 수성못은 어느 쪽에서 와도 갈 수 있어야 한다.
  assert.equal(Object.keys(both.goals).length, 2);
  assert.deepEqual(busesTo(data, { x: 127, y: 35 }), []);
});

test("탔는지에 대한 짧은 대답을 알아듣는다", () => {
  for (const t of ["탔어", "네 탔어요!", "응", "탔습니다"]) assert.equal(answer(t), true, t);
  for (const t of ["못 탔어", "아니 못탔어요ㅠㅠ", "놓쳤어", "아니요", "안 탔어"]) assert.equal(answer(t), false, t);
  for (const t of ["401번 탔어?", "못 탔는데 다음 버스 언제 와?", "대구역"]) assert.equal(answer(t), null, t);
});

test("말한 이름과 다른 장소를 멋대로 고르지 않는다", () => {
  const pick = (name, ...names) => samePlace(names.map((n) => ({ name: n })), name)?.name;
  assert.equal(pick("대구공항", "대구국제공항", "대구국제공항 주차장"), "대구국제공항");
  assert.equal(pick("서문시장", "서문시장약국", "서문시장"), "서문시장");
  assert.equal(pick("동성로", "스파크랜드", "토요코인 대구동성로점"), undefined);
  assert.equal(pick("동성로"), undefined);
  assert.equal(pick("대구가톨릭대학교", "대구가톨릭대학교 유스티노캠퍼스", "대구가톨릭대학교 효성캠퍼스"), undefined); // 어느 캠퍼스인지 묻는다.
  assert.equal(pick("대구가톨릭대학교 효성캠퍼스", "대구가톨릭대학교 효성캠퍼스", "대구가톨릭대학교 유스티노캠퍼스"), "대구가톨릭대학교 효성캠퍼스");
});

test("더 자세한 질문은 AI에게 맡긴다", () => {
  for (const text of ["대구역에서 하양행 언제 와?", "대구역앞에서 401번 언제 와?", "알림 다 취소해줘", "안녕", "언제 와?", "서울역 지하철 언제 와?", "3호선", "401번 알림 취소", "서울역으로 가는 지하철", "7"]) assert.equal(ask(text), null, text);
});

test("노선도에 모든 역이 한 번씩, 겹치지 않게 있다", () => {
  const { stations } = layout(), all = new Set(Object.values(LINES).flat());
  assert.deepEqual(new Set(stations.map((s) => s.name)), all);
  assert.equal(stations.length, all.size);
  const { paths } = layout(), onSegment = ({ x, y }, [ax, ay], [bx, by]) => Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 1 && (x - ax) * (x - bx) <= 0 && (y - ay) * (y - by) <= 0;
  for (const s of stations) for (const line of linesOf(s.name)) assert.ok(paths[line].slice(1).some((p, i) => onSegment(s, paths[line][i], p)), `${s.name}역이 ${line}호선 선에서 벗어남`);
  const width = (s) => s.name.length * 13;
  const box = (s) => ({ left: [s.x - 13 - width(s), s.y - 7], right: [s.x + 13, s.y - 7], above: [s.x - width(s) / 2, s.y - 26], below: [s.x - width(s) / 2, s.y + 13], "corner-down": [s.x + 12, s.y + 15] })[s.side];
  const hit = ([ax, ay], aw, ah, [bx, by], bw, bh) => ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
  for (const a of stations) {
    const [x, y] = box(a);
    assert.ok(x >= VIEW.x && x + width(a) <= VIEW.x + VIEW.width && y >= VIEW.y && y + 14 <= VIEW.y + VIEW.height, `${a.name} 이름이 그림 밖으로 나감`);
    for (const b of stations) {
      if (a === b) continue;
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 40, `${a.name}과 ${b.name}이 너무 가까움`);
      assert.ok(!hit(box(a), width(a), 14, box(b), width(b), 14), `${a.name}과 ${b.name} 이름이 겹침`);
      assert.ok(!hit(box(a), width(a), 14, [b.x - 7, b.y - 7], 14, 14), `${a.name} 이름이 ${b.name}역을 가림`);
    }
  }
});

test("화면에 넣어 둔 계산 코드와 시간표가 서버와 같다", () => {
  for (const name of MODULES) assert.equal(readFileSync(new URL(`../web/lib/${name}.js`, import.meta.url), "utf8").replaceAll("\r\n", "\n"), browserModule(name), "node scripts/build_web.mjs를 다시 실행하세요");
});

test("미리 받아 둔 버스 노선", () => {
  const data = JSON.parse(readFileSync(new URL("../web/routes.json", import.meta.url), "utf8"));
  assert.ok(data.routes.length > 300 && data.stops.length > 3000);
  const route = findRoute(data, "401");
  assert.equal(route.variants[0].note, "기본 노선");
  assert.equal(route.directions.length, 2);
  assert.ok(route.directions.every((d) => d.stops.length > 50 && d.stops.every((s) => s.id && s.name && s.x > 127 && s.y > 34)));
  assert.ok(route.directions[0].stops.some((s) => s.name === "대구역앞"));
  assert.ok(findRoute(data, "급행 1"));
  assert.equal(findRoute(data, "512"), null);
  assert.equal(suggestRoutes(data, "401번")[0], "401");
  assert.ok(sameStops(route, findRoute(data, "401")));
  for (const [, no] of data.routes) for (const d of findRoute(data, no).directions) assert.ok(d.name, no);
});

test("푸시 알림의 대답 버튼은 열린 앱에는 메시지로, 닫힌 앱에는 주소로 전한다", async () => {
  const on = {}, shown = [], posted = [], opened = [];
  let windows = [];
  const self = { addEventListener: (name, f) => on[name] = f, registration: { showNotification: async (...a) => shown.push(a) }, clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) } };
  new Function("self", readFileSync(new URL("../web/sw.js", import.meta.url), "utf8"))(self);
  const run = async (name, event) => { let work; on[name]({ ...event, waitUntil: (p) => work = p }); await work; };
  await run("push", { data: { json: () => ({ body: "타셨어요?", ask: 7 }) } });
  await run("push", { data: { json: () => ({ body: "7분 전" }) } });
  assert.deepEqual(shown.map(([, o]) => o.actions?.map((a) => a.action) ?? null), [["yes", "no"], null]);
  const click = (action, data = shown[0][1].data) => run("notificationclick", { action, notification: { data, close() {} } });
  await click("no");
  await click("", undefined);
  windows = [{ postMessage: (m) => posted.push(m), focus: async () => {} }];
  await click("yes");
  await click(""); // 버튼이 아니라 알림을 누르면 앱만 연다.
  assert.deepEqual([opened, posted], [["./#boarding=7:no", "./"], [{ boarding: { id: 7, boarded: true } }]]);
});

test("알림 기록을 날짜별로 묶고 다시 예약할 값을 만든다", () => {
  for (const text of ["알림 기록 보여줘", "지난 알림 목록", "과거 알림 내역 보고싶어"]) assert.deepEqual(ask(text), { kind: "history" }, text);
  for (const text of ["알림 다 취소해줘", "401번 알림 목록"]) assert.equal(ask(text), null, text);
  const now = Date.parse("2026-12-23T00:30:00+09:00"), row = (created_at) => ({ created_at });
  assert.deepEqual(byDay([row("2026-12-22T15:10:00Z"), row("2026-12-22T14:50:00Z"), row("2026-12-20T03:00:00Z")], now).map(([d, r]) => [d, r.length]), [["오늘", 1], ["어제", 1], ["12월 20일 (일)", 1]]);
  assert.deepEqual(rideOf({ kind: "subway", target: "대구:1:하양:r3", label: "", data: {} }), { kind: "subway", station: "대구", line: "1", to: "하양" });
  assert.deepEqual(rideOf({ kind: "bus", target: "x", label: "대구역 앞 401번", data: { stop_id: "7", route_no: "401" } }), { kind: "bus", stop_id: "7", stop_name: "대구역 앞", route_no: "401", direction: "" });
  assert.equal(rideOf({ kind: "trip", target: "x", label: "a → b", data: { from: "a", to: "b" } }), null);
});
