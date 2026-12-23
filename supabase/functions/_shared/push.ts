// 휴대폰 푸시 알림(Web Push)
import { generateRequestDetails } from "npm:web-push@4.0.0";
import type { Repo } from "./types.ts";

// 주소는 사용자가 등록하므로, 서버가 엉뚱한 곳에 요청하지 않게 실제 푸시 서비스만 허용한다.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && url.port === "" && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

export async function pushToUser(repo: Repo, userId: string, body: string, ask?: number): Promise<void> {
  const vapidDetails = {
    subject: Deno.env.get("SUPABASE_URL")!,
    publicKey: Deno.env.get("VAPID_PUBLIC_KEY")!,
    privateKey: Deno.env.get("VAPID_PRIVATE_KEY")!,
  };
  await Promise.all((await repo.subscriptions(userId)).map(async ({ endpoint, p256dh, auth }) => {
    if (!isPushEndpoint(endpoint)) return repo.removeSubscription(endpoint);
    try {
      const request = await generateRequestDetails(
        { endpoint, keys: { p256dh, auth } }, JSON.stringify({ body, ask }), { vapidDetails, TTL: 120, urgency: "high" });
      const { "Content-Length": _, ...headers } = request.headers as Record<string, string>; // fetch가 직접 정한다.
      const response = await fetch(request.endpoint, {
        method: "POST", headers, body: request.body, signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) await repo.removeSubscription(endpoint); // 알림을 끈 기기
      else if (!response.ok) console.error("푸시 실패:", new URL(endpoint).hostname, response.status);
    } catch (error) {
      console.error("푸시 실패:", new URL(endpoint).hostname, (error as Error).message);
    }
  }));
}
