// 질문 하나를 Gemini와 도구로 처리한다.
import { hedged } from "./hedge.ts";
import { kstDate, kstTime } from "./subway.ts";
import { SYSTEM_PROMPT, TOOL_SPECS, type Toolbox } from "./tools.ts";
import { type Content, UserError } from "./types.ts";

const MAX_TOOL_ROUNDS = 8;
const ATTEMPTS = 3;
const REQUEST_TIMEOUT = 12_000;
const HEDGE_AFTER = 1_300; // 보통 1초면 답한다. 이보다 늦으면 한 번 더 묻는다.

type Options = { key: string; model: string; fetcher?: typeof fetch; retryDelay?: number; context?: string; onStep?: (step: string, ms: number) => void };

async function generate(contents: Content[], { key, model, fetcher = fetch, retryDelay = 300, context = "" }: Options): Promise<Content> {
  const now = Date.now(), date = kstDate(now), weekday = "일월화수목금토"[new Date(date).getUTCDay()];
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n지금은 ${date} (${weekday}) ${kstTime(now)}이다.${context && `\n${context}`}` }] },
    tools: [{ functionDeclarations: TOOL_SPECS }],
    contents,
  });
  for (let attempt = 1; ; attempt++) {
    let status: number, ok: boolean, data;
    try {
      ({ status, ok, data } = await hedged(async (signal, backup) => {
        const response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST", body, headers: { "content-type": "application/json", "x-goog-api-key": key }, signal,
        });
        if (backup && !response.ok) throw new Error(`HTTP ${response.status}`); // 두 번째가 한도에 걸려도 첫 번째 답을 기다린다.
        const text = await response.text();
        let data = null;
        try { data = JSON.parse(text); } catch { /* 아래에서 오류로 처리한다. */ }
        return { status: response.status, ok: response.ok, data };
      }, HEDGE_AFTER, REQUEST_TIMEOUT));
    } catch (error) {
      console.error("Gemini 연결 실패:", (error as Error).name);
      throw new UserError("AI 서버가 응답하지 않습니다. 잠시 뒤 다시 물어봐 주세요.", 504);
    }
    if (ok) {
      const content = data?.candidates?.[0]?.content;
      if (content?.parts?.length) return content;
      console.error("빈 응답:", data?.candidates?.[0]?.finishReason ?? data?.promptFeedback?.blockReason);
      throw new UserError("이 요청에는 답하지 못했습니다. 다르게 물어봐 주세요.", 502);
    }
    if (status >= 500 && attempt < ATTEMPTS) { // 혼잡할 때는 잠시 뒤 다시 시도한다.
      await new Promise((resolve) => setTimeout(resolve, retryDelay * attempt));
      continue;
    }
    console.error("Gemini 오류", status, data?.error?.status, data?.error?.message);
    if (status === 429) throw new UserError("AI 사용 한도에 걸렸습니다. 잠시 뒤 다시 물어봐 주세요. 예약된 알림은 계속 보내드립니다.", 429);
    if (status === 503) throw new UserError("AI 서버가 혼잡합니다. 잠시 뒤 다시 물어봐 주세요.", 503);
    throw new UserError("AI 서버에서 오류가 났습니다.", 502);
  }
}

/** 답과 함께 이번 대화 기록을 돌려준다. 기록은 끝까지 성공했을 때만 저장해야 다음 요청이 망가지지 않는다. */
export async function answer(question: string, past: Content[][], tools: Pick<Toolbox, "call" | "finish">, options: Options) {
  const several = /하고|이랑|랑\s|그리고|둘\s*다|[,]/.test(question); // 여러 가지를 부탁했을 수 있으면 AI가 빠진 것이 없는지 한 번 더 본다.
  const turn: Content[] = [{ role: "user", parts: [{ text: question }] }];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let from = performance.now();
    const step = (name: string) => { const now = performance.now(); options.onStep?.(name, now - from); from = now; };
    const content = await generate([...past.flat(), ...turn], options);
    step("ai");
    turn.push(content); // 생각 서명이 들어 있으므로 받은 그대로 보관한다.
    const calls = content.parts.filter((p) => p.functionCall).map((p) => p.functionCall);
    if (!calls.length) {
      const text = content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      if (!text) throw new UserError("답변을 만들지 못했습니다. 다시 물어봐 주세요.", 502);
      return { text, turn };
    }
    const parts: Content["parts"] = [];
    for (const call of calls) {
      parts.push({ functionResponse: { ...(call.id && { id: call.id }), name: call.name, response: await tools.call(call.name, call.args ?? {}) } });
    }
    step(calls.map((c) => c.name).join("+"));
    turn.push({ role: "user", parts });
    const said = tools.finish(calls.length), text = several ? null : said; // 결과만으로 답이 되면 AI를 다시 부르지 않는다.
    if (text) return { text, turn: [...turn, { role: "model", parts: [{ text }] }] };
  }
  throw new UserError("답을 찾지 못했습니다. 조금 더 구체적으로 물어봐 주세요.", 502);
}
