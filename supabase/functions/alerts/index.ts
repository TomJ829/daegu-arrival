// DB 예약 작업이 알림이 있을 때만 30초마다 부른다.
import { tick } from "../_shared/alerts.ts";
import { BusClient } from "../_shared/bus.ts";
import { pushToUser } from "../_shared/push.ts";
import { adminClient, supabaseRepo } from "../_shared/repo.ts";

const db = adminClient(), repo = supabaseRepo(db);
const bus = new BusClient(Deno.env.get("DATA_GO_KR_KEY") ?? "", repo);

Deno.serve(async (request) => {
  const secret = request.headers.get("x-cron-secret") ?? "";
  const { data: allowed, error } = await db.rpc("transit_check_cron_secret", { secret });
  if (error) console.error("비밀 값 확인 실패:", error.message);
  if (allowed !== true) return new Response("forbidden", { status: 403 });
  await tick({
    repo, bus, now: Date.now(),
    send: async (userId, text, ask) => {
      // 채팅 기록 저장이 실패해도 푸시는 보낸다.
      const results = await Promise.allSettled([repo.addMessage(userId, "bot", `🔔 ${text}`), pushToUser(repo, userId, text, ask)]);
      for (const r of results) if (r.status === "rejected") console.error("알림 전송 실패:", r.reason);
    },
  });
  return new Response("ok");
});
