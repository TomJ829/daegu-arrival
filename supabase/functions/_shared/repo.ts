import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { rideKey } from "./routine.ts";
import type { Alert, Repo } from "./types.ts";

/** 모든 데이터에 접근하는 서버 전용 클라이언트. 조회할 때 반드시 user_id로 거른다. */
export function adminClient() {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS"); // 새 방식의 키가 없으면 예전 방식을 쓴다.
  const key = (keys && JSON.parse(keys).default) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return createClient(Deno.env.get("SUPABASE_URL")!, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function supabaseRepo(db: ReturnType<typeof adminClient>): Repo {
  // deno-lint-ignore no-explicit-any
  async function run(query: PromiseLike<{ data: any; error: { message: string } | null; count?: number | null }>) {
    const result = await query;
    if (result.error) throw new Error(`DB: ${result.error.message}`);
    return result;
  }
  return {
    async getCache(key, maxAgeMs) {
      const since = new Date(Date.now() - maxAgeMs).toISOString();
      return (await run(db.from("transit_cache").select("value").eq("key", key).gt("updated_at", since).maybeSingle())).data?.value ?? null;
    },
    async setCache(key, value) {
      await run(db.from("transit_cache").upsert({ key, value, updated_at: new Date().toISOString() }));
    },
    async addMessage(user_id, role, content) {
      await run(db.from("transit_messages").insert({ user_id, role, content }));
    },
    async addNote(user_id, question, reply) {
      await run(db.from("transit_messages").insert([{ user_id, role: "user", content: question, quick: true }, ...(reply ? [{ user_id, role: "bot", content: reply, quick: true }] : [])]));
    },
    async countQuestions(user_id, since) {
      const query = db.from("transit_messages").select("id", { count: "exact", head: true });
      return (await run(query.eq("user_id", user_id).eq("role", "user").eq("quick", false).gte("created_at", new Date(since).toISOString()))).count ?? 0;
    },
    async recentTurns(user_id, limit) {
      const { data } = await run(db.from("transit_turns").select("contents").eq("user_id", user_id).order("id", { ascending: false }).limit(limit));
      return data.map((row: { contents: unknown }) => row.contents).reverse();
    },
    async addTurn(user_id, contents) {
      await run(db.from("transit_turns").insert({ user_id, contents }));
    },
    async favorite(user_id, route_no) {
      return (await run(db.from("transit_favorites").select("stop_id, stop_name").match({ user_id, route_no }).maybeSingle())).data;
    },
    async favorites(user_id) {
      return (await run(db.from("transit_favorites").select("route_no, stop_id, stop_name").eq("user_id", user_id).order("route_no").limit(20))).data;
    },
    async saveFavorite(user_id, route_no, favorite) {
      await run(db.from("transit_favorites").upsert({ user_id, route_no, ...favorite }));
    },
    async useRide(user_id, ride) {
      const key = rideKey(ride), before = (await run(db.from("transit_rides").select("uses").match({ user_id, key }).maybeSingle())).data;
      await run(db.from("transit_rides").upsert({ user_id, key, ride, uses: (before?.uses ?? 0) + 1, used_at: new Date().toISOString() }));
    },
    async rides(user_id, limit) {
      const query = db.from("transit_rides").select("ride").eq("user_id", user_id);
      return (await run(query.order("uses", { ascending: false }).order("used_at", { ascending: false }).limit(limit))).data.map((row: { ride: unknown }) => row.ride);
    },
    async routines(user_id) {
      return (await run(db.from("transit_routines").select("id, user_id, ride, minute, days, next_at").eq("user_id", user_id).order("minute"))).data;
    },
    async dueRoutines(until) {
      return (await run(db.from("transit_routines").select("id, user_id, ride, minute, days, next_at").lte("next_at", new Date(until).toISOString()))).data;
    },
    async addRoutine(routine) {
      await run(db.from("transit_routines").insert(routine));
    },
    async removeRoutine(user_id, id) {
      return (await run(db.from("transit_routines").delete().match({ user_id, id }).select("id"))).data.length > 0;
    },
    async advanceRoutine({ id, next_at }, next) {
      return (await run(db.from("transit_routines").update({ next_at: new Date(next).toISOString() }).match({ id, next_at }).select("id"))).data.length > 0;
    },
    async addAlert(alert) { // 같은 대상의 알림이 있으면 새 것으로 바꾼다.
      const { user_id, kind, target } = alert;
      await run(db.from("transit_alerts").delete().match({ user_id, kind, target }));
      await run(db.from("transit_alerts").insert(alert as unknown as Record<string, unknown>));
    },
    async alerts(user_id) {
      const query = db.from("transit_alerts").select("id, user_id, kind, target, label, data, pending, created_at").order("id"); // 길 모양(map)은 커서 빼고 읽는다.
      return (await run(user_id ? query.eq("user_id", user_id) : query)).data as Alert[];
    },
    async cancelAlerts(user_id, id) {
      const query = db.from("transit_alerts").delete().eq("user_id", user_id);
      return (await run((id === undefined ? query : query.eq("id", id)).select("id"))).data.length;
    },
    async advanceAlert(alert, pending, data) {
      const table = db.from("transit_alerts");
      const query = pending.length ? table.update({ pending, data }) : table.delete();
      return (await run(query.eq("id", alert.id).eq("pending", `{${alert.pending.join(",")}}`).select("id"))).data.length > 0;
    },
    async subscriptions(user_id) {
      return (await run(db.from("transit_push").select("endpoint, p256dh, auth").eq("user_id", user_id))).data;
    },
    async removeSubscription(endpoint) {
      await run(db.from("transit_push").delete().eq("endpoint", endpoint));
    },
  };
}
