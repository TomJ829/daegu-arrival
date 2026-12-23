"""텔레그램 채팅과 Gemini를 연결한다."""
import asyncio
import logging
import os
from collections import defaultdict
from collections.abc import Awaitable, Callable

import httpx
from google import genai
from google.genai import errors, types

from tools import SYSTEM_PROMPT, TOOL_SPECS, Toolbox

log = logging.getLogger(__name__)

DEFAULT_MODEL = "gemini-3.5-flash-lite"
MAX_TOOL_ROUNDS = 8  # 질문 하나에 모델을 부르는 최대 횟수
MAX_TURNS = 10  # 기억하는 대화 수. 봇을 다시 켜면 대화 기억은 사라진다.
TURN_TIMEOUT = 90

CONFIG = types.GenerateContentConfig(
    system_instruction=SYSTEM_PROMPT,
    tools=[types.Tool(function_declarations=[types.FunctionDeclaration(**spec) for spec in TOOL_SPECS])],
    # 채팅 ID를 코드가 넣어야 하므로 도구는 SDK가 아니라 직접 실행한다.
    automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
)


class AgentError(Exception):
    """사용자에게 보여줄 수 있는 오류."""


def make_client() -> genai.Client:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise SystemExit(".env에 GEMINI_API_KEY를 넣어 주세요.")
    return genai.Client(api_key=key, http_options=types.HttpOptions(
        timeout=30_000, retry_options=types.HttpRetryOptions(attempts=3)))


class TransitAgent:
    def __init__(self, client: genai.Client, toolbox: Toolbox):
        self.client, self.toolbox = client, toolbox
        self.model = os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
        self._turns: dict[int, list[list[types.Content]]] = defaultdict(list)
        self._locks: dict[int, asyncio.Lock] = defaultdict(asyncio.Lock)

    async def ask(self, chat_id: int, text: str, reply: Callable[[str], Awaitable]) -> None:
        async with self._locks[chat_id]:  # 한 채팅의 메시지는 순서대로 처리한다.
            try:
                async with asyncio.timeout(TURN_TIMEOUT):
                    turn, answer = await self._turn(chat_id, text)
            except (TimeoutError, httpx.TimeoutException):
                raise AgentError("답변이 너무 오래 걸려 중단했습니다. 다시 물어봐 주세요.") from None
            except httpx.HTTPError:
                raise AgentError("AI 서버에 연결하지 못했습니다.") from None
            except errors.APIError as error:
                log.error("Gemini API 오류 %s %s: %s", error.code, error.status, error.message)
                if error.code == 429:
                    raise AgentError("AI 사용 한도에 걸렸습니다. 잠시 뒤 다시 물어봐 주세요. "
                                     "예약된 알림은 계속 보내드립니다.") from None
                if error.code in (401, 403) or "API key" in str(error.message):
                    raise AgentError("Gemini API 키가 올바르지 않습니다.") from None
                raise AgentError("AI 서버에서 오류가 났습니다. 잠시 뒤 다시 물어봐 주세요.") from None
            # 끝까지 성공한 대화만 기억한다. 중간에 끊긴 기록은 다음 요청을 망칠 수 있다.
            self._turns[chat_id] = [*self._turns[chat_id], turn][-MAX_TURNS:]
            await reply(answer)

    async def _turn(self, chat_id: int, text: str) -> tuple[list[types.Content], str]:
        past = [content for turn in self._turns[chat_id] for content in turn]
        turn = [types.Content(role="user", parts=[types.Part(text=text)])]
        for _ in range(MAX_TOOL_ROUNDS):
            response = await self.client.aio.models.generate_content(
                model=self.model, contents=past + turn, config=CONFIG)
            content = response.candidates[0].content if response.candidates else None
            if not content or not content.parts:
                log.error("빈 응답: %s", response.candidates and response.candidates[0].finish_reason)
                raise AgentError("이 요청에는 답하지 못했습니다. 다르게 물어봐 주세요.")
            turn.append(content)  # 생각 서명이 들어 있으므로 받은 그대로 보관한다.
            calls = [p.function_call for p in content.parts if p.function_call]
            if not calls:
                answer = "".join(p.text for p in content.parts if p.text and not p.thought).strip()
                if not answer:
                    raise AgentError("답변을 만들지 못했습니다. 다시 물어봐 주세요.")
                return turn, answer
            results = [await self._run_tool(chat_id, call) for call in calls]
            turn.append(types.Content(role="user", parts=results))
        raise AgentError("답을 찾지 못했습니다. 조금 더 구체적으로 물어봐 주세요.")

    async def _run_tool(self, chat_id: int, call: types.FunctionCall) -> types.Part:
        try:
            text, is_error = await self.toolbox.call(chat_id, call.name, dict(call.args or {}))
        except Exception:
            log.exception("도구 %s 실행 실패", call.name)
            text, is_error = "도구 실행 중 오류가 났습니다.", True
        return types.Part(function_response=types.FunctionResponse(
            id=call.id, name=call.name, response={"error" if is_error else "result": text}))
