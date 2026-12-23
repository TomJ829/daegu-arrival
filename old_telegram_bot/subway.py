"""대구 도시철도 시간표 조회. 실시간 정보가 아니라 공식 시간표로 계산한다."""
import csv
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import lru_cache

import holidays

from config import KST, ROOT

# 다른 노선은 CSV를 data/에 넣고 여기에 추가한다.
LINES = {"1호선": ["line1_down.csv", "line1_up.csv"]}

DAY_KINDS = ("평일", "토요일", "휴일")
SERVICE_DAY_START = 4 * 3600  # 새벽 4시 이전 열차는 전날 운행분이다.


class SubwayError(Exception):
    """사용자에게 그대로 보여줄 수 있는 오류."""


@dataclass(frozen=True)
class Stop:
    station: str
    arrive: int  # 운행일 0시부터의 초. 자정 이후는 86400을 넘는다.


@dataclass(frozen=True)
class Run:
    line: str
    train_no: str
    day_kind: str
    stops: tuple[Stop, ...]

    @property
    def terminal(self) -> str:
        return self.stops[-1].station


@dataclass(frozen=True)
class Arrival:
    line: str
    train_no: str
    station: str
    terminal: str
    at: datetime


def clean_name(raw: str) -> str:
    """'하양(대구가톨릭대)' -> '하양', '반월당1' -> '반월당', '대구역' -> '대구'."""
    name = re.sub(r"\(.*?\)|\s", "", raw)
    name = re.sub(r"(행|방면|방향|쪽)$", "", name)
    name = re.sub(r"\d+$", "", name)
    return name[:-1] if name.endswith("역") and len(name) > 1 else name


def _seconds(text: str) -> int:
    h, m, s = map(int, text.split(":"))
    value = h * 3600 + m * 60 + s
    return value + 86400 if value < SERVICE_DAY_START else value


def _load_csv(line: str, filename: str) -> list[Run]:
    text = (ROOT / "data" / filename).read_bytes().decode("cp949")
    header, *rows = csv.reader(text.splitlines())
    runs = []
    for kind in DAY_KINDS:
        day_rows = [r for r in rows if r[0].startswith(kind)]
        if not day_rows:
            raise ValueError(f"{filename}: {kind} 시간표가 없습니다")
        for col in range(3, len(header)):
            if not header[col].strip():
                continue
            times: dict[str, list[int]] = {}
            for row in day_rows:
                if row[col].strip():
                    times.setdefault(clean_name(row[1]), []).append(_seconds(row[col]))
            if len(times) < 2:
                continue
            # 상선 평일 파일은 도착/출발 표기가 뒤바뀌어 있다. 이른 쪽을 도착으로 본다.
            # 방향도 파일 설명 대신 시각 순서로 정한다.
            stops = sorted((Stop(name, min(t)) for name, t in times.items()), key=lambda s: s.arrive)
            runs.append(Run(line, header[col].strip(), kind, tuple(stops)))
    return runs


@lru_cache(maxsize=1)
def _runs() -> tuple[Run, ...]:
    return tuple(run for line, files in LINES.items() for f in files for run in _load_csv(line, f))


@lru_cache(maxsize=1)
def _stations() -> frozenset[str]:
    return frozenset(s.station for run in _runs() for s in run.stops)


@lru_cache(maxsize=8)
def _kr_holidays(year: int):
    return holidays.KR(years=year)


def day_kind(day: date) -> str:
    if day.weekday() == 6 or day in _kr_holidays(day.year):
        return "휴일"
    return "토요일" if day.weekday() == 5 else "평일"


def resolve_station(raw: str) -> str:
    name = clean_name(raw)
    if name in _stations():
        return name
    raise SubwayError(f"'{raw}'은(는) {', '.join(LINES)} 역이 아닙니다. 현재 {', '.join(LINES)}만 지원합니다.")


def display(station: str) -> str:
    return station if station.endswith("역") else station + "역"


def next_arrivals(station: str, now: datetime, toward: str | None = None, limit: int = 3) -> list[Arrival]:
    """station에 앞으로 도착할 열차. toward를 주면 그 역까지 실제로 가는 열차만 고른다."""
    station = resolve_station(station)
    toward = resolve_station(toward) if toward else None
    if toward == station:
        raise SubwayError("출발역과 가려는 역이 같습니다.")
    now = now.astimezone(KST)
    found = []
    for offset in (-1, 0, 1):  # 어제 운행분의 자정 이후 열차와 내일 첫차까지 본다.
        day = now.date() + timedelta(days=offset)
        midnight = datetime(day.year, day.month, day.day, tzinfo=KST)
        kind = day_kind(day)
        for run in _runs():
            if run.day_kind != kind:
                continue
            names = [s.station for s in run.stops]
            if station not in names[:-1]:  # 여기가 종착이면 탈 수 없다.
                continue
            i = names.index(station)
            if toward and toward not in names[i + 1:]:
                continue
            at = midnight + timedelta(seconds=run.stops[i].arrive)
            if at > now:
                found.append(Arrival(run.line, run.train_no, station, run.terminal, at))
    found.sort(key=lambda a: a.at)
    return found[:limit]


def directions(station: str) -> list[str]:
    """이 역에서 갈 수 있는 양 끝 역."""
    station = resolve_station(station)
    ends = []
    for run in _runs():
        names = [s.station for s in run.stops]
        if station in names[:-1] and run.terminal not in ends:
            ends.append(run.terminal)
    # 가장 먼 종착역만 남긴다 (안심행은 하양 방면에 포함된다).
    def passed_by_longer(end: str) -> bool:
        return any(
            station in names and end in names[names.index(station) + 1:-1]
            for names in ([s.station for s in r.stops] for r in _runs())
        )
    return [e for e in ends if not passed_by_longer(e)]


def arrivals_in_direction(station: str, end: str, now: datetime, limit: int = 3) -> list[Arrival]:
    """end 쪽으로 가는 모든 열차. 중간에서 끝나는 열차(안심행 등)도 포함한다."""
    station = resolve_station(station)
    first_stop_after = {
        names[names.index(station) + 1]
        for names in ([s.station for s in r.stops] for r in _runs())
        if station in names and end in names[names.index(station) + 1:]
    }
    if not first_stop_after:
        return []
    return next_arrivals(station, now, first_stop_after.pop(), limit)
