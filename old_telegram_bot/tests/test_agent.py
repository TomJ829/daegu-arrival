"""가짜 Gemini로 대화 흐름을 확인한다."""
import asyncio
import json
from datetime import datetime
from types import SimpleNamespace as NS

import httpx
import pytest
from google.genai import errors, types

from agent import MAX_TOOL_ROUNDS, MAX_TURNS, AgentError, TransitAgent
from alerts import AlertService
from bus import BusArrival
from config import KST
from store import Store
from tools import TOOL_SPECS, Toolbox

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=KST)


def answer(*parts):
    return types.GenerateContentResponse(candidates=[types.Candidate(content=types.Content(role="model", parts=list(parts)))])


def text(t, **kw):
    return types.Part(text=t, **kw)


def call(id, name, **args):
    return types.Part(function_call=types.FunctionCall(id=id, name=name, args=args), thought_signature=b"sig")


class FakeGemini:
    def __init__(self, *replies):
        self.replies, self.requests = list(replies), []
        self.aio = NS(models=NS(generate_content=self.generate))

    async def generate(self, model, contents, config):
        self.requests.append(list(contents))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


class FakeBus:
    async def arrivals(self, stop_id, route_no):
        return [BusArrival(route_no, "1", "8분", 8, "A", "5")]


class Chat:
    def __init__(self, *replies):
        self.store, self.gemini, self.sent = Store(":memory:"), FakeGemini(*replies), []
        bus = FakeBus()
        self.agent = TransitAgent(self.gemini, Toolbox(self.store, bus, AlertService(self.store, bus, None, lambda: NOW), lambda: NOW))

    def ask(self, question="대구역 하양행 언제 와?", chat=1):
        async def reply(t): self.sent.append(t)
        asyncio.run(self.agent.ask(chat, question, reply))


def test_question_answer_and_alert():
    c = Chat(answer(call("c1", "get_subway_arrivals", station="대구역", toward="하양행"),
                    call("c2", "start_subway_alert", station="대구역", toward="하양", arrive_at="12:19")),
             answer(text("속생각", thought=True), text("3분 뒤 도착")))
    c.ask()
    assert c.sent == ["3분 뒤 도착"]
    assert c.store.alerts(1)[0]["pending"] == [7, 5, 3, 1]
    question, model, results = c.gemini.requests[1]
    assert model.parts[0].thought_signature == b"sig"  # 받은 그대로 돌려보낸다.
    assert [p.function_response.id for p in results.parts] == ["c1", "c2"]
    first = json.loads(results.parts[0].function_response.response["result"])
    assert first["basis"] == "시간표 기준" and first["trains"][0] == {"minutes": 3, "arrive_at": "12:03", "terminal": "하양"}


def test_tool_error_reaches_the_model():
    c = Chat(answer(call("c1", "get_subway_arrivals", station="서울역")), answer(text("1호선 역이 아니에요")))
    c.ask()
    assert "서울역" in c.gemini.requests[1][-1].parts[0].function_response.response["error"]


def test_history_is_per_chat_and_limited():
    c = Chat(*[answer(text(str(i))) for i in range(MAX_TURNS + 3)])
    c.ask("다른 사람", chat=2)
    for _ in range(MAX_TURNS + 2):
        c.ask()
    assert len(c.gemini.requests[1]) == 1
    assert len(c.gemini.requests[-1]) == MAX_TURNS * 2 + 1
    assert c.gemini.requests[-1][0].role == "user"


def api_error(code, message="x"):
    return errors.ClientError(code, {"error": {"code": code, "message": message, "status": "S"}})


@pytest.mark.parametrize("failure,expected", [
    (api_error(429), "한도"), (api_error(400, "API key not valid."), "키가"), (api_error(400), "오류"),
    (httpx.ConnectError("x"), "연결"), (httpx.ReadTimeout("x"), "오래"),
    (types.GenerateContentResponse(candidates=[]), "답하지 못"), (answer(text("생각만", thought=True)), "만들지 못")])
def test_failures_are_explained_and_not_remembered(failure, expected):
    c = Chat(failure, answer(text("ok")))
    with pytest.raises(AgentError, match=expected):
        c.ask()
    c.ask("다시")
    assert c.sent == ["ok"] and len(c.gemini.requests[-1]) == 1


def test_endless_tool_calls_stop():
    c = Chat(*[answer(call("c", "list_alerts")) for _ in range(MAX_TOOL_ROUNDS + 1)])
    with pytest.raises(AgentError):
        c.ask()
    assert len(c.gemini.requests) == MAX_TOOL_ROUNDS


@pytest.fixture
def box():
    store, bus = Store(":memory:"), FakeBus()
    return Toolbox(store, bus, AlertService(store, bus, None, lambda: NOW), lambda: NOW)


def use(box, name, chat=1, **args):
    out, is_error = asyncio.run(box.call(chat, name, args))
    return (out if is_error else json.loads(out)), is_error


def test_both_directions_without_toward(box):
    result, _ = use(box, "get_subway_arrivals", station="대구역")
    assert set(result["directions"]) == {"하양 방면", "설화명곡 방면"}


def test_bus_needs_stop_then_uses_favorite(box):
    out, is_error = use(box, "get_bus_arrivals", route_no="401")
    assert is_error and "정류소" in out
    use(box, "save_favorite_stop", route_no="401", stop_id="S", stop_name="대구역")
    assert use(box, "get_bus_arrivals", route_no="401")[0]["buses"][0]["minutes"] == 8
    assert use(box, "get_bus_arrivals", chat=2, route_no="401")[1]  # 다른 채팅에는 저장되지 않는다.
    assert use(box, "start_bus_alert", route_no="401")[0]["alerts_minutes_before"] == [7, 5, 3, 1]
    assert box.store.alerts(1)[0]["label"] == "대구역 401번"
    assert use(box, "cancel_alert")[0] == {"cancelled": 1}


def test_bad_calls_are_reported(box):
    assert use(box, "get_subway_arrivals", station="서울역")[1]
    assert use(box, "get_subway_arrivals", nope=1)[1]
    assert use(box, "call")[1] and use(box, "__init__")[1]


def test_every_tool_is_implemented(box):
    assert all(callable(getattr(box, t["name"], None)) for t in TOOL_SPECS)
