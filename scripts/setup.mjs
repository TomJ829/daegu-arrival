// .env의 값으로 웹 설정과 서버 비밀 값을 만든다: node scripts/setup.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

const root = new URL("../", import.meta.url);
const read = (path) => existsSync(new URL(path, root)) ? parseEnv(readFileSync(new URL(path, root), "utf8")) : {};
const fail = (message) => { throw new Error(message); };
process.on("uncaughtException", (error) => { console.error("중단: " + error.message); process.exitCode = 1; });

const env = read(".env"), secretsPath = "supabase/functions/.env", old = read(secretsPath);
const missing = ["GEMINI_API_KEY", "DATA_GO_KR_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"].filter((k) => !env[k]);
if (missing.length) fail(`.env에 ${missing.join(", ")} 값을 넣어 주세요.`);

const key = env.SUPABASE_PUBLISHABLE_KEY;
let role = "";
try { role = JSON.parse(Buffer.from(key.split(".")[1], "base64url")).role; } catch { /* 새 방식의 키 */ }
if (key.startsWith("sb_secret_") || role === "service_role") fail("SUPABASE_PUBLISHABLE_KEY에 비밀 키가 들어 있습니다. 공개용(publishable 또는 anon) 키를 넣어 주세요.");

let url;
try { url = new URL(env.SUPABASE_URL).origin; } catch { fail("SUPABASE_URL이 올바른 주소가 아닙니다."); }
const response = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } }).catch(() => null);
if (!response) fail("Supabase에 연결하지 못했습니다. SUPABASE_URL을 확인해 주세요. 무료 프로젝트가 일시정지 상태일 수도 있습니다.");
if (!response.ok) fail(`Supabase가 요청을 거절했습니다 (HTTP ${response.status}). 주소와 키를 확인해 주세요.`);
if (!(await response.json()).disable_signup) {
  fail("누구나 가입할 수 있는 상태입니다. 모르는 사람이 내 API 한도를 쓰지 못하게, Supabase 대시보드의 Authentication 설정에서 'Allow new users to sign up'을 끄고 다시 실행해 주세요.");
}

// 푸시 서명 키는 한 번만 만든다. 바꾸면 모든 기기가 알림을 다시 켜야 한다.
let publicKey = old.VAPID_PUBLIC_KEY, privateKey = old.VAPID_PRIVATE_KEY;
if (!publicKey || !privateKey) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
  privateKey = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
}

const mapKey = env.KAKAO_JAVASCRIPT_KEY || ""; // 화면에 공개되는 키다.
if (mapKey && mapKey === env.KAKAO_REST_API_KEY) fail("KAKAO_JAVASCRIPT_KEY에 REST API 키가 들어 있습니다. JavaScript 키를 넣어 주세요.");
const secrets = {
  GEMINI_API_KEY: env.GEMINI_API_KEY, GEMINI_MODEL: env.GEMINI_MODEL || "gemini-3.5-flash-lite", DATA_GO_KR_KEY: env.DATA_GO_KR_KEY, KAKAO_REST_API_KEY: env.KAKAO_REST_API_KEY || "",
  DAILY_QUESTION_LIMIT: env.DAILY_QUESTION_LIMIT || "50", VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey,
};
writeFileSync(new URL(secretsPath, root), Object.entries(secrets).map(([k, v]) => `${k}="${v}"\n`).join(""));
writeFileSync(new URL("web/config.js", root), `// scripts/setup.mjs가 만든 파일. 모두 공개해도 되는 값이다.
export const SUPABASE_URL = ${JSON.stringify(url)};
export const SUPABASE_KEY = ${JSON.stringify(key)};
export const VAPID_PUBLIC_KEY = ${JSON.stringify(publicKey)};
export const KAKAO_MAP_KEY = ${JSON.stringify(mapKey)};
`);
console.log("web/config.js와 supabase/functions/.env를 만들었습니다.");
