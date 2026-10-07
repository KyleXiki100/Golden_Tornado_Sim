import copy
import random
import unittest
from unittest.mock import patch

import app as simulator
from game_logic import choose_tornado_tiles, validate_tower_multiplier


class TornadoGridTests(unittest.TestCase):
    def test_grid_contains_100_tiles_and_all_five_shapes(self):
        tiles = choose_tornado_tiles(random.Random(7))
        self.assertEqual(100, len(tiles))
        self.assertEqual({"LIGHTNING", "WIND", "CLOUDS", "RAIN", "TORNADO"}, {tile["icon"] for tile in tiles})
        self.assertTrue(all(1 <= tile["multiplier"] <= 50 for tile in tiles))
        self.assertGreater(len({tile["multiplier"] for tile in tiles}), 1)

    def test_forced_values_respect_new_tornado_range(self):
        for value in (1, 37, 50):
            self.assertEqual(value, validate_tower_multiplier("TORNADO", value))
        for value in (0, 51, 75, 100):
            with self.assertRaises(ValueError):
                validate_tower_multiplier("TORNADO", value)
        self.assertEqual(500, validate_tower_multiplier("GOLDEN_TORNADO", 500))


class TornadoFeatureTests(unittest.TestCase):
    def setUp(self):
        self.saved_state = copy.deepcopy(simulator.state)
        self.saved_control = dict(simulator.control)
        simulator.round_cancel_event.clear()
        simulator.control.update(autoplay=False, player_mode=False)
        self.snapshots = []
        self.state_patcher = patch.object(simulator, "publish_state", side_effect=self.capture_state)
        self.state_patcher.start()
        self.event_patcher = patch.object(simulator, "publish_event")
        self.events = self.event_patcher.start()

    def tearDown(self):
        self.state_patcher.stop()
        self.event_patcher.stop()
        simulator.state.clear()
        simulator.state.update(self.saved_state)
        simulator.control.update(self.saved_control)
        simulator.tornado_pending_tiles = None
        simulator.tornado_pending_choice = None
        simulator.round_cancel_event.clear()

    def capture_state(self, **kwargs):
        snapshot = simulator.browser_snapshot()
        self.snapshots.append(copy.deepcopy(snapshot))
        return snapshot

    def test_reveal_scramble_pick_and_result_are_server_authoritative(self):
        def on_wait(seconds):
            phase = simulator.state["tornado_phase"]
            if phase in ("INTRO", "REVEAL", "SCRAMBLING"):
                self.assertFalse(simulator.accept_tornado_pick(42, simulator.state["tornado_round_id"]))

        original_capture = self.capture_state

        def on_state(**kwargs):
            snapshot = original_capture(**kwargs)
            if snapshot["tornado_phase"] == "CHOOSE":
                token = snapshot["tornado_round_id"]
                self.assertFalse(simulator.accept_tornado_pick(42, "stale-round"))
                for invalid in (-1, 100, 1.5, True, None, "42"):
                    self.assertFalse(simulator.accept_tornado_pick(invalid, token))
                self.assertTrue(simulator.accept_tornado_pick(42, token))
                self.assertFalse(simulator.accept_tornado_pick(43, token))
            return snapshot

        with patch.object(simulator, "publish_state", side_effect=on_state), patch.object(simulator, "wait_for_round", side_effect=on_wait):
            multiplier = simulator.run_tornado_feature(1, 1, None)
        phases = [snapshot["tornado_phase"] for snapshot in self.snapshots]
        self.assertEqual(["INTRO", "REVEAL", "SCRAMBLING", "CHOOSE", "RESULT"], phases)
        reveal = self.snapshots[1]["tornado_tiles"]
        result = self.snapshots[-1]["tornado_tiles"]
        self.assertCountEqual(reveal, result)
        self.assertNotEqual(reveal, result)
        self.assertEqual(result[42]["multiplier"], multiplier)
        self.assertEqual(multiplier, simulator.state["tower_multiplier"])
        for snapshot in self.snapshots[:1] + self.snapshots[2:4]:
            self.assertTrue(all(tile["multiplier"] is None for tile in snapshot["tornado_tiles"]))
            self.assertTrue(all(tile["multiplier"] is None for tile in snapshot["wire_payload"]["TornadoTiles"]))
        self.assertFalse(simulator.state["tornado_selection_open"])
        self.assertIsNone(simulator.tornado_pending_tiles)

    def test_autoplay_and_forced_multiplier(self):
        simulator.control["autoplay"] = True
        with patch.object(simulator, "wait_for_round"):
            self.assertEqual(37, simulator.run_tornado_feature(1, 0.35, 37))
        self.assertTrue(all(tile["multiplier"] == 37 for tile in simulator.state["tornado_tiles"]))
        self.assertIsNotNone(simulator.state["tornado_choice"])

    def test_timeout_automatically_picks_a_tile(self):
        with patch.object(simulator, "wait_for_round"), patch.object(simulator.time, "monotonic", side_effect=[0, 21]):
            multiplier = simulator.run_tornado_feature(1, 1, None)
        choice = simulator.state["tornado_choice"]
        self.assertEqual(simulator.state["tornado_tiles"][choice]["multiplier"], multiplier)

    def test_cancelled_round_cleans_up_selection(self):
        def cancel_at_choose(**kwargs):
            snapshot = self.capture_state(**kwargs)
            if snapshot["tornado_phase"] == "CHOOSE":
                simulator.round_cancel_event.set()
            return snapshot

        with patch.object(simulator, "publish_state", side_effect=cancel_at_choose), patch.object(simulator, "wait_for_round"):
            simulator._round_worker({"forced_segment": "TORNADO"})
        self.assertEqual("PAUSED", simulator.state["game_state"])
        self.assertFalse(simulator.state["tornado_selection_open"])
        self.assertIsNone(simulator.tornado_pending_tiles)
        self.assertFalse(simulator.control["busy"])

    def test_wind_covers_every_outcome_in_the_following_round_without_a_respin(self):
        simulator.control["autoplay"] = True
        simulator.state["wind_distributed_bets"] = {}
        with patch.object(simulator, "wait_for_round"):
            simulator._round_worker({"forced_segment": "WIND", "bets": {"WIND": 3}})
        self.assertEqual("ROUND_COMPLETE", simulator.state["game_state"])
        self.assertIsNone(simulator.state["final_result"])
        self.assertEqual(0, simulator.state["settlement"]["total_return"])
        self.assertTrue(all(amount == 3 for amount in simulator.state["wind_distributed_bets"].values()))
        self.assertNotIn("BONUS_RESPIN", [snapshot["game_state"] for snapshot in self.snapshots])

        with patch.object(simulator, "wait_for_round"):
            simulator._round_worker({"forced_segment": "WIND", "bets": {"WIND": 2}})
        self.assertTrue(all(amount == 5 for amount in simulator.state["wind_distributed_bets"].values()))

        with patch.object(simulator, "wait_for_round"):
            simulator._round_worker({"forced_segment": "TORNADO", "forced_bonus_multiplier": 37, "bets": {"TORNADO": 2}})
        self.assertEqual("RESULT", simulator.state["tornado_phase"])
        self.assertEqual(37 * 7, simulator.state["settlement"]["total_return"])
        self.assertEqual({}, simulator.state["wind_distributed_bets"])
        self.assertNotIn("tower_start", [call.args[0] for call in self.events.call_args_list])

    def test_invalid_forced_multiplier_is_rejected_before_round_starts(self):
        with patch.object(simulator.threading, "Thread") as thread:
            response = simulator.app.test_client().post("/api/spin", json={"forced_segment": "TORNADO", "forced_bonus_multiplier": 75})
        self.assertEqual(400, response.status_code)
        thread.assert_not_called()

    def test_page_renders_100_tiles_and_five_weather_symbols(self):
        response = simulator.app.test_client().get("/")
        self.assertEqual(200, response.status_code)
        html = response.get_data(as_text=True)
        self.assertEqual(100, html.count('class="tornado-tile"'))
        self.assertEqual(5, html.count('<symbol id="weather-'))
        self.assertIn("MAX 50X", html)

    def test_http_and_tcp_pick_routes(self):
        simulator.state.update(tornado_selection_open=True, tornado_phase="CHOOSE", tornado_round_id="1-20", active_bonus="TORNADO", game_state="BONUS_ACTIVE")
        simulator.tornado_pending_tiles = choose_tornado_tiles()
        simulator.tornado_pending_choice = None
        client = simulator.app.test_client()
        self.assertEqual(409, client.post("/api/tornado_pick", json={"tile": 5, "round_id": "old"}).status_code)
        self.assertEqual(202, client.post("/api/tornado_pick", json={"tile": 5, "round_id": "1-20"}).status_code)
        ack = simulator.handle_tcp_command({"cmd": "tornado_pick", "tile": 6, "round_id": "1-20"})
        self.assertFalse(ack["Accepted"])
        simulator.tornado_pending_choice = None
        self.assertTrue(simulator.handle_tcp_command({"cmd": "tornado_pick", "tile": 6, "round_id": "1-20"})["Accepted"])


if __name__ == "__main__":
    unittest.main()
