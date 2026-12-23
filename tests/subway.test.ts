import assert from "node:assert/strict";
import { test } from "node:test";
import * as subway from "../supabase/functions/_shared/subway.ts";
import { lastHolidayYear, lines } from "../supabase/functions/_shared/timetable.ts";

const at = (text: string) => Date.parse(text + "+09:00");
const clock = (a: subway.Arrival) => subway.kstDate(a.at) + " " + subway.kstTime(a.at);

test("대구역 양방향 첫차", () => {
  const both = subway.bothDirections("대구역", at("2026-12-23T05:00:00"));
  assert.equal(both["하양 방면"][0].at, at("2026-12-23T05:41:05"));
  assert.equal(both["설화명곡 방면"][0].at, at("2026-12-23T05:44:00"));
});

test("하양행에는 안심까지만 가는 열차가 없다", () => {
  const now = at("2026-12-23T12:00:00");
  assert.deepEqual(new Set(subway.nextArrivals("대구역", now, "하양행", 50).map((a) => a.terminal)), new Set(["하양"]));
  assert.ok(subway.bothDirections("대구역", now, 50)["하양 방면"].some((a) => a.terminal === "안심"));
});

test("평일, 토요일, 휴일", () => {
  const days = { "2026-12-23": "평일", "2026-12-26": "토요일", "2026-12-27": "휴일", "2026-12-25": "휴일", "2026-09-26": "휴일" };
  for (const [day, kind] of Object.entries(days)) assert.equal(subway.dayKind(day), kind, day);
});

test("자정 이후 열차는 전날 운행분이고, 막차 뒤에는 다음 날 첫차", () => {
  // 토요일 1278 열차가 화원에 00:02:15 도착
  const late = subway.nextArrivals("화원", at("2026-12-27T00:00:00"), "설화명곡")[0];
  assert.deepEqual([clock(late), late.trainNo], ["2026-12-27 00:02", "1278"]);
  assert.match(clock(subway.nextArrivals("대구역", at("2026-12-23T23:59:00"), "하양")[0]), /^2026-12-24 05:/);
});

test("역 이름", () => {
  for (const name of ["대구", "대구역", " 대구역 "]) assert.equal(subway.resolveStation(name), "대구");
  assert.equal(subway.resolveStation("동대구역"), "동대구");
  assert.equal(subway.resolveStation("하양(대구가톨릭대)"), "하양");
  for (const name of ["서울역", "역", ""]) assert.throws(() => subway.resolveStation(name), /1~3호선 역이 아닙니다/);
  assert.throws(() => subway.nextArrivals("대구역", 0, "대구"), /같습니다/);
  assert.deepEqual(Object.keys(subway.bothDirections("하양", at("2026-12-23T12:00:00"))), ["설화명곡 방면"]);
});

test("공휴일 목록이 아직 유효하다", () => {
  assert.ok(new Date().getFullYear() <= lastHolidayYear, "scripts/build_timetable.py의 HOLIDAY_YEARS를 늘려 주세요");
});

test("2호선과 3호선, 환승역", () => {
  const now = at("2026-12-23T12:00:00");
  assert.deepEqual(subway.linesOf("반월당"), ["1", "2"]);
  assert.deepEqual(subway.linesOf("청라언덕"), ["2", "3"]);
  assert.deepEqual(subway.linesOf("명덕"), ["1", "3"]);
  assert.deepEqual(Object.keys(subway.bothDirections("반월당", now)), ["1호선 하양 방면", "1호선 설화명곡 방면", "2호선 영남대 방면", "2호선 문양 방면"]);
  assert.deepEqual(new Set(subway.nextArrivals("명덕", now, "용지행").map((a) => a.line)), new Set(["3"]));
  assert.equal(subway.nextArrivals("문양", at("2026-12-23T05:00:00"), "영남대")[0].at, at("2026-12-23T05:30:00"));
  assert.throws(() => subway.nextArrivals("대구역", now, "영남대"), /반월당역에서 갈아타야/);
  assert.throws(() => subway.directions("대구역", "3", now), /3호선이 없습니다/);
});

test("달리는 열차의 위치", () => {
  // 1001 열차가 대구역에 05:41:05 도착
  const now = at("2026-12-23T05:41:05"), find = (ms: number) => subway.positions("1", ms).find((p) => p.trainNo === "1001")!;
  assert.deepEqual([find(now).from, find(now).to, find(now).progress, find(now).terminal], ["대구", "칠성시장", 0, "하양"]);
  assert.equal(find(now - 1000).from, "중앙로");
  assert.ok(find(now - 1000).progress > 0.9);
  assert.deepEqual(subway.positions("1", at("2026-12-23T03:00:00")), []);
  assert.ok(subway.positions("1", at("2026-12-27T00:01:00")).some((p) => p.trainNo === "1278")); // 토요일 막차가 자정을 넘긴다.
  for (const line of ["1", "2", "3"]) {
    const all = subway.positions(line, at("2026-12-23T12:00:00"));
    assert.ok(all.length > 10 && all.length < 50 && all.every((p) => p.progress >= 0 && p.progress < 1), `${line}호선 ${all.length}편`);
  }
});

test("모든 역을 이름 그대로, '역'을 붙여서도 찾는다", () => {
  for (const { stations } of Object.values(lines)) for (const s of stations) for (const text of [s, `${s}역`]) assert.equal(subway.resolveStation(text), s);
  assert.equal(subway.resolveStation("하양행"), "하양");
});
