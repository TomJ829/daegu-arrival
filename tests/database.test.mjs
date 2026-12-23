// 마이그레이션을 실제 Postgres 엔진(PGlite)에서 실행하고 권한을 확인한다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
const db = new PGlite();
// Supabase가 미리 갖춰 둔 것들을 흉내 낸다.
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create publication supabase_realtime;
  create schema vault; create table vault.decrypted_secrets (name text, secret text, decrypted_secret text); -- 실제처럼 암호화된 secret 열도 둔다.
  create function vault.create_secret(s text, n text) returns void language sql as $$ insert into vault.decrypted_secrets values (n, 'encrypted', s) $$;
  create schema cron; create table cron.job (jobid serial, jobname text, command text);
  create table cron.job_run_details (jobid int, end_time timestamptz);
  create function cron.schedule(n text, s text, c text) returns void language sql as $$ insert into cron.job (jobname, command) values (n, c) $$;
  create schema net; create table net.calls (url text, headers jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns void language sql as $$ insert into net.calls values (url, headers) $$;
  insert into auth.users values ('${A}'), ('${B}');
`);
const folder = new URL("../supabase/migrations/", import.meta.url);
for (const file of readdirSync(folder).sort()) await db.exec(readFileSync(new URL(file, folder), "utf8").replace(/^create extension .*$/gm, ""));

async function as(role, uid, sql) {
  await db.exec(`select set_config('test.uid', '${uid}', false); set role ${role}`);
  try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); }
}
const denied = (role, uid, sql) => assert.rejects(as(role, uid, sql), /permission denied/, sql);

test("사용자는 자기 것만 보고, 알림만 취소할 수 있다", async () => {
  for (const id of [A, B]) await as("service_role", "", `
    with m as (insert into transit_messages (user_id, role, content) values ('${id}', 'bot', 'hi'))
    insert into transit_alerts (user_id, kind, target, label, data, pending) values ('${id}', 'bus', 't', 'l', '{}', '{7,5}')`);
  for (const table of ["transit_messages", "transit_alerts"]) {
    assert.deepEqual((await as("authenticated", A, `select user_id from ${table}`)).map((r) => r.user_id), [A]);
    assert.deepEqual(await as("authenticated", "", `select * from ${table}`), []);
    await denied("anon", "", `select * from ${table}`);
    await denied("authenticated", A, `insert into ${table} (user_id) values ('${A}')`);
    await denied("authenticated", A, `update ${table} set user_id = user_id`);
  }
  await denied("authenticated", A, "delete from transit_messages");
  assert.deepEqual((await as("authenticated", A, "delete from transit_alerts returning user_id")).map((r) => r.user_id), [A]);
  assert.equal((await as("service_role", "", "select * from transit_alerts")).length, 1);
  for (const table of ["turns", "favorites", "push", "cache"]) await denied("authenticated", A, `select * from transit_${table}`);
});

test("푸시 등록은 로그인한 사용자만, 기기의 계정이 바뀌면 옮겨진다", async () => {
  const save = "select transit_save_push('https://e', 'p', 'a')", owner = async () => (await as("service_role", "", "select user_id from transit_push")).map((r) => r.user_id);
  await denied("anon", "", save);
  await assert.rejects(as("authenticated", "", save), /login required/);
  await as("authenticated", A, save);
  await as("authenticated", B, save);
  assert.deepEqual(await owner(), [B]);
  await as("authenticated", A, "select transit_remove_push('https://e')");
  assert.deepEqual(await owner(), [B]); // 남의 등록은 지울 수 없다.
  await as("authenticated", B, "select transit_remove_push('https://e')");
  assert.deepEqual(await owner(), []);
});

test("예약 작업은 알림이 있을 때만 비밀 값과 함께 함수를 부른다", async () => {
  await as("service_role", "", `insert into transit_cache values ('project_url', '"https://p.supabase.co"')`);
  const { command } = (await db.query("select command from cron.job where jobname = 'transit-alerts'")).rows[0];
  await db.exec(command);
  await db.exec("delete from transit_alerts");
  await db.exec(command);
  const { rows } = await db.query("select * from net.calls");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://p.supabase.co/functions/v1/alerts");
  const check = async (s) => (await as("service_role", "", `select transit_check_cron_secret('${s}') ok`))[0].ok;
  assert.deepEqual([rows[0].headers["x-cron-secret"].length, await check(rows[0].headers["x-cron-secret"]), await check("")], [64, true, false]);
  await denied("authenticated", A, "select transit_check_cron_secret('x')");
});

test("채팅 기록은 자기 것만 지우고, 오늘 물은 횟수는 남긴다", async () => {
  const clear = "select transit_clear_chat()", all = (uid) => as("service_role", "", `select role, content, hidden from transit_messages where user_id = '${uid}' order by id`);
  await denied("anon", "", clear);
  await assert.rejects(as("authenticated", "", clear), /login required/);
  const before = await all(A);
  for (const id of [A, B]) await as("service_role", "", `
    with t as (insert into transit_turns (user_id, contents) values ('${id}', '[]'))
    insert into transit_messages (user_id, role, content, created_at) values ('${id}', 'user', '비밀', now()), ('${id}', 'user', '예전', now() - interval '2 days')`);
  await as("authenticated", B, clear);
  assert.deepEqual(await all(B), [{ role: "user", content: "", hidden: true }]);
  assert.deepEqual(await as("authenticated", B, "select * from transit_messages"), []);
  assert.deepEqual((await as("service_role", "", "select user_id from transit_turns")).map((r) => r.user_id), [A]);
  assert.equal((await all(A)).length, before.length + 2);
  await as("service_role", "", "delete from transit_messages where role = 'user'");
});

test("청소는 오래된 것만 지운다", async () => {
  await as("service_role", "", `insert into transit_messages (user_id, role, content, created_at) values ('${A}', 'bot', 'old', now() - interval '31 days')`);
  await db.exec((await db.query("select command from cron.job where jobname = 'transit-cleanup'")).rows[0].command);
  assert.deepEqual((await db.query("select distinct content from transit_messages")).rows, [{ content: "hi" }]);
});

test("할 일이 있는 알림이 있을 때만 서버 함수를 부른다", async () => {
  const command = (await db.query("select command from cron.job where jobname = 'transit-alerts' order by jobid desc limit 1")).rows[0].command;
  const calls = async (kind, data) => {
    await db.exec(`delete from public.transit_alerts; delete from net.calls; insert into public.transit_alerts (user_id, kind, target, label, data, pending) values ('${A}', '${kind}', 'w', 'l', '${JSON.stringify(data)}', '{1}')`);
    await db.exec(command);
    return (await db.query("select * from net.calls")).rows.length;
  };
  assert.deepEqual([await calls("trip", { wake: Date.now() + 60_000 }), await calls("trip", { wake: Date.now() - 1000 }), await calls("trip", { wake: 0 }), await calls("bus", {})], [0, 1, 1, 1]);
  await assert.rejects(calls("other", {}), /check/);
});

test("알림 기록은 예약, 도착, 취소를 스스로 남기고 자기 것만 보인다", async () => {
  await db.exec("delete from transit_alerts; delete from transit_history");
  const add = (kind, target, data, pending = "{7,0}") => as("service_role", "", `insert into transit_alerts (user_id, kind, target, label, data, pending) values ('${A}', '${kind}', '${target}', 'l', '${JSON.stringify(data)}', '${pending}')`);
  const past = Date.now() - 1000, later = Date.now() + 600_000;
  await add("subway", "done", { at: past }, "{-1}");
  await add("subway", "off", { at: later });
  await add("bus", "lost", { stop_id: "1", route_no: "401", misses: 3 });
  await add("trip", "arrived", { stage: "go", end: past, trip: { from: "가", to: "나", legs: [{ x: 1 }] } });
  await add("trip", "quit", { stage: "wait", end: later, trip: { from: "가", to: "나" } });
  await as("service_role", "", "delete from transit_alerts");
  await add("bus", "mine", { stop_id: "1", route_no: "401" });
  await as("authenticated", A, "delete from transit_alerts");
  await add("subway", "off", { at: later }); // 바로 다시 예약하면 한 줄로 합친다.
  const rows = await as("authenticated", A, "select target, status, data, at from transit_history order by id");
  assert.deepEqual(rows.map((r) => [r.target, r.status]), [["done", "done"], ["lost", "lost"], ["arrived", "done"], ["quit", "cancelled"], ["mine", "cancelled"], ["off", null]]);
  assert.deepEqual([rows[1].data, rows[2].data, rows[5].at.getTime()], [{ stop_id: "1", route_no: "401" }, { from: "가", to: "나" }, later]);
  assert.deepEqual(await as("authenticated", B, "select * from transit_history"), []);
  await denied("anon", "", "select * from transit_history");
  for (const sql of ["update transit_history set label = 'x'", "insert into transit_history (user_id) values (null)", "select transit_log_alert()"]) await denied("authenticated", A, sql);
  await denied("anon", "", "delete from transit_history");
  assert.deepEqual(await as("authenticated", B, "delete from transit_history returning id"), []); // 남의 것은 지울 수 없다.
  await as("authenticated", A, "delete from transit_history");
  assert.deepEqual((await as("service_role", "", "select target from transit_history")).map((r) => r.target), ["off"]); // 알리는 중인 것은 남는다.
});
