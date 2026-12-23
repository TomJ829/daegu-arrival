"""SQLite 저장소: 알림, 자주 쓰는 정류소."""
import json
import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS favorites (
    chat_id INTEGER, route_no TEXT, stop_id TEXT, stop_name TEXT, PRIMARY KEY (chat_id, route_no));
CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, kind TEXT, target TEXT,
    label TEXT, data TEXT, pending TEXT, created_at REAL, UNIQUE (chat_id, kind, target));
"""


class Store:
    def __init__(self, path: Path | str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

    def _write(self, sql: str, args=()) -> sqlite3.Cursor:
        with self.db:
            return self.db.execute(sql, args)

    # 자주 쓰는 정류소
    def save_favorite(self, chat_id: int, route_no: str, stop_id: str, stop_name: str) -> None:
        self._write("INSERT OR REPLACE INTO favorites VALUES (?,?,?,?)", (chat_id, route_no, stop_id, stop_name))

    def favorite(self, chat_id: int, route_no: str) -> dict | None:
        row = self.db.execute("SELECT stop_id, stop_name FROM favorites WHERE chat_id=? AND route_no=?",
                              (chat_id, route_no)).fetchone()
        return dict(row) if row else None

    # 알림
    def add_alert(self, chat_id: int, kind: str, target: str, label: str, data: dict,
                  pending: list[int], created_at: float) -> int:
        """같은 대상의 알림이 이미 있으면 새 것으로 바꾼다."""
        with self.db:
            self.db.execute("DELETE FROM alerts WHERE chat_id=? AND kind=? AND target=?", (chat_id, kind, target))
            return self.db.execute(
                "INSERT INTO alerts (chat_id, kind, target, label, data, pending, created_at) VALUES (?,?,?,?,?,?,?)",
                (chat_id, kind, target, label, json.dumps(data), json.dumps(pending), created_at)).lastrowid

    def alerts(self, chat_id: int | None = None) -> list[dict]:
        sql, args = "SELECT * FROM alerts", ()
        if chat_id is not None:
            sql, args = sql + " WHERE chat_id=?", (chat_id,)
        return [{**dict(r), "data": json.loads(r["data"]), "pending": json.loads(r["pending"])}
                for r in self.db.execute(sql + " ORDER BY id", args)]

    def update_alert(self, alert_id: int, data: dict, pending: list[int]) -> None:
        self._write("UPDATE alerts SET data=?, pending=? WHERE id=?", (json.dumps(data), json.dumps(pending), alert_id))

    def alert_exists(self, alert_id: int) -> bool:
        return self.db.execute("SELECT 1 FROM alerts WHERE id=?", (alert_id,)).fetchone() is not None

    def delete_alert(self, alert_id: int) -> None:
        self._write("DELETE FROM alerts WHERE id=?", (alert_id,))

    def cancel_alerts(self, chat_id: int, alert_id: int | None = None) -> int:
        """chat_id 조건을 항상 걸어 다른 사람의 알림은 지울 수 없게 한다."""
        if alert_id is None:
            return self._write("DELETE FROM alerts WHERE chat_id=?", (chat_id,)).rowcount
        return self._write("DELETE FROM alerts WHERE chat_id=? AND id=?", (chat_id, alert_id)).rowcount
