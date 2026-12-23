from datetime import datetime

import pytest

import subway
from config import KST


def at(*args):
    return datetime(*args, tzinfo=KST)


def hms(arrivals):
    return [a.at.strftime("%H:%M:%S") for a in arrivals]


WED = (2026, 12, 23)


def test_both_directions_at_daegu_station():
    now = at(*WED, 5, 0)
    # 원본 CSV의 대구역 첫 도착 시각
    assert subway.arrivals_in_direction("대구역", "하양", now)[0].at == at(*WED, 5, 41, 5)
    assert subway.next_arrivals("대구역", now, "설화명곡")[0].at == at(*WED, 5, 44, 0)
    assert set(subway.directions("대구역")) == {"하양", "설화명곡"}


def test_hayang_excludes_trains_ending_at_ansim():
    now = at(*WED, 12, 0)
    assert {a.terminal for a in subway.next_arrivals("대구역", now, "하양행", 50)} == {"하양"}
    assert {"안심", "하양"} <= {a.terminal for a in subway.arrivals_in_direction("대구역", "하양", now, 50)}


@pytest.mark.parametrize("day,kind", [
    ((2026, 12, 23), "평일"), ((2026, 12, 26), "토요일"), ((2026, 12, 27), "휴일"),
    ((2026, 12, 25), "휴일"), ((2026, 9, 26), "휴일"),  # 성탄절, 토요일과 겹친 추석 연휴
])
def test_day_kind(day, kind):
    assert subway.day_kind(datetime(*day).date()) == kind


def test_after_midnight_uses_previous_service_day():
    # 일요일 0시 이후의 열차는 토요일 운행분이다.
    late = [(r, s) for r in subway._runs() if r.day_kind == "토요일" for s in r.stops[:-1] if s.arrive > 86400]
    run, stop = late[0]
    found = subway.next_arrivals(stop.station, at(2026, 12, 27, 0, 0), run.terminal)[0]
    assert found.at.date().isoformat() == "2026-12-27" and found.at.hour == 0
    assert found.train_no in {r.train_no for r, _ in late}


def test_after_last_train_returns_next_morning():
    found = subway.next_arrivals("대구역", at(*WED, 23, 59), "하양")[0]
    assert found.at.date().isoformat() == "2026-12-24" and found.at.hour >= 5


def test_every_run_moves_between_neighbours_in_plausible_time():
    for run in subway._runs():
        gaps = [b.arrive - a.arrive for a, b in zip(run.stops, run.stops[1:])]
        assert all(30 <= g <= 400 for g in gaps), run.train_no


@pytest.mark.parametrize("raw", ["대구", "대구역", " 대구역 "])
def test_station_names(raw):
    assert subway.resolve_station(raw) == "대구"


def test_other_names():
    assert subway.resolve_station("동대구역") == "동대구"
    assert subway.resolve_station("반월당") == "반월당"
    assert subway.resolve_station("하양(대구가톨릭대)") == "하양"
    for bad in ("서울역", "역", ""):
        with pytest.raises(subway.SubwayError):
            subway.resolve_station(bad)


def test_same_station_is_an_error():
    with pytest.raises(subway.SubwayError):
        subway.next_arrivals("대구역", at(*WED, 12, 0), "대구")


def test_terminal_station_has_one_direction():
    assert subway.directions("하양") == ["설화명곡"]
    assert subway.directions("설화명곡") == ["하양"]
