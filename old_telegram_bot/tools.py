"""AI가 부를 수 있는 도구. 채팅 ID는 모델이 정하지 못하게 코드가 넣는다."""
import json
import math

import subway
from alerts import AlertService
from bus import BusArrival, BusClient, BusError
from config import now_kst
from store import Store


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"name": name, "description": description,
            "parameters_json_schema": {"type": "object", "properties": properties, "required": required}}


_STR = {"type": "string"}
_STATION = {"type": "string", "description": "역 이름. 예: 대구역"}
_ROUTE = {"type": "string", "description": "버스 노선 번호만. 예: 401, 급행1"}
_STOP_ID = {"type": "string", "description": "find_bus_stop이 준 stop_id. 생략하면 이 노선의 저장된 정류소를 쓴다."}

TOOL_SPECS = [
    _tool("get_subway_arrivals",
          "대구 1호선 역에 다음으로 도착할 열차를 공식 시간표로 조회한다. 실시간 정보가 아니다. "
          "toward를 생략하면 양방향을 모두 준다.",
          {"station": _STATION, "toward": {"type": "string", "description": "가려는 역이나 행선지. 예: 하양, 설화명곡"}},
          ["station"]),
    _tool("start_subway_alert",
          "열차 한 대에 대해 도착 7, 5, 3, 1분 전 알림을 예약한다.",
          {"station": _STATION, "toward": {"type": "string", "description": "행선지. 예: 하양"},
           "arrive_at": {"type": "string", "description": "특정 열차를 고를 때 그 도착 시각(HH:MM). 생략하면 다음 열차."}},
          ["station", "toward"]),
    _tool("find_bus_stop",
          "노선이 지나는 정류소를 이름으로 찾는다. 이름이 같은 양방향 정류소는 next_stop(다음 정류소)으로 구분한다.",
          {"route_no": _ROUTE, "stop_name": _STR}, ["route_no", "stop_name"]),
    _tool("get_bus_arrivals", "정류소에 도착할 버스를 실시간으로 조회한다.",
          {"route_no": _ROUTE, "stop_id": _STOP_ID}, ["route_no"]),
    _tool("start_bus_alert", "가장 먼저 올 버스에 대해 도착 7, 5, 3, 1분 전 알림을 예약한다.",
          {"route_no": _ROUTE, "stop_id": _STOP_ID,
           "stop_name": {"type": "string", "description": "알림 문구에 쓸 정류소 이름"}}, ["route_no"]),
    _tool("save_favorite_stop", "이 노선을 주로 타는 정류소로 저장한다. 사용자가 원한다고 했을 때만 쓴다.",
          {"route_no": _ROUTE, "stop_id": _STR, "stop_name": _STR}, ["route_no", "stop_id", "stop_name"]),
    _tool("list_alerts", "예약된 알림 목록을 본다.", {}, []),
    _tool("cancel_alert", "알림을 취소한다. alert_id를 생략하면 모두 취소한다.",
          {"alert_id": {"type": "integer"}}, []),
]

SYSTEM_PROMPT = """\
너는 대구 버스와 지하철의 도착 시간을 알려주는 텔레그램 봇이다. 한국어로 짧고 분명하게 답한다. 표나 마크다운은 쓰지 않는다.

- 도착 시간은 반드시 도구 결과로만 말한다. 시간은 계속 바뀌므로 이전에 조회한 값을 다시 쓰지 말고 물을 때마다 새로 조회한다. 조회에 실패하면 이유를 말하고, 시간을 추측하지 않는다.
- 지하철은 시간표 기준이므로 답할 때 항상 "시간표 기준"이라고 밝힌다. 버스는 실시간 정보다.
- 하양 방면 열차 중에는 안심까지만 가는 열차가 많다. 열차의 종착역을 함께 알려준다.
- 사용자가 지하철 방향을 말하지 않으면 양방향을 모두 알려주고, 어느 쪽 알림을 받을지 묻는다.
- 지하철 방향이나 버스 정류소가 정해져 있으면 도착 시간을 답하면서 알림도 바로 예약하고, 언제 알릴지 말한다. 사용자가 알림이 필요 없다고 하면 예약하지 않는다.
- 버스는 정류소를 알아야 한다. 저장된 정류소가 없으면 어느 정류소인지 묻는다. 같은 이름의 정류소가 여럿이면 다음 정류소를 보여주고 고르게 한다. 정류소를 고르면 다음부터 쓰도록 저장할지 묻는다.
- 버스와 지하철 도착 정보와 관계없는 부탁은 할 수 없다고 짧게 말한다.
"""


