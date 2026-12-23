"""대구버스정보시스템 오픈API (공공데이터포털 15139134).

공식 문서에 응답 필드가 적혀 있지 않아 2026-12-23의 실제 응답에 맞췄다.
형식이 달라지면 추측하지 않고 BusError를 낸다. check_bus_api.py로 확인할 수 있다.
"""
import json
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote

import httpx

BASE_URL = "https://apis.data.go.kr/6270000/dbmsapi02"
BASIC_CACHE_SECONDS = 24 * 3600
NOT_DEPARTED = "기점출발예정"


class BusError(Exception):
    """사용자에게 보여줄 수 있는 오류. 인증키가 든 URL은 절대 넣지 않는다."""


@dataclass(frozen=True)
class BusArrival:
    route_no: str
    direction: str
    state: str  # API 표현. "전"은 바로 앞, "전전"은 두 정류소 앞
    minutes: float | None  # 아직 기점을 떠나지 않은 버스는 None
    vehicle: str
    location: str  # 지금 있는 정류소. 출발 전이면 "12:01 기점출발예정"


def parse_minutes(state: str, seconds: str) -> float | None:
    """"전전"이어도 8분 넘게 걸리기도 하므로 표현이 아니라 arrTime(초)을 쓴다."""
    if state == NOT_DEPARTED:
        return None
    try:
        return int(seconds) / 60
    except ValueError:
        return None


def _as_list(value) -> list:
    if value in (None, ""):
        return []
    return value if isinstance(value, list) else [value]


def _field(item: dict, key: str) -> str:
    if key not in item:
        raise BusError(f"버스 API 응답 형식이 예상과 다릅니다 ('{key}' 없음). check_bus_api.py로 확인하세요.")
    return str(item[key] if item[key] is not None else "").strip()


def parse_items(payload) -> list | dict:
    try:
        header, body = payload["header"], payload["body"]
        code = str(header["resultCode"])
    except (KeyError, TypeError):
        raise BusError("버스 API 응답 형식이 예상과 다릅니다. check_bus_api.py로 확인하세요.") from None
    if code not in ("0000", "00", "0"):
        raise BusError(f"버스 API가 오류를 돌려줬습니다 (코드 {code}).")
    return (body or {}).get("items") or []


def parse_arrivals(payload) -> list[BusArrival]:
    found = []
    for item in _as_list(parse_items(payload)):
        for a in _as_list(item.get("arrList")) if "arrList" in item else [item]:
            state = _field(a, "arrState")
            found.append(BusArrival(_field(a, "routeNo"), str(a.get("moveDir") or ""), state,
                                    parse_minutes(state, _field(a, "arrTime")),
                                    str(a.get("vhcNo2") or ""), str(a.get("bsNm") or "")))
    return sorted(found, key=lambda a: (a.minutes is None, a.minutes or 0))


class BusClient:
    def __init__(self, cache_dir: Path, key: str | None = None, transport: httpx.AsyncBaseTransport | None = None):
        # 포털은 인코딩/디코딩 키를 둘 다 준다. 어느 쪽을 넣어도 되게 맞춘다.
        self.key = unquote(key if key is not None else os.environ.get("DATA_GO_KR_KEY", "")).strip()
        self.cache = cache_dir / "bus_basic.json"
        self.http = httpx.AsyncClient(timeout=15, transport=transport)

    async def get(self, operation: str, **params) -> dict:
        if not self.key:
            raise BusError("버스 인증키(DATA_GO_KR_KEY)가 설정되지 않았습니다.")
        try:
            r = await self.http.get(f"{BASE_URL}/{operation}", params={"serviceKey": self.key, **params})
        except httpx.HTTPError as error:
            raise BusError(f"버스 API에 연결하지 못했습니다 ({type(error).__name__}).") from None
        if "SERVICE_KEY" in r.text[:1000]:
            raise BusError("버스 인증키가 아직 등록되지 않았거나 잘못되었습니다.")
        if r.status_code != 200:
            raise BusError(f"버스 API 오류입니다 (HTTP {r.status_code}).")
        try:
            return r.json()
        except ValueError:
            raise BusError("버스 API가 JSON이 아닌 응답을 보냈습니다.") from None

    async def _routes(self) -> list[dict]:
        if self.cache.exists() and time.time() - self.cache.stat().st_mtime < BASIC_CACHE_SECONDS:
            return json.loads(self.cache.read_text("utf-8"))
        items = parse_items(await self.get("getBasic02"))
        if not isinstance(items, dict) or "route" not in items:
            raise BusError("버스 노선 목록 형식이 예상과 다릅니다. check_bus_api.py로 확인하세요.")
        routes = [{"id": _field(r, "routeId"), "no": _field(r, "routeNo")} for r in _as_list(items["route"])]
        self.cache.parent.mkdir(parents=True, exist_ok=True)
        self.cache.write_text(json.dumps(routes, ensure_ascii=False), "utf-8")
        return routes

    async def find_stops(self, route_no: str, name: str) -> list[dict]:
        """노선이 지나는 정류소 중 이름이 맞는 것. 방향은 다음 정류소로 구분한다."""
        ids = [r["id"] for r in await self._routes() if r["no"] == route_no]
        if not ids:
            raise BusError(f"{route_no}번은 현재 대구 버스 노선 목록에 없습니다. 노선이 없어졌거나 번호가 바뀌었을 수 있습니다.")
        wanted, found = re.sub(r"\s", "", name), []
        for route_id in ids:
            stops = _as_list(parse_items(await self.get("getBs02", routeId=route_id)))
            for i, stop in enumerate(stops):
                stop_name = _field(stop, "bsNm")
                if wanted not in re.sub(r"\s", "", stop_name):
                    continue
                move = str(stop.get("moveDir") or "")
                following = stops[i + 1] if i + 1 < len(stops) else None
                if following and str(following.get("moveDir") or "") != move:
                    following = None
                entry = {"stop_id": _field(stop, "bsId"), "stop_name": stop_name,
                         "next_stop": _field(following, "bsNm") if following else "(종점)"}
                same = next((f for f in found if f["stop_id"] == entry["stop_id"]), None)
                if not same:
                    found.append(entry)
                elif same["next_stop"] == "(종점)":  # 노선 갈래에 따라 종점이기도 한 정류소
                    same.update(entry)
        # "대구역"을 찾을 때 "동대구역"보다 "대구역앞"이 먼저 오게 한다.
        return sorted(found, key=lambda f: not re.sub(r"\s", "", f["stop_name"]).startswith(wanted))

    async def arrivals(self, stop_id: str, route_no: str) -> list[BusArrival]:
        found = parse_arrivals(await self.get("getRealtime02", bsId=stop_id, routeNo=route_no))
        return [a for a in found if a.route_no == route_no]
