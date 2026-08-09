import json
import os
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

import server


class ScoreBoardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        os.environ["SCOREBOARD_DB"] = os.path.join(cls.temp_dir.name, "test.db")
        server.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base_url = f"http://127.0.0.1:{cls.httpd.server_port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2)
        cls.temp_dir.cleanup()
        os.environ.pop("SCOREBOARD_DB", None)

    def request(self, path, method="GET", body=None, raw=False):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        request = Request(
            self.base_url + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"} if data else {},
        )
        with urlopen(request) as response:
            content = response.read()
            return content if raw else json.loads(content.decode("utf-8"))

    def create_event(self):
        result = self.request(
            "/api/events",
            "POST",
            {
                "name": f"통합 테스트 행사 {self.id()}",
                "event_date": "2026-08-09",
                "description": "점수 계산 테스트",
                "teams": [
                    {"name": "파랑조", "color": "#2563eb", "members": "김하늘, 이바다"},
                    {"name": "빨강조", "color": "#dc2626", "members": ["박노을"]},
                    {"name": "초록조", "color": "#16a34a"},
                ],
                "games": ["몸으로 말해요", "이어달리기"],
            },
        )
        return result["event_id"]

    def test_full_scoring_flow_and_competition_ranking(self):
        event_id = self.create_event()
        detail = self.request(f"/api/events/{event_id}")
        self.assertEqual(len(detail["teams"]), 3)
        self.assertEqual([len(game["rounds"]) for game in detail["games"]], [1, 1])

        round_id = detail["games"][0]["rounds"][0]["id"]
        for team, points in zip(detail["teams"], [100, 100, 50]):
            result = self.request(
                "/api/scores/change",
                "POST",
                {"round_id": round_id, "team_id": team["id"], "mode": "delta", "value": points},
            )
            self.assertEqual(result["new_points"], points)

        board = self.request(f"/api/events/{event_id}/scoreboard")
        self.assertTrue(board["has_scores"])
        self.assertEqual([team["rank"] for team in board["teams"]], [1, 1, 3])
        self.assertEqual([team["total"] for team in board["teams"]], [100, 100, 50])

        first_team = detail["teams"][0]
        incremented = self.request(
            "/api/scores/change",
            "POST",
            {"round_id": round_id, "team_id": first_team["id"], "mode": "delta", "value": -50},
        )
        self.assertEqual((incremented["old_points"], incremented["new_points"]), (100, 50))

    def test_round_lifecycle_csv_and_validation(self):
        event_id = self.create_event()
        detail = self.request(f"/api/events/{event_id}")
        game_id = detail["games"][0]["id"]
        added = self.request(f"/api/games/{game_id}/rounds", "POST", {})
        self.assertEqual(added["round_number"], 2)

        self.request(f"/api/rounds/{detail['games'][0]['rounds'][0]['id']}", "DELETE", {"confirm": True})
        after_delete = self.request(f"/api/events/{event_id}")
        self.assertEqual(after_delete["games"][0]["rounds"][0]["round_number"], 1)

        csv_data = self.request(f"/api/events/{event_id}/export/summary.csv", raw=True)
        self.assertTrue(csv_data.startswith(b"\xef\xbb\xbf"))
        self.assertIn("최종 합계".encode(), csv_data)

        with self.assertRaises(HTTPError) as error:
            self.request(f"/api/events/{event_id}", "DELETE", {"confirm_name": "다른 행사명"})
        self.assertEqual(error.exception.code, 400)

    def test_members_are_stored_edited_and_exported(self):
        event_id = self.create_event()
        detail = self.request(f"/api/events/{event_id}")
        blue, red, green = detail["teams"]
        self.assertEqual([member["name"] for member in blue["members"]], ["김하늘", "이바다"])
        self.assertEqual([member["name"] for member in red["members"]], ["박노을"])
        self.assertEqual(green["members"], [])

        listed = next(event for event in self.request("/api/events")["events"] if event["id"] == event_id)
        self.assertEqual(listed["member_count"], 3)

        # 저장은 교체 방식이다. 빈 칸과 앞뒤 공백은 버리고 남은 이름만 순서대로 남는다.
        self.request(f"/api/teams/{blue['id']}", "PATCH", {"members": " 최별 ,, 정구름 "})
        refreshed = self.request(f"/api/events/{event_id}")["teams"][0]
        self.assertEqual([member["name"] for member in refreshed["members"]], ["최별", "정구름"])

        board = self.request(f"/api/events/{event_id}/scoreboard")
        self.assertIn("members", board["teams"][0])

        summary = self.request(f"/api/events/{event_id}/export/summary.csv", raw=True).decode("utf-8-sig")
        self.assertIn("조원", summary.splitlines()[0])
        self.assertIn("최별, 정구름", summary)

        added = self.request(
            f"/api/events/{event_id}/teams",
            "POST",
            {"name": "노랑조", "color": "#ca8a04", "members": "한바람"},
        )
        self.assertTrue(added["id"])

        with self.assertRaises(HTTPError) as error:
            self.request(f"/api/teams/{blue['id']}", "PATCH", {"members": "같은이름, 같은이름"})
        self.assertEqual(error.exception.code, 400)

    def test_resetting_scores_keeps_teams_games_and_rounds(self):
        event_id = self.create_event()
        detail = self.request(f"/api/events/{event_id}")
        for game in detail["games"]:
            for team in detail["teams"]:
                self.request(
                    "/api/scores/change",
                    "POST",
                    {"round_id": game["rounds"][0]["id"], "team_id": team["id"], "mode": "set", "value": 100},
                )
        self.assertTrue(self.request(f"/api/events/{event_id}/scoreboard")["has_scores"])

        with self.assertRaises(HTTPError) as error:
            self.request(f"/api/events/{event_id}/scores/reset", "POST", {})
        self.assertEqual(error.exception.code, 400)

        result = self.request(f"/api/events/{event_id}/scores/reset", "POST", {"confirm": True})
        self.assertEqual(result["deleted"], 6)

        board = self.request(f"/api/events/{event_id}/scoreboard")
        self.assertFalse(board["has_scores"])
        self.assertEqual([team["total"] for team in board["teams"]], [0, 0, 0])
        self.assertEqual([team["rank"] for team in board["teams"]], [None, None, None])

        # 구성은 그대로 남아 곧바로 다시 채점할 수 있어야 한다.
        after = self.request(f"/api/events/{event_id}")
        self.assertEqual(len(after["teams"]), 3)
        self.assertEqual([len(game["rounds"]) for game in after["games"]], [1, 1])
        self.assertEqual(self.request(f"/api/events/{event_id}/scores/reset", "POST", {"confirm": True})["deleted"], 0)

    def test_deleting_a_team_removes_its_members(self):
        event_id = self.create_event()
        team = self.request(f"/api/events/{event_id}")["teams"][0]
        self.request(f"/api/teams/{team['id']}", "DELETE", {"confirm": True})
        remaining = self.request(f"/api/events/{event_id}")["teams"]
        self.assertNotIn(team["id"], [item["id"] for item in remaining])

        with server.database() as db:
            orphans = db.execute(
                "SELECT COUNT(*) FROM members WHERE team_id = ?", (team["id"],)
            ).fetchone()[0]
        self.assertEqual(orphans, 0)

    def test_assets_outside_static_are_served_but_traversal_is_blocked(self):
        # 마스코트 파일명은 한글이라 URL 인코딩을 거쳐도 그대로 찾아야 한다.
        assets = ["/font/MainFont.ttf", "/font/SubFont.ttf", "/Image/" + quote("마스코트1.png")]
        for path in assets:
            with self.subTest(path=path):
                self.assertTrue(self.request(path, raw=True))

        with self.assertRaises(HTTPError) as error:
            self.request("/font/../server.py", raw=True)
        self.assertIn(error.exception.code, (403, 404))

    def test_rapid_score_clicks_are_not_lost(self):
        event_id = self.create_event()
        detail = self.request(f"/api/events/{event_id}")
        round_id = detail["games"][0]["rounds"][0]["id"]
        team_id = detail["teams"][0]["id"]

        def add_fifty(_):
            return self.request(
                "/api/scores/change",
                "POST",
                {"round_id": round_id, "team_id": team_id, "mode": "delta", "value": 50},
            )

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(add_fifty, range(20)))

        board = self.request(f"/api/events/{event_id}/scoreboard")
        scored_team = next(team for team in board["teams"] if team["id"] == team_id)
        self.assertEqual(scored_team["total"], 1000)


if __name__ == "__main__":
    unittest.main()
