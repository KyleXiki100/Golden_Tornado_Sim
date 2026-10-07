import copy
import math
import unittest
from unittest.mock import patch

import app as simulator
from crash_game import CrashRound
from game_logic import settle_bets


class CrashRoundTests(unittest.TestCase):
    def test_target_stays_hidden_until_crash(self):
        game = CrashRound("round-1", 10)
        self.assertEqual("INTRO", game.snapshot()["phase"])
        self.assertIsNone(game.snapshot()["crash_point"])
        game.launch(100)
        game.advance(102)
        self.assertEqual("RUNNING", game.phase)
        self.assertGreater(game.multiplier, 1)
        self.assertIsNone(game.snapshot()["crash_point"])
        game.advance(100 + math.log(10) / game.growth + 0.001)
        self.assertEqual("CRASHED", game.phase)
        self.assertEqual(10, game.snapshot()["crash_point"])
        self.assertEqual(0, game.award)

    def test_cashout_is_once_only_and_survives_crash(self):
        game = CrashRound("round-1", 20)
        self.assertFalse(game.cashout(0))
        game.launch(100)
        self.assertTrue(game.cashout(105))
        award = game.award
        self.assertEqual(math.floor(math.exp(5 * game.growth) * 100) / 100, award)
        self.assertFalse(game.cashout(106))
        game.advance(200)
        self.assertEqual("CRASHED", game.phase)
        self.assertEqual(award, game.award)

    def test_cashout_at_or_after_deadline_loses_even_without_a_tick(self):
        for delay in (0, 1):
            game = CrashRound("round-1", 2)
            game.launch(0)
            self.assertFalse(game.cashout(math.log(2) / game.growth + delay))
            self.assertEqual(0, game.award)

    def test_maximum_auto_cashout_and_instant_crash(self):
        game = CrashRound("round-1", 50)
        game.launch(0)
        game.advance(100)
        self.assertEqual("CAPPED", game.phase)
        self.assertEqual(50, game.award)
        self.assertEqual(50, game.multiplier)
        game = CrashRound("round-2", 1)
        game.launch(0)
        self.assertFalse(game.cashout(0))
        self.assertEqual("CRASHED", game.phase)

    def test_invalid_targets_are_rejected(self):
        for target in (0, 51, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                CrashRound("round-1", target)

    def test_decimal_and_zero_awards_settle_direct_and_wind_bets(self):
        for award in (0, 1.23, 50):
            for wind_bets, stake in ((None, 2), ({"TORNADO": 3}, 5)):
                result = settle_bets({"TORNADO": 2}, base_result="TORNADO", wind_distributed_bets=wind_bets, tower_multiplier=award, tornado_variant="CRASH")
                self.assertEqual(round(stake * award, 2), result.total_return)
                self.assertEqual(award, result.winning_multiplier)
        for invalid in (-1, 0.5, 51, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                settle_bets({}, base_result="TORNADO", tower_multiplier=invalid, tornado_variant="CRASH")


class CrashIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.saved_state = copy.deepcopy(simulator.state)
        self.saved_control = dict(simulator.control)
        simulator.control.update(busy=False, autoplay=False, player_mode=False)
        simulator.round_cancel_event.clear()
        self.client = simulator.app.test_client()
        self.patcher = patch.object(simulator, "publish_state", side_effect=lambda **kwargs: simulator.browser_snapshot())
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()
        simulator.state.clear()
        simulator.state.update(self.saved_state)
        simulator.control.update(self.saved_control)
        simulator.active_crash = None
        simulator.round_cancel_event.clear()

    def test_switch_preserves_grid_and_rejects_changes_during_rounds(self):
        response = self.client.post("/api/tornado_variant", json={"variant": "CRASH"})
        self.assertEqual(200, response.status_code)
        self.assertEqual("CRASH", simulator.state["tornado_variant"])
        for flag in ("busy", "autoplay", "player_mode"):
            simulator.control[flag] = True
            self.assertEqual(409, self.client.post("/api/tornado_variant", json={"variant": "GRID"}).status_code)
            self.assertEqual("CRASH", simulator.state["tornado_variant"])
            simulator.control[flag] = False
        self.assertEqual(400, self.client.post("/api/tornado_variant", json={"variant": "unknown"}).status_code)
        self.assertEqual(200, self.client.post("/api/tornado_variant", json={"variant": "GRID"}).status_code)
        self.assertEqual("GRID", simulator.state["tornado_variant"])

    def test_cashout_routes_reject_stale_duplicate_and_cancelled_requests(self):
        simulator.active_crash = CrashRound("round-1", 10)
        simulator.active_crash.launch(100)
        simulator.state.update(game_state="BONUS_ACTIVE", active_bonus="TORNADO", tornado_variant="CRASH")
        with patch("app.time.monotonic", return_value=102):
            self.assertEqual(409, self.client.post("/api/tornado_cashout", json={"round_id": "old"}).status_code)
            simulator.round_cancel_event.set()
            self.assertEqual(409, self.client.post("/api/tornado_cashout", json={"round_id": "round-1"}).status_code)
            simulator.round_cancel_event.clear()
            self.assertTrue(simulator.handle_tcp_command({"cmd": "tornado_cashout", "round_id": "round-1"})["Accepted"])
            self.assertEqual(409, self.client.post("/api/tornado_cashout", json={"round_id": "round-1"}).status_code)
        self.assertIsNone(simulator.browser_snapshot()["crash"]["crash_point"])
        self.assertIsNone(simulator.wire_payload()["TornadoCrash"]["crash_point"])

    def test_full_round_crash_loss_and_cap_settlement(self):
        simulator.state["tornado_variant"] = "CRASH"
        for target, award in ((2, 0), (50, 50)):
            for wind_bets, stake in (({}, 2), ({"TORNADO": 3}, 5)):
                simulator.state["wind_distributed_bets"] = wind_bets
                with patch.object(simulator, "wait_for_round"), patch.object(simulator.time, "monotonic", side_effect=[0, 100]):
                    simulator._round_worker({"forced_segment": "TORNADO", "forced_bonus_multiplier": target, "bets": {"TORNADO": 2}})
                self.assertEqual("ROUND_COMPLETE", simulator.state["game_state"])
                self.assertEqual(stake * award, simulator.state["settlement"]["total_return"])
                self.assertEqual(award, simulator.state["tower_multiplier"])
                self.assertIsNone(simulator.active_crash)

    def test_autoplay_cashout_locks_near_2x_without_changing_crash_point(self):
        simulator.control["autoplay"] = True
        simulator.state["tornado_variant"] = "CRASH"
        with patch.object(simulator, "wait_for_round"), patch.object(simulator.time, "monotonic", side_effect=[0, 5.1, 5.1, 100, 100]):
            award = simulator.run_tornado_crash(1, 10)
        self.assertEqual(2.04, award)
        self.assertEqual(10, simulator.state["crash"]["crash_point"])
        self.assertEqual("CRASHED", simulator.state["crash"]["phase"])

    def test_snapshot_supports_reconnecting_after_cashout(self):
        simulator.active_crash = CrashRound("round-1", 20)
        simulator.active_crash.launch(0)
        simulator.state.update(game_state="BONUS_ACTIVE", active_bonus="TORNADO", tornado_variant="CRASH")
        with patch.object(simulator.time, "monotonic", return_value=5):
            self.assertEqual(202, self.client.post("/api/tornado_cashout", json={"round_id": "round-1"}).status_code)
        snapshot = self.client.get("/api/state").get_json()
        self.assertEqual(2.01, snapshot["crash"]["cashout_multiplier"])
        self.assertFalse(snapshot["crash"]["cashout_open"])
        self.assertIsNone(snapshot["crash"]["crash_point"])
        self.assertIn('id="crashCashout"', self.client.get("/").get_data(as_text=True))

    def test_cancel_during_crash_clears_active_round(self):
        simulator.state["tornado_variant"] = "CRASH"
        def wait(seconds):
            if simulator.active_crash is not None:
                raise simulator.RoundCancelled()
        with patch.object(simulator, "wait_for_round", side_effect=wait):
            simulator._round_worker({"forced_segment": "TORNADO"})
        self.assertEqual("PAUSED", simulator.state["game_state"])
        self.assertIsNone(simulator.active_crash)
        self.assertFalse(simulator.accept_tornado_cashout("round-1"))


if __name__ == "__main__":
    unittest.main()
