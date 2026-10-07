import unittest
import json
import copy
from html.parser import HTMLParser
from unittest.mock import patch, Mock

import app as simulator
from app import app


class PageElements(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = []
        self.scripts = []
        self.styles = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.append(attrs["id"])
        if tag == "script" and "src" in attrs:
            self.scripts.append(attrs["src"])
        if tag == "link" and attrs.get("rel") == "stylesheet":
            self.styles.append(attrs["href"])


class BackendTabTests(unittest.TestCase):
    def test_backend_view_is_separate_and_assets_are_served(self):
        client = app.test_client()
        response = client.get("/")
        self.assertEqual(response.status_code, 200)
        page = response.get_data(as_text=True)
        self.assertIn('data-view="backend"', page)
        self.assertIn('id="backendPanel" hidden', page)
        self.assertIn('id="backendUserKey" type="password"', page)
        elements = PageElements()
        elements.feed(page)
        self.assertEqual(len(elements.ids), len(set(elements.ids)))
        for asset in elements.scripts + elements.styles:
            with client.get(asset) as asset_response:
                self.assertEqual(asset_response.status_code, 200, asset)
        self.assertLess(
            elements.scripts.index("/static/js/socket.io-client.bundle.js"),
            elements.scripts.index("/static/js/backend-game.js"),
        )
        self.assertLess(
            elements.scripts.index("/static/js/backend-game.js"),
            elements.scripts.index("/static/js/app.js"),
        )


class BackendControlsTests(unittest.TestCase):
    def test_normal_round_uses_the_same_full_sequence_without_a_forced_landing(self):
        with patch.object(simulator, "start_round", return_value=True) as start:
            response = app.test_client().post("/api/backend_round", json={})
        self.assertEqual(response.status_code, 202)
        self.assertIsNone(start.call_args.args[0]["forced_segment"])
        self.assertTrue(start.call_args.args[0]["full_sequence"])
        self.assertTrue(start.call_args.args[0]["backend_source"])

    def test_normal_and_forced_rounds_broadcast_all_states_without_local_bonus_math(self):
        for forced in (None, "GOLDEN_TORNADO"):
            with self.subTest(forced=forced):
                snapshots = []
                def capture(**kwargs):
                    snapshot = simulator.browser_snapshot()
                    snapshots.append(snapshot)
                    return snapshot
                with patch.object(simulator, "state", copy.deepcopy(simulator.state)), patch.dict(simulator.control, {"player_mode": False, "autoplay": False}):
                    with patch.object(simulator, "publish_state", side_effect=capture), patch.object(simulator, "publish_event") as event, patch.object(simulator, "wait_for_round") as wait, patch.object(simulator, "choose_base_result", return_value=("GOLDEN_TORNADO", 12)), patch.object(simulator, "run_tower_feature") as local_bonus, patch.object(simulator, "settle_bets") as local_settlement:
                        simulator._round_worker({"backend_source": True, "full_sequence": True, "forced_segment": forced})
                    local_bonus.assert_not_called()
                    local_settlement.assert_not_called()
                    phases = [snapshot["game_state"] for index, snapshot in enumerate(snapshots) if index == 0 or snapshot["game_state"] != snapshots[index - 1]["game_state"]]
                    self.assertEqual(phases, ["ROUND_START", "BETTING_OPEN", "BETTING_CLOSED", "WHEEL_SPINNING", "BASE_RESULT", "BONUS_ACTIVE", "PAYOUT", "ROUND_COMPLETE"])
                    self.assertIn(unittest.mock.call(15.0), wait.call_args_list)
                    self.assertTrue(all(snapshot["round_started_at"] == snapshots[0]["round_started_at"] for snapshot in snapshots))
                    self.assertTrue(all(snapshot["calculation_source"] == "BACKV2" for snapshot in snapshots))
                    self.assertTrue(all(snapshot["tower_multiplier"] is None and snapshot["settlement"] is None for snapshot in snapshots))
                    tower_event = next(call.args[1] for call in event.call_args_list if call.args[0] == "tower_start")
                    self.assertNotIn("TargetMultiplier", tower_event)

    def test_forced_round_has_a_full_window_and_no_forced_award(self):
        with patch.object(simulator, "start_round", return_value=True) as start:
            response = app.test_client().post("/api/backend_round", json={"forced_segment": "GOLDEN_TORNADO"})
        self.assertEqual(response.status_code, 202)
        self.assertEqual(start.call_args.args[0], {
            "forced_segment": "GOLDEN_TORNADO", "full_sequence": True,
            "backend_source": True, "speed": 0.65,
        })

    def test_unsupported_forcing_and_multiplier_overrides_are_rejected(self):
        for body in [{"forced_segment": "STORM"}, {"forced_segment": "GOLDEN_TORNADO", "forced_bonus_multiplier": 100}, {"forced_segment": "1X", "bets": {"1X": 10}}]:
            with patch.object(simulator, "start_round") as start:
                response = app.test_client().post("/api/backend_round", json=body)
            self.assertEqual(response.status_code, 400)
            start.assert_not_called()

    def test_source_requires_tcp_clients_and_no_automatic_mode(self):
        for extra in [{"busy": True}, {"autoplay": True}, {"player_mode": True}]:
            with patch.dict(simulator.control, {"busy": False, "autoplay": False, "player_mode": False, **extra}):
                with patch.object(simulator.tcp_server, "status", return_value={"running": True, "enabled": True, "clients": 1}):
                    response = app.test_client().post("/api/backend_round", json={"forced_segment": "1X"})
            self.assertEqual(response.status_code, 409)
        with patch.dict(simulator.control, {"busy": False, "autoplay": False, "player_mode": False}):
            response = app.test_client().post("/api/backend_round", json={"forced_segment": "1X"})
        self.assertEqual(response.status_code, 409)

    def test_stop_auto_does_not_cancel_an_active_round(self):
        with patch.dict(simulator.control, {"busy": True, "autoplay": True, "player_mode": True}):
            with patch.object(simulator.round_cancel_event, "set") as cancel:
                response = app.test_client().post("/api/backend_round", json={"action": "stop_auto"})
                self.assertEqual(response.status_code, 200)
                self.assertTrue(simulator.control["busy"])
                self.assertFalse(simulator.control["autoplay"])
                self.assertFalse(simulator.control["player_mode"])
                cancel.assert_not_called()

    def test_proxy_forwards_the_session_but_does_not_echo_the_key(self):
        upstream = Mock()
        upstream.__enter__ = Mock(return_value=upstream)
        upstream.__exit__ = Mock(return_value=False)
        upstream.read.return_value = b'{"balance": 900}'
        with patch.object(simulator, "urlopen", return_value=upstream) as send:
            response = app.test_client().post("/api/backv2/bet", json={
                "backv2_url": "http://127.0.0.1:14205", "user_key": "test-session",
                "table_id": "567", "id": "test-bet", "positions": {"GOLDEN_TORNADO": 10},
            })
        body = json.loads(send.call_args.args[0].data)
        self.assertEqual(body["userKey"], "test-session")
        self.assertEqual(body["betDetails"], {"positions": {"GOLDEN_TORNADO": 10}})
        self.assertTrue(response.json["accepted"])
        self.assertNotIn("userKey", response.json["request"])

    def test_non_finite_stakes_never_reach_the_backend(self):
        for amount in ["NaN", "Infinity", "-Infinity"]:
            with patch.object(simulator, "urlopen") as send:
                response = app.test_client().post("/api/backv2/bet", json={"user_key": "test-session", "positions": {"1X": amount}})
            self.assertEqual(response.status_code, 400)
            send.assert_not_called()


if __name__ == "__main__":
    unittest.main()