class Toolbox:
    def __init__(self, store: Store, bus: BusClient, alerts: AlertService, clock=now_kst):
        self.store, self.bus, self.alerts, self.clock = store, bus, alerts, clock

    async def call(self, chat_id: int, name: str, args: dict) -> tuple[str, bool]:
        """(결과 텍스트, 오류 여부)를 돌려준다."""
        if name not in {t["name"] for t in TOOL_SPECS}:
            return f"없는 도구입니다: {name}", True
        try:
            result = await getattr(self, name)(chat_id, **args)
        except (subway.SubwayError, BusError) as error:
            return str(error), True
        except TypeError:
            return "도구 인자가 잘못되었습니다.", True
        return json.dumps(result, ensure_ascii=False), False

    # 지하철
    def _train(self, a: subway.Arrival) -> dict:
        now = self.clock()
        info = {"minutes": math.floor((a.at - now).total_seconds() / 60), "arrive_at": a.at.strftime("%H:%M"),
                "terminal": a.terminal}
        if a.at.date() != now.date():
            info["date"] = a.at.date().isoformat()
        return info

    async def get_subway_arrivals(self, chat_id: int, station: str, toward: str | None = None) -> dict:
        now = self.clock()
        name = subway.resolve_station(station)
        result = {"station": subway.display(name), "basis": "시간표 기준", "now": now.strftime("%H:%M")}
        if toward:
            result["toward"] = subway.resolve_station(toward)
            result["trains"] = [self._train(a) for a in subway.next_arrivals(name, now, toward)]
        else:
            result["directions"] = {f"{end} 방면": [self._train(a) for a in subway.arrivals_in_direction(name, end, now)]
                                    for end in subway.directions(name)}
        return result

    async def start_subway_alert(self, chat_id: int, station: str, toward: str, arrive_at: str | None = None) -> dict:
        now = self.clock()
        name, end = subway.resolve_station(station), subway.resolve_station(toward)
        trains = subway.next_arrivals(name, now, end, limit=30)
        if arrive_at:
            trains = [t for t in trains if t.at.strftime("%H:%M") == arrive_at]
        if not trains:
            raise subway.SubwayError("해당하는 열차를 시간표에서 찾지 못했습니다.")
        train = trains[0]
        pending = self.alerts.add_subway(chat_id, f"{subway.display(name)} {train.terminal}행 열차", f"{name}:{end}", train.at)
        return {**self._train(train), **self._alert_result(pending)}

    # 버스
    def _stop(self, chat_id: int, route_no: str, stop_id: str | None) -> tuple[str, str]:
        if stop_id:
            return stop_id, ""
        if favorite := self.store.favorite(chat_id, route_no):
            return favorite["stop_id"], favorite["stop_name"]
        raise BusError(f"{route_no}번을 어느 정류소에서 타는지 모릅니다. 사용자에게 물어보세요.")

    @staticmethod
    def _bus(a: BusArrival) -> dict:
        return {"minutes": None if a.minutes is None else math.floor(a.minutes), "state": a.state, "location": a.location}

    async def find_bus_stop(self, chat_id: int, route_no: str, stop_name: str) -> dict:
        return {"stops": (await self.bus.find_stops(route_no, stop_name))[:20]}

    async def get_bus_arrivals(self, chat_id: int, route_no: str, stop_id: str | None = None) -> dict:
        stop_id, stop_name = self._stop(chat_id, route_no, stop_id)
        arrivals = await self.bus.arrivals(stop_id, route_no)
        result = {"stop_id": stop_id, "stop_name": stop_name, "basis": "실시간", "buses": [self._bus(a) for a in arrivals]}
        if not arrivals:
            result["note"] = "도착 예정 버스가 없습니다. 운행 시간이 아니거나 이 정류소에 서지 않는 노선일 수 있습니다."
        return result

    async def start_bus_alert(self, chat_id: int, route_no: str, stop_id: str | None = None, stop_name: str = "") -> dict:
        stop_id, saved_name = self._stop(chat_id, route_no, stop_id)
        arrival = next((a for a in await self.bus.arrivals(stop_id, route_no) if a.minutes is not None), None)
        if not arrival:
            raise BusError("도착 시간을 알 수 있는 버스가 없어 알림을 예약하지 못했습니다.")
        label = f"{stop_name or saved_name} {route_no}번".strip()
        return {**self._bus(arrival), **self._alert_result(self.alerts.add_bus(chat_id, label, stop_id, arrival))}

    async def save_favorite_stop(self, chat_id: int, route_no: str, stop_id: str, stop_name: str) -> dict:
        self.store.save_favorite(chat_id, route_no, stop_id, stop_name)
        return {"saved": True}

    # 알림
    @staticmethod
    def _alert_result(pending: list[int]) -> dict:
        return {"alerts_minutes_before": pending} if pending else {
            "alerts_minutes_before": [], "note": "곧 도착하므로 예약할 알림이 없습니다."}

    async def list_alerts(self, chat_id: int) -> dict:
        return {"alerts": [{"alert_id": a["id"], "label": a["label"], "minutes_before": a["pending"]}
                           for a in self.store.alerts(chat_id)]}

    async def cancel_alert(self, chat_id: int, alert_id: int | None = None) -> dict:
        return {"cancelled": self.store.cancel_alerts(chat_id, alert_id)}
