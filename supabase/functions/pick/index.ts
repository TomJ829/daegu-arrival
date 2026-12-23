// 정류소 목록과 노선도에서 눌러서 고르는 화면이 부른다.
import { BusClient } from "../_shared/bus.ts";
import { serveUser } from "../_shared/http.ts";
import { KakaoClient } from "../_shared/kakao.ts";
import { pick } from "../_shared/pick.ts";

serveUser((body, user, repo) => pick({
  repo, user, now: Date.now(), bus: new BusClient(Deno.env.get("DATA_GO_KR_KEY") ?? "", repo), map: new KakaoClient(Deno.env.get("KAKAO_REST_API_KEY") ?? ""),
}, body));
