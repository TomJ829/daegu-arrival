// 지난 알림 기록을 화면에 맞게 바꾸는 계산만 둔다.
import { kstDate, kstTime } from "./lib/subway.js";

/** 다시 예약할 때 보낼 값. 여정이면 null */
export function rideOf({ kind, target, label, data }) {
  if (kind === "subway") {
    const [station, line, toward] = target.split(":");
    return { kind, station, line, to: toward };
  }
  const suffix = ` ${data.route_no}번`;
  if (kind !== "bus" || !data.stop_id || !label.endsWith(suffix)) return null;
  return { kind, stop_id: data.stop_id, stop_name: label.slice(0, -suffix.length), route_no: data.route_no, direction: data.direction ?? "" };
}

export function statusOf({ status, kind }) {
  if (!status) return "알리는 중";
  return { done: kind === "trip" ? "여정 마침" : "도착함", cancelled: "취소함", lost: "버스 조회 안 됨" }[status];
}

export const timeText = ({ created_at, at, status }) => `${kstTime(Date.parse(created_at))}에 설정${at ? ` · ${kstTime(Date.parse(at))} 도착${status === "done" ? "" : " 예정"}` : ""}`;

export function dayText(time, now) {
  const date = kstDate(time), days = (Date.parse(kstDate(now)) - Date.parse(date)) / 86_400_000;
  return days === 0 ? "오늘" : days === 1 ? "어제" : `${+date.slice(5, 7)}월 ${+date.slice(8)}일 (${"일월화수목금토"[new Date(date).getUTCDay()]})`;
}

/** 설정한 날짜별로 묶는다. 이미 최신순으로 온다. */
export const byDay = (rows, now) => [...rows.reduce((days, row) => {
  const day = dayText(Date.parse(row.created_at), now);
  return days.set(day, [...(days.get(day) ?? []), row]);
}, new Map())];
