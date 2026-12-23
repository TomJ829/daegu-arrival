// 로그인한 사용자의 질문에 답한다.
import { BusClient } from "../_shared/bus.ts";
import { answer } from "../_shared/gemini.ts";
import { serveUser } from "../_shared/http.ts";
import { kstDate } from "../_shared/subway.ts";
import { Toolbox } from "../_shared/tools.ts";
import { UserError } from "../_shared/types.ts";

const MAX_LENGTH = 500;
const HISTORY_TURNS = 8;

serveUser(async (body, user, repo) => {
  const question = typeof body.message === "string" ? body.message.trim() : "";
  if (!question || question.length > MAX_LENGTH) throw new UserError(`질문은 1~${MAX_LENGTH}자로 적어 주세요.`);

  const limit = Number(Deno.env.get("DAILY_QUESTION_LIMIT")) || 50;
  const today = Date.parse(kstDate(Date.now()) + "T00:00:00+09:00");
  const tools = new Toolbox(repo, new BusClient(Deno.env.get("DATA_GO_KR_KEY") ?? "", repo), user);
  const [count, turns, alerts] = await Promise.all([repo.countQuestions(user, today), repo.recentTurns(user, HISTORY_TURNS), tools.call("list_alerts", {})]);
  if (count >= limit) {
    throw new UserError(`오늘은 질문 ${limit}개를 모두 썼습니다. 아래 버스와 지하철 버튼은 계속 쓸 수 있습니다.`, 429);
  }
  const [{ text, turn }] = await Promise.all([answer(question, turns, tools, {
    context: `예약된 알림: ${JSON.stringify("result" in alerts ? alerts.result : alerts)}`,
    key: Deno.env.get("GEMINI_API_KEY") ?? "", model: Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite",
  }), repo.addMessage(user, "user", question)]);
  await Promise.all([repo.addTurn(user, turn), repo.addMessage(user, "bot", text)]);
  return { ok: true, picker: tools.picker };
});
