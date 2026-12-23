"""도착 전 반복 알림. AI를 호출하지 않으므로 추가 요금이 없다."""
import asyncio
import logging
import math
from collections.abc import Awaitable, Callable
from datetime import datetime

from bus import BusArrival, BusError
from store import Store

log = logging.getLogger(__name__)

THRESHOLDS = (7, 5, 3, 1)  # 도착 몇 분 전에 알릴지
TICK_SECONDS = 5
BUS_POLL_SECONDS = 30
BUS_MAX_AGE = 2 * 3600
BUS_MAX_MISSES = 10  # 약 5분간 버스를 찾지 못하면 포기한다.


def pending_after(minutes: float) -> list[int]:
    """아직 지나지 않은 알림 시점."""
    return [t for t in THRESHOLDS if minutes > t]


def minutes_text(minutes: float) -> str:
    return f"약 {max(1, math.ceil(minutes))}분 뒤 도착"


class AlertService:
    def __init__(self, store: Store, bus_client, send: Callable[[int, str], Awaitable], clock: Callable[[], datetime]):
        self.store, self.bus, self.send, self.clock = store, bus_client, send, clock
        self._last_bus_poll = -math.inf

    def add_subway(self, chat_id: int, label: str, target: str, at: datetime) -> list[int]:
        now = self.clock()
        pending = pending_after((at - now).total_seconds() / 60)
        if pending:
            self.store.add_alert(chat_id, "subway", target, label, {"at": at.timestamp()}, pending, now.timestamp())
        return pending

    def add_bus(self, chat_id: int, label: str, stop_id: str, arrival: BusArrival) -> list[int]:
        pending = pending_after(arrival.minutes) if arrival.minutes is not None else []
        if pending:
            data = {"stop_id": stop_id, "route_no": arrival.route_no, "direction": arrival.direction,
                    "vehicle": arrival.vehicle, "last": arrival.minutes, "misses": 0}
            self.store.add_alert(chat_id, "bus", f"{stop_id}:{arrival.route_no}:{arrival.direction}", label, data,
                                 pending, self.clock().timestamp())
        return pending

    async def run(self) -> None:
        while True:
            try:
                await self.tick()
            except Exception:
                log.exception("알림 처리 중 오류")  # 한 번 실패해도 알림 루프는 계속 돈다.
            await asyncio.sleep(TICK_SECONDS)

    async def tick(self) -> None:
        now = self.clock().timestamp()
        alerts = self.store.alerts()
        for alert in alerts:
            if alert["kind"] == "subway":
                await self._guard(alert, self._tick_subway(alert, now))
        buses = [a for a in alerts if a["kind"] == "bus"]
        if buses and now - self._last_bus_poll >= BUS_POLL_SECONDS:
            self._last_bus_poll = now
            await self._poll_buses(buses, now)

    async def _guard(self, alert: dict, work: Awaitable) -> None:
        """한 알림의 전송 실패가 다른 알림을 막지 않게 한다. 실패한 알림은 다음에 다시 시도한다."""
        try:
            await work
        except Exception:
            log.exception("알림 %s 전송 실패", alert["id"])

    async def _tick_subway(self, alert: dict, now: float) -> None:
        remaining = (alert["data"]["at"] - now) / 60
        if remaining <= 0:  # 봇이 꺼진 사이 지나간 열차
            self.store.delete_alert(alert["id"])
            return
        await self._notify(alert, remaining, " (시간표 기준)")

    async def _notify(self, alert: dict, minutes: float, suffix: str = "") -> None:
        left = [t for t in alert["pending"] if minutes > t]
        if len(left) < len(alert["pending"]) and self.store.alert_exists(alert["id"]):
            # 여러 시점을 한꺼번에 지나쳤어도 실제 남은 시간으로 한 번만 보낸다.
            await self.send(alert["chat_id"], f"🔔 {alert['label']} {minutes_text(minutes)}{suffix}")
        if left:
            self.store.update_alert(alert["id"], alert["data"], left)
        else:
            self.store.delete_alert(alert["id"])

    async def _poll_buses(self, alerts: list[dict], now: float) -> None:
        groups: dict[tuple[str, str], list[dict]] = {}
        for a in alerts:
            groups.setdefault((a["data"]["stop_id"], a["data"]["route_no"]), []).append(a)

        async def fetch(key):
            try:
                return await self.bus.arrivals(*key)
            except BusError as error:
                log.warning("버스 조회 실패: %s", error)
                return []

        results = await asyncio.gather(*(fetch(k) for k in groups))
        for group, arrivals in zip(groups.values(), results):
            for alert in group:
                await self._guard(alert, self._tick_bus(alert, arrivals, now))

    async def _tick_bus(self, alert: dict, arrivals: list[BusArrival], now: float) -> None:
        data = alert["data"]
        same = [a for a in arrivals if a.direction == data["direction"] and a.minutes is not None]
        if data["vehicle"]:
            match = next((a for a in same if a.vehicle == data["vehicle"]), None)
        else:
            match = min(same, key=lambda a: a.minutes, default=None)
            if match and match.minutes >= data["last"] + 3:  # 갑자기 늘었으면 다음 차다.
                match = None
                data["misses"] = BUS_MAX_MISSES
        if match:
            data.update(last=match.minutes, misses=0)
            await self._notify(alert, match.minutes)
            return
        data["misses"] += 1
        if data["misses"] >= BUS_MAX_MISSES or now - alert["created_at"] > BUS_MAX_AGE:
            await self.send(alert["chat_id"],
                            f"ℹ️ {alert['label']} 버스가 더 이상 조회되지 않아 알림을 마칩니다. 이미 지나갔을 수 있습니다.")
            self.store.delete_alert(alert["id"])
        else:
            self.store.update_alert(alert["id"], data, alert["pending"])
