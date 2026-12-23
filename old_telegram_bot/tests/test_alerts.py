import asyncio
from datetime import datetime, timedelta

from alerts import BUS_MAX_MISSES, AlertService
from bus import BusArrival, BusError
from config import KST
from store import Store

START = datetime(2026, 12, 23, 12, 0, tzinfo=KST)


class World:
    def __init__(self, store=None):
        self.now, self.sent, self.buses, self.calls, self.fail_send = START, [], [], 0, False
        self.store = store or Store(":memory:")
        self.service = AlertService(self.store, self, self.send, lambda: self.now)

    async def send(self, chat_id, text):
        if self.fail_send:
            raise RuntimeError("전송 실패")
        self.sent.append((chat_id, text))

    async def arrivals(self, stop_id, route_no):
        self.calls += 1
        if isinstance(self.buses, Exception):
            raise self.buses
        return self.buses

    def pass_time(self, seconds, step=5):
        for _ in range(int(seconds // step)):
            self.now += timedelta(seconds=step)
            asyncio.run(self.service.tick())

    def poll(self, *buses):
        self.buses = list(buses)
        self.now += timedelta(seconds=30)
        asyncio.run(self.service.tick())

    def minutes(self):
        return [int(t.split("약 ")[1].split("분")[0]) for _, t in self.sent if "약 " in t]


def bus(minutes, vehicle="A", direction="1"):
    return BusArrival("401", direction, f"{minutes}분", minutes, vehicle, "")


def subway_alert(w, minutes, chat=1):
    return w.service.add_subway(chat, "대구역 하양행 열차", "대구:하양", w.now + timedelta(minutes=minutes))


def test_subway_alerts_at_7_5_3_1():
    w = World()
    assert subway_alert(w, 9) == [7, 5, 3, 1]
    w.pass_time(10 * 60)
    assert w.minutes() == [7, 5, 3, 1]
    assert all("시간표 기준" in t for _, t in w.sent)
    assert w.store.alerts() == []


def test_passed_thresholds_are_skipped():
    w = World()
    assert subway_alert(w, 6) == [5, 3, 1]
    assert subway_alert(World(), 7) == [5, 3, 1]  # 7분이라고 방금 답했으니 다음은 5분
    assert subway_alert(World(), 0.5) == []


def test_restart_keeps_alerts_and_sends_once(tmp_path):
    first = World(Store(tmp_path / "bot.db"))
    subway_alert(first, 9)
    first.pass_time(130)
    assert first.minutes() == [7]
    second = World(Store(tmp_path / "bot.db"))
    second.now = START + timedelta(minutes=6.5)  # 5분, 3분 시점을 꺼진 채 지나쳤다.
    second.pass_time(5)
    assert second.minutes() == [3]
    second.pass_time(180)
    assert second.minutes() == [3, 1]


def test_departed_while_off_is_dropped_silently():
    w = World()
    subway_alert(w, 9)
    w.now += timedelta(minutes=30)
    asyncio.run(w.service.tick())
    assert w.sent == [] and w.store.alerts() == []


def test_failed_send_is_retried_and_does_not_block_others():
    w = World()
    subway_alert(w, 7.05)
    w.fail_send = True
    w.pass_time(10)
    w.fail_send = False
    w.pass_time(10)
    assert w.minutes() == [7]


def test_same_target_replaces_and_chats_are_separate():
    w = World()
    subway_alert(w, 9); subway_alert(w, 9); subway_alert(w, 9, chat=2)
    assert len(w.store.alerts(1)) == 1
    alert_id = w.store.alerts(1)[0]["id"]
    assert w.store.cancel_alerts(2, alert_id) == 0  # 남의 알림은 취소할 수 없다.
    assert w.store.cancel_alerts(1) == 1
    w.pass_time(10 * 60)
    assert {c for c, _ in w.sent} == {2}


def test_bus_jump_sends_one_message_with_real_time():
    w = World()
    assert w.service.add_bus(1, "대구역 401번", "S", bus(8)) == [7, 5, 3, 1]
    w.poll(bus(7)); w.poll(bus(7)); w.poll(bus(4)); w.poll(bus(4)); w.poll(bus(3)); w.poll(bus(1))
    assert w.minutes() == [7, 4, 3, 1]
    assert w.store.alerts() == []


def test_bus_follows_same_vehicle():
    w = World()
    w.service.add_bus(1, "401번", "S", bus(8, "A"))
    w.poll(bus(2, "B"), bus(8, "A"))
    assert w.sent == []


def test_bus_without_vehicle_id_stops_at_next_bus():
    w = World()
    w.service.add_bus(1, "401번", "S", bus(4, ""))
    w.poll(bus(3, "")); w.poll(bus(15, ""))
    assert w.minutes() == [3] and "마칩니다" in w.sent[-1][1] and w.store.alerts() == []


def test_bus_api_failure_is_tolerated_then_reported_once():
    w = World()
    w.service.add_bus(1, "401번", "S", bus(8))
    w.poll()
    w.poll(bus(7))
    assert w.minutes() == [7]
    for _ in range(BUS_MAX_MISSES + 3):
        w.buses = BusError("x"); w.now += timedelta(seconds=30); asyncio.run(w.service.tick())
    assert sum("마칩니다" in t for _, t in w.sent) == 1


def test_bus_requests_are_grouped_and_limited():
    w = World()
    w.service.add_bus(1, "a", "S", bus(20)); w.service.add_bus(2, "b", "S", bus(20))
    w.buses = [bus(20)]
    w.pass_time(60)
    assert w.calls == 2  # 60초 동안 30초마다 한 번, 두 사람 몫을 묶어서
