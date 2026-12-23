// 로그인한 사용자만 쓰는 함수의 공통 부분: CORS, 로그인 확인, 오류 응답.
import { adminClient, supabaseRepo } from "./repo.ts";
import { type Repo, UserError } from "./types.ts";

// Supabase가 제공하는 전역 값. 응답을 보낸 뒤에도 남은 일을 끝내게 한다.
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const CORS = {
  "access-control-allow-origin": "*", // 쿠키가 아니라 로그인 토큰으로 확인하므로 주소를 제한하지 않아도 된다.
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-max-age": "86400", // 매번 미리 묻지 않게 한다.
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

export function serveUser(handle: (body: Record<string, unknown>, user: string, repo: Repo, authMs: number) => Promise<unknown>) {
  const db = adminClient(), repo = supabaseRepo(db);
  let urlSaved = false;
  Deno.serve(async (request) => {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    try {
      const started = performance.now();
      const token = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
      // 서명을 여기서 바로 확인해 인증 서버에 다녀오는 시간을 줄인다.
      const user = token ? (await db.auth.getClaims(token).catch(() => null))?.data?.claims : null;
      if (!user || user.role !== "authenticated" || !user.sub) throw new UserError("다시 로그인해 주세요.", 401);
      const authMs = performance.now() - started;
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") throw new UserError("요청 형식이 올바르지 않습니다.");
      if (!urlSaved) { // 예약 작업이 alerts 함수를 부를 주소. DB는 자기 프로젝트 주소를 모르므로 여기서 알려준다.
        urlSaved = true;
        EdgeRuntime.waitUntil(repo.setCache("project_url", Deno.env.get("SUPABASE_URL")).catch((error) => { urlSaved = false; console.error(error); }));
      }
      return json(await handle(body, user.sub, repo, authMs));
    } catch (error) {
      if (error instanceof UserError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "서버에서 오류가 났습니다. 잠시 뒤 다시 시도해 주세요." }, 500);
    }
  });
}
