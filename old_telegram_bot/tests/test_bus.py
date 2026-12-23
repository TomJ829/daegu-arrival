"""응답 형식은 2026-12-23의 실제 API 응답을 따랐다."""
import asyncio

import httpx
import pytest

from bus import BusClient, BusError, parse_arrivals, parse_minutes


def ok(items):
    return {"header": {"resultCode": "0000", "resultMsg": "ok"}, "body": {"items": items}}


ARRIVALS = ok([{"routeNo": "401", "arrList": [
    {"routeNo": "401", "arrState": "12분", "moveDir": "1", "vhcNo2": "B", "bsNm": "만평네거리", "arrTime": 690},
    {"routeNo": "401", "arrState": "전전", "moveDir": "1", "vhcNo2": "A", "bsNm": "교동", "arrTime": 510},
    {"routeNo": "401", "arrState": "기점출발예정", "moveDir": "0", "bsNm": "12:01 기점출발예정", "arrTime": 360}]}])
ROUTE_STOPS = ok([{"bsId": "1", "bsNm": "대구역", "moveDir": "0"}, {"bsId": "2", "bsNm": "교동", "moveDir": "0"},
                  {"bsId": "3", "bsNm": "칠성시장", "moveDir": "1"}, {"bsId": "4", "bsNm": "대구역 건너", "moveDir": "1"}])


def client(tmp_path, handler, key="KEY"):
    return BusClient(tmp_path, key, httpx.MockTransport(handler))


def test_minutes():
    assert parse_minutes("전전", "511") == pytest.approx(8.52, abs=0.01)  # 두 정류소 앞이어도 8분일 수 있다.
    assert parse_minutes("기점출발예정", "360") is None and parse_minutes("3분", "") is None


def test_parse_sorts_and_keeps_unknown_states():
    found = parse_arrivals(ARRIVALS)
    assert [(a.minutes, a.vehicle) for a in found] == [(8.5, "A"), (11.5, "B"), (None, "")]
    assert parse_arrivals(ok([])) == [] and parse_arrivals({"header": {"resultCode": "0000"}, "body": None}) == []


@pytest.mark.parametrize("payload", [{}, [], {"header": {"resultCode": "99"}, "body": {}}, ok([{"foo": 1}])])
def test_unexpected_shape_is_an_error(payload):
    with pytest.raises(BusError):
        parse_arrivals(payload)


def test_find_stops_shows_direction(tmp_path):
    def handler(request):
        if request.url.path.endswith("getBasic02"):
            return httpx.Response(200, json=ok({"route": [{"routeId": "R", "routeNo": "401"}]}))
        return httpx.Response(200, json=ROUTE_STOPS)
    stops = asyncio.run(client(tmp_path, handler).find_stops("401", "대구역"))
    assert [(s["stop_id"], s["next_stop"]) for s in stops] == [("1", "교동"), ("4", "(종점)")]
    with pytest.raises(BusError):
        asyncio.run(client(tmp_path, handler).find_stops("999", "대구역"))


def test_find_stops_prefers_prefix_and_merges_branches(tmp_path):
    def handler(request):
        if request.url.path.endswith("getBasic02"):
            return httpx.Response(200, json=ok({"route": [{"routeId": "A", "routeNo": "1"}, {"routeId": "B", "routeNo": "1 "}]}))
        rows = [{"bsId": "1", "bsNm": "동대구역", "moveDir": "0"}, {"bsId": "2", "bsNm": "대구역앞", "moveDir": "0"}]
        if request.url.params["routeId"] == "B":
            rows.append({"bsId": "3", "bsNm": "교동", "moveDir": "0"})
        return httpx.Response(200, json=ok(rows))
    stops = asyncio.run(client(tmp_path, handler).find_stops("1", "대구역"))
    assert [(s["stop_id"], s["next_stop"]) for s in stops] == [("2", "교동"), ("1", "대구역앞")]


def test_encoded_key_is_not_double_encoded(tmp_path):
    seen = []
    def handler(request):
        seen.append(request.url.params["serviceKey"])
        return httpx.Response(200, json=ARRIVALS)
    asyncio.run(client(tmp_path, handler, "a%2Fb%3D%3D").arrivals("1", "401"))
    asyncio.run(client(tmp_path, handler, "a/b==").arrivals("1", "401"))
    assert seen == ["a/b==", "a/b=="]


@pytest.mark.parametrize("response", [
    httpx.Response(403, text='{"errMsg": "SERVICE_KEY_IS_NOT_REGISTERED_ERROR"}'),
    httpx.Response(500, text="x"), httpx.Response(200, text="<xml/>"), httpx.ConnectError("SECRET")])
def test_errors_never_contain_the_key(tmp_path, response):
    def handler(request):
        if isinstance(response, Exception):
            raise response
        return response
    with pytest.raises(BusError) as error:
        asyncio.run(client(tmp_path, handler, "SECRET").arrivals("1", "401"))
    assert "SECRET" not in str(error.value)


def test_missing_key(tmp_path):
    with pytest.raises(BusError, match="DATA_GO_KR_KEY"):
        asyncio.run(client(tmp_path, None, "").arrivals("1", "401"))
