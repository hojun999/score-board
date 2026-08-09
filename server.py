from __future__ import annotations

import csv
import io
import json
import mimetypes
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlparse


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
DEFAULT_DB = ROOT / "data" / "scoreboard.db"
STATUSES = {"준비 중", "진행 중", "종료"}


def db_path() -> Path:
    return Path(os.environ.get("SCOREBOARD_DB", DEFAULT_DB))


def connect() -> sqlite3.Connection:
    connection = sqlite3.connect(db_path(), timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def database():
    connection = connect()
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def init_db() -> None:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                event_date TEXT,
                description TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT '준비 중'
                    CHECK (status IN ('준비 중', '진행 중', '종료')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS teams (
                id INTEGER PRIMARY KEY,
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                name TEXT NOT NULL COLLATE NOCASE,
                color TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                UNIQUE (event_id, name)
            );

            CREATE TABLE IF NOT EXISTS games (
                id INTEGER PRIMARY KEY,
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                name TEXT NOT NULL COLLATE NOCASE,
                sort_order INTEGER NOT NULL,
                UNIQUE (event_id, name)
            );

            CREATE TABLE IF NOT EXISTS rounds (
                id INTEGER PRIMARY KEY,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                round_number INTEGER NOT NULL,
                UNIQUE (game_id, round_number)
            );

            CREATE TABLE IF NOT EXISTS scores (
                id INTEGER PRIMARY KEY,
                round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
                team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                points INTEGER NOT NULL CHECK (typeof(points) = 'integer'),
                updated_at TEXT NOT NULL,
                UNIQUE (round_id, team_id)
            );
            """
        )


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def require_text(value: object, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ApiError(HTTPStatus.BAD_REQUEST, f"{label}을(를) 입력해주세요.")
    return value.strip()


def optional_text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def require_int(value: object, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ApiError(HTTPStatus.BAD_REQUEST, f"{label}은(는) 정수여야 합니다.")
    return value


def fetch_event(db: sqlite3.Connection, event_id: int) -> sqlite3.Row:
    event = db.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
    if event is None:
        raise ApiError(HTTPStatus.NOT_FOUND, "행사를 찾을 수 없습니다.")
    return event


def list_events(db: sqlite3.Connection) -> list[dict]:
    rows = db.execute(
        """
        SELECT e.*,
               (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) AS team_count,
               (SELECT COUNT(*) FROM games g WHERE g.event_id = e.id) AS game_count
        FROM events e
        ORDER BY CASE e.status WHEN '진행 중' THEN 0 WHEN '준비 중' THEN 1 ELSE 2 END,
                 COALESCE(e.event_date, '') DESC, e.id DESC
        """
    ).fetchall()
    return [dict(row) for row in rows]


def event_detail(db: sqlite3.Connection, event_id: int) -> dict:
    event = dict(fetch_event(db, event_id))
    teams = [
        dict(row)
        for row in db.execute(
            "SELECT * FROM teams WHERE event_id = ? ORDER BY sort_order, id", (event_id,)
        )
    ]
    games = []
    for game_row in db.execute(
        "SELECT * FROM games WHERE event_id = ? ORDER BY sort_order, id", (event_id,)
    ):
        game = dict(game_row)
        game["rounds"] = []
        for round_row in db.execute(
            "SELECT id, game_id, round_number FROM rounds WHERE game_id = ? ORDER BY round_number",
            (game["id"],),
        ):
            round_data = dict(round_row)
            score_rows = db.execute(
                "SELECT team_id, points FROM scores WHERE round_id = ?", (round_data["id"],)
            ).fetchall()
            round_data["scores"] = {str(row["team_id"]): row["points"] for row in score_rows}
            game["rounds"].append(round_data)
        games.append(game)
    return {"event": event, "teams": teams, "games": games}


def scoreboard(db: sqlite3.Connection, event_id: int) -> dict:
    detail = event_detail(db, event_id)
    has_scores = db.execute(
        """
        SELECT EXISTS(
            SELECT 1 FROM scores s
            JOIN rounds r ON r.id = s.round_id
            JOIN games g ON g.id = r.game_id
            WHERE g.event_id = ?
        )
        """,
        (event_id,),
    ).fetchone()[0] == 1

    result_teams = []
    for team in detail["teams"]:
        game_scores = []
        final_total = 0
        for game in detail["games"]:
            rounds = []
            game_total = 0
            for round_data in game["rounds"]:
                points = round_data["scores"].get(str(team["id"]), 0)
                rounds.append({"round_number": round_data["round_number"], "points": points})
                game_total += points
            final_total += game_total
            game_scores.append({"game_id": game["id"], "total": game_total, "rounds": rounds})
        result_teams.append({**team, "game_scores": game_scores, "total": final_total, "rank": None})

    result_teams.sort(key=lambda team: (-team["total"], team["sort_order"], team["id"]))
    if has_scores:
        previous_total = None
        for position, team in enumerate(result_teams, start=1):
            if team["total"] != previous_total:
                current_rank = position
                previous_total = team["total"]
            team["rank"] = current_rank

    return {
        "event": detail["event"],
        "games": [{key: game[key] for key in ("id", "name", "sort_order")} for game in detail["games"]],
        "teams": result_teams,
        "has_scores": has_scores,
    }


def create_event(db: sqlite3.Connection, data: dict) -> int:
    name = require_text(data.get("name"), "행사명")
    teams = data.get("teams")
    games = data.get("games")
    if not isinstance(teams, list) or len(teams) < 2:
        raise ApiError(HTTPStatus.BAD_REQUEST, "조를 두 개 이상 등록해주세요.")
    if not isinstance(games, list) or len(games) < 1:
        raise ApiError(HTTPStatus.BAD_REQUEST, "게임을 한 개 이상 등록해주세요.")

    team_names = [require_text(team.get("name") if isinstance(team, dict) else None, "조 이름") for team in teams]
    game_names = [require_text(game.get("name") if isinstance(game, dict) else game, "게임 이름") for game in games]
    if len({name.casefold() for name in team_names}) != len(team_names):
        raise ApiError(HTTPStatus.BAD_REQUEST, "조 이름은 행사 안에서 중복될 수 없습니다.")
    if len({name.casefold() for name in game_names}) != len(game_names):
        raise ApiError(HTTPStatus.BAD_REQUEST, "게임 이름은 행사 안에서 중복될 수 없습니다.")

    timestamp = now()
    cursor = db.execute(
        "INSERT INTO events(name, event_date, description, status, created_at, updated_at) VALUES (?, ?, ?, '준비 중', ?, ?)",
        (name, optional_text(data.get("event_date")) or None, optional_text(data.get("description")), timestamp, timestamp),
    )
    event_id = cursor.lastrowid
    palette = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"]
    for order, (team, team_name) in enumerate(zip(teams, team_names)):
        color = optional_text(team.get("color")) if isinstance(team, dict) else ""
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            color = palette[order % len(palette)]
        db.execute(
            "INSERT INTO teams(event_id, name, color, sort_order) VALUES (?, ?, ?, ?)",
            (event_id, team_name, color, order),
        )
    for order, game_name in enumerate(game_names):
        game_id = db.execute(
            "INSERT INTO games(event_id, name, sort_order) VALUES (?, ?, ?)",
            (event_id, game_name, order),
        ).lastrowid
        db.execute("INSERT INTO rounds(game_id, round_number) VALUES (?, 1)", (game_id,))
    return event_id


def csv_response_data(db: sqlite3.Connection, event_id: int, kind: str) -> tuple[str, bytes]:
    board = scoreboard(db, event_id)
    event_name = board["event"]["name"]
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    if kind == "summary":
        writer.writerow(["순위", "조 이름", *[game["name"] for game in board["games"]], "최종 합계"])
        for team in board["teams"]:
            writer.writerow([
                team["rank"] or "-",
                team["name"],
                *[score["total"] for score in team["game_scores"]],
                team["total"],
            ])
        suffix = "최종결과"
    elif kind == "detail":
        writer.writerow(["행사", "게임", "라운드", "조", "점수"])
        for team in board["teams"]:
            scores_by_game = {score["game_id"]: score for score in team["game_scores"]}
            for game in board["games"]:
                for round_data in scores_by_game[game["id"]]["rounds"]:
                    writer.writerow([event_name, game["name"], round_data["round_number"], team["name"], round_data["points"]])
        suffix = "라운드상세"
    else:
        raise ApiError(HTTPStatus.NOT_FOUND, "내보내기 형식을 찾을 수 없습니다.")
    safe_name = re.sub(r'[\\/:*?"<>|]+', "_", event_name)
    return f"{safe_name}_{suffix}.csv", ("\ufeff" + output.getvalue()).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    server_version = "ScoreBoard/1.0"

    def log_message(self, format: str, *args: object) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")

    def send_json(self, data: object, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "잘못된 요청입니다.") from exc
        if length > 1_000_000:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "요청 데이터가 너무 큽니다.")
        if length == 0:
            return {}
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSON 요청을 확인해주세요.") from exc
        if not isinstance(data, dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "요청 형식이 올바르지 않습니다.")
        return data

    def handle_request(self, method: str) -> None:
        path = unquote(urlparse(self.path).path)
        if not path.startswith("/api/"):
            if method != "GET":
                raise ApiError(HTTPStatus.METHOD_NOT_ALLOWED, "지원하지 않는 요청입니다.")
            self.serve_static(path)
            return

        with database() as db:
            if method == "GET" and path == "/api/events":
                self.send_json({"events": list_events(db)})
                return
            if method == "POST" and path == "/api/events":
                event_id = create_event(db, self.read_json())
                self.send_json({"event_id": event_id}, HTTPStatus.CREATED)
                return

            match = re.fullmatch(r"/api/events/(\d+)", path)
            if match:
                event_id = int(match.group(1))
                if method == "GET":
                    self.send_json(event_detail(db, event_id))
                    return
                if method == "PATCH":
                    data = self.read_json()
                    event = fetch_event(db, event_id)
                    name = require_text(data.get("name", event["name"]), "행사명")
                    status = data.get("status", event["status"])
                    if status not in STATUSES:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "행사 상태가 올바르지 않습니다.")
                    db.execute(
                        "UPDATE events SET name = ?, event_date = ?, description = ?, status = ?, updated_at = ? WHERE id = ?",
                        (
                            name,
                            optional_text(data.get("event_date", event["event_date"])) or None,
                            optional_text(data.get("description", event["description"])),
                            status,
                            now(),
                            event_id,
                        ),
                    )
                    self.send_json({"ok": True})
                    return
                if method == "DELETE":
                    data = self.read_json()
                    event = fetch_event(db, event_id)
                    if data.get("confirm_name") != event["name"]:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "행사명이 일치하지 않습니다.")
                    db.execute("DELETE FROM events WHERE id = ?", (event_id,))
                    self.send_json({"ok": True})
                    return

            match = re.fullmatch(r"/api/events/(\d+)/scoreboard", path)
            if method == "GET" and match:
                self.send_json(scoreboard(db, int(match.group(1))))
                return

            match = re.fullmatch(r"/api/events/(\d+)/export/(summary|detail)\.csv", path)
            if method == "GET" and match:
                filename, body = csv_response_data(db, int(match.group(1)), match.group(2))
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Disposition", f"attachment; filename=scoreboard.csv; filename*=UTF-8''{quote(filename)}")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            match = re.fullmatch(r"/api/events/(\d+)/(teams|games)", path)
            if method == "POST" and match:
                event_id, kind = int(match.group(1)), match.group(2)
                fetch_event(db, event_id)
                data = self.read_json()
                name = require_text(data.get("name"), "이름")
                if kind == "teams":
                    color = optional_text(data.get("color"))
                    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                        raise ApiError(HTTPStatus.BAD_REQUEST, "조 색상을 확인해주세요.")
                    order = db.execute("SELECT COUNT(*) FROM teams WHERE event_id = ?", (event_id,)).fetchone()[0]
                    item_id = db.execute(
                        "INSERT INTO teams(event_id, name, color, sort_order) VALUES (?, ?, ?, ?)",
                        (event_id, name, color, order),
                    ).lastrowid
                else:
                    order = db.execute("SELECT COUNT(*) FROM games WHERE event_id = ?", (event_id,)).fetchone()[0]
                    item_id = db.execute(
                        "INSERT INTO games(event_id, name, sort_order) VALUES (?, ?, ?)",
                        (event_id, name, order),
                    ).lastrowid
                    db.execute("INSERT INTO rounds(game_id, round_number) VALUES (?, 1)", (item_id,))
                db.execute("UPDATE events SET updated_at = ? WHERE id = ?", (now(), event_id))
                self.send_json({"id": item_id}, HTTPStatus.CREATED)
                return

            match = re.fullmatch(r"/api/(teams|games)/(\d+)", path)
            if match:
                kind, item_id = match.group(1), int(match.group(2))
                table = kind
                row = db.execute(f"SELECT * FROM {table} WHERE id = ?", (item_id,)).fetchone()
                if row is None:
                    raise ApiError(HTTPStatus.NOT_FOUND, "항목을 찾을 수 없습니다.")
                if method == "PATCH":
                    data = self.read_json()
                    name = require_text(data.get("name", row["name"]), "이름")
                    if kind == "teams":
                        color = data.get("color", row["color"])
                        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                            raise ApiError(HTTPStatus.BAD_REQUEST, "조 색상을 확인해주세요.")
                        db.execute("UPDATE teams SET name = ?, color = ? WHERE id = ?", (name, color, item_id))
                    else:
                        db.execute("UPDATE games SET name = ? WHERE id = ?", (name, item_id))
                    db.execute("UPDATE events SET updated_at = ? WHERE id = ?", (now(), row["event_id"]))
                    self.send_json({"ok": True})
                    return
                if method == "DELETE":
                    if self.read_json().get("confirm") is not True:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "삭제 확인이 필요합니다.")
                    db.execute(f"DELETE FROM {table} WHERE id = ?", (item_id,))
                    db.execute("UPDATE events SET updated_at = ? WHERE id = ?", (now(), row["event_id"]))
                    self.send_json({"ok": True})
                    return

            match = re.fullmatch(r"/api/events/(\d+)/(teams|games)/reorder", path)
            if method == "POST" and match:
                event_id, kind = int(match.group(1)), match.group(2)
                fetch_event(db, event_id)
                ids = self.read_json().get("ids")
                if not isinstance(ids, list) or any(isinstance(item, bool) or not isinstance(item, int) for item in ids):
                    raise ApiError(HTTPStatus.BAD_REQUEST, "순서 데이터가 올바르지 않습니다.")
                table = kind
                current = [row[0] for row in db.execute(f"SELECT id FROM {table} WHERE event_id = ?", (event_id,))]
                if sorted(ids) != sorted(current):
                    raise ApiError(HTTPStatus.BAD_REQUEST, "모든 항목의 순서가 필요합니다.")
                for order, item_id in enumerate(ids):
                    db.execute(f"UPDATE {table} SET sort_order = ? WHERE id = ?", (order, item_id))
                self.send_json({"ok": True})
                return

            match = re.fullmatch(r"/api/games/(\d+)/rounds", path)
            if method == "POST" and match:
                game_id = int(match.group(1))
                game = db.execute("SELECT * FROM games WHERE id = ?", (game_id,)).fetchone()
                if game is None:
                    raise ApiError(HTTPStatus.NOT_FOUND, "게임을 찾을 수 없습니다.")
                next_number = db.execute(
                    "SELECT COALESCE(MAX(round_number), 0) + 1 FROM rounds WHERE game_id = ?", (game_id,)
                ).fetchone()[0]
                round_id = db.execute(
                    "INSERT INTO rounds(game_id, round_number) VALUES (?, ?)", (game_id, next_number)
                ).lastrowid
                self.send_json({"id": round_id, "round_number": next_number}, HTTPStatus.CREATED)
                return

            match = re.fullmatch(r"/api/rounds/(\d+)", path)
            if method == "DELETE" and match:
                round_id = int(match.group(1))
                round_row = db.execute("SELECT * FROM rounds WHERE id = ?", (round_id,)).fetchone()
                if round_row is None:
                    raise ApiError(HTTPStatus.NOT_FOUND, "라운드를 찾을 수 없습니다.")
                if self.read_json().get("confirm") is not True:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "삭제 확인이 필요합니다.")
                count = db.execute("SELECT COUNT(*) FROM rounds WHERE game_id = ?", (round_row["game_id"],)).fetchone()[0]
                if count <= 1:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "게임에는 최소 한 개의 라운드가 필요합니다.")
                db.execute("DELETE FROM rounds WHERE id = ?", (round_id,))
                db.execute(
                    "UPDATE rounds SET round_number = round_number - 1 WHERE game_id = ? AND round_number > ?",
                    (round_row["game_id"], round_row["round_number"]),
                )
                self.send_json({"ok": True})
                return

            if method == "POST" and path == "/api/scores/change":
                data = self.read_json()
                round_id = require_int(data.get("round_id"), "라운드 ID")
                team_id = require_int(data.get("team_id"), "조 ID")
                mode = data.get("mode")
                if mode not in {"delta", "set", "clear"}:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "점수 변경 방식을 확인해주세요.")
                link = db.execute(
                    """
                    SELECT g.event_id FROM rounds r
                    JOIN games g ON g.id = r.game_id
                    JOIN teams t ON t.event_id = g.event_id
                    WHERE r.id = ? AND t.id = ?
                    """,
                    (round_id, team_id),
                ).fetchone()
                if link is None:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "라운드와 조가 같은 행사에 속하지 않습니다.")
                db.execute("BEGIN IMMEDIATE")
                previous = db.execute(
                    "SELECT points FROM scores WHERE round_id = ? AND team_id = ?", (round_id, team_id)
                ).fetchone()
                existed_before = previous is not None
                old_points = previous["points"] if previous else 0
                if mode == "clear":
                    db.execute("DELETE FROM scores WHERE round_id = ? AND team_id = ?", (round_id, team_id))
                    new_points = 0
                else:
                    value = require_int(data.get("value"), "점수")
                    new_points = old_points + value if mode == "delta" else value
                    db.execute(
                        """
                        INSERT INTO scores(round_id, team_id, points, updated_at) VALUES (?, ?, ?, ?)
                        ON CONFLICT(round_id, team_id) DO UPDATE SET points = excluded.points, updated_at = excluded.updated_at
                        """,
                        (round_id, team_id, new_points, now()),
                    )
                db.execute("UPDATE events SET updated_at = ? WHERE id = ?", (now(), link["event_id"]))
                self.send_json({"old_points": old_points, "new_points": new_points, "existed_before": existed_before})
                return

        raise ApiError(HTTPStatus.NOT_FOUND, "요청한 기능을 찾을 수 없습니다.")

    def serve_static(self, path: str) -> None:
        relative = "index.html" if path == "/" else path.lstrip("/")
        target = (STATIC_DIR / relative).resolve()
        if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
            raise ApiError(HTTPStatus.FORBIDDEN, "접근할 수 없는 경로입니다.")
        if not target.is_file():
            if "." not in Path(relative).name:
                target = STATIC_DIR / "index.html"
            else:
                raise ApiError(HTTPStatus.NOT_FOUND, "파일을 찾을 수 없습니다.")
        body = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if content_type.startswith("text/") or content_type in {"application/javascript", "application/json"}:
            content_type += "; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self.dispatch("GET")

    def do_POST(self) -> None:
        self.dispatch("POST")

    def do_PATCH(self) -> None:
        self.dispatch("PATCH")

    def do_DELETE(self) -> None:
        self.dispatch("DELETE")

    def dispatch(self, method: str) -> None:
        try:
            self.handle_request(method)
        except ApiError as error:
            self.send_json({"error": error.message}, error.status)
        except sqlite3.IntegrityError as error:
            message = "같은 이름이 이미 사용 중입니다." if "UNIQUE" in str(error) else "데이터 제약 조건을 확인해주세요."
            self.send_json({"error": message}, HTTPStatus.CONFLICT)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            print(f"서버 오류: {error}")
            self.send_json({"error": "서버에서 요청을 처리하지 못했습니다."}, HTTPStatus.INTERNAL_SERVER_ERROR)


def main() -> None:
    init_db()
    server = ThreadingHTTPServer(("localhost", 8000), Handler)
    print("점수 현황판 서버가 실행되었습니다: http://localhost:8000")
    print("종료하려면 Ctrl+C를 누르세요.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n서버를 종료합니다.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
