// 화면에 미리 넣어 둘 자료를 만든다: node scripts/build_web.mjs [--routes]
// 기본은 지하철 시간표와 계산 코드만, --routes를 붙이면 전체 버스 노선의 정류소도 새로 받는다 (API 약 340회 호출).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parseEnv } from "node:util";

const root = new URL("../", import.meta.url);

/** 서버와 화면이 같은 계산을 쓰도록 서버 코드에서 타입만 지워 옮긴다. */
export function browserModule(name) {
  const source = readFileSync(new URL(`supabase/functions/_shared/${name}.ts`, root), "utf8").replaceAll("\r\n", "\n");
  const code = stripTypeScriptTypes(source).replace(/from "\.\/(\w+)\.ts"/g, 'from "./$1.js"').replace(/[ \t]+$/gm, "");
  return `// supabase/functions/_shared/${name}.ts에서 만든 파일. 직접 고치지 않는다.\n${code}`;
}
export const MODULES = ["types", "timetable", "subway", "trip", "routine"];

async function fetchRoutes() {
  const env = parseEnv(readFileSync(new URL(".env", root), "utf8")); // PC의 환경 변수가 아니라 .env의 키를 쓴다.
  const key = env.DATA_GO_KR_KEY.includes("%") ? decodeURIComponent(env.DATA_GO_KR_KEY) : env.DATA_GO_KR_KEY;
  let slot = Date.now();
  async function get(operation, params = {}) {
    for (let attempt = 1; ; attempt++) {
      slot = Math.max(slot + 350, Date.now()); // 1초 제한이 있어 천천히 보낸다.
      await new Promise((resolve) => setTimeout(resolve, slot - Date.now()));
      try {
        const response = await fetch(`https://apis.data.go.kr/6270000/dbmsapi02/${operation}?${new URLSearchParams({ serviceKey: key, ...params })}`,
          { headers: { "accept-language": "ko-KR,ko" }, signal: AbortSignal.timeout(20_000) });
        if (response.status === 429) throw new Error("요청 횟수 제한");
        const { header, body } = JSON.parse(await response.text());
        if (header.resultCode !== "0000") throw new Error(`코드 ${header.resultCode}`);
        return body.items || [];
      } catch (error) {
        if (attempt === 5) throw new Error(`${operation} ${JSON.stringify(params)} 조회 실패: ${error.name} ${String(error.message).replaceAll(key, "***").slice(0, 80)}`);
        await new Promise((resolve) => setTimeout(resolve, error.message === "요청 횟수 제한" ? 30_000 : 2000 * attempt));
      }
    }
  }
  const basic = await get("getBasic02"), numbers = new Map(basic.bs.map((s) => [s.bsId, s.wincId ?? ""]));
  const stops = [], index = new Map(), routes = [], queue = basic.route.entries();
  await Promise.all(Array.from({ length: 2 }, async () => {
    for (const [order, route] of queue) {
      const directions = {};
      const rows = await get("getBs02", { routeId: route.routeId });
      for (const s of rows.sort((a, b) => a.moveDir.localeCompare(b.moveDir) || a.seq - b.seq)) {
        if (!index.has(s.bsId)) index.set(s.bsId, stops.push([s.bsId, s.bsNm.trim(), numbers.get(s.bsId) ?? "", Number(s.xPos.toFixed(5)), Number(s.yPos.toFixed(5))]) - 1);
        (directions[s.moveDir] ??= []).push(index.get(s.bsId));
      }
      if (rows.length) routes[order] = [route.routeId, route.routeNo.trim(), (route.routeNote ?? "").trim(), directions];
    }
  }));
  return { made: new Date().toISOString().slice(0, 10), stops, routes: routes.filter(Boolean) };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").at(-1))) {
  mkdirSync(new URL("web/lib/", root), { recursive: true });
  for (const name of MODULES) writeFileSync(new URL(`web/lib/${name}.js`, root), browserModule(name));
  console.log("web/lib을 만들었습니다.");
  if (process.argv.includes("--routes")) {
    const data = await fetchRoutes();
    writeFileSync(new URL("web/routes.json", root), JSON.stringify(data));
    console.log(`web/routes.json: 노선 ${data.routes.length}개, 정류소 ${data.stops.length}개`);
  }
}
