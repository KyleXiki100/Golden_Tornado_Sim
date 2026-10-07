import unittest
from collections import Counter

from game_logic import (
    SEGMENT_COUNTS,
    WHEEL_LAYOUT,
    choose_storm_clouds,
    distribute_wind_bet,
    normalize_segment,
    settle_bets,
)


class GoldenTornadoRulesTests(unittest.TestCase):
    def test_wheel_has_exact_documented_distribution(self):
        self.assertEqual(54, len(WHEEL_LAYOUT))
        self.assertEqual(SEGMENT_COUNTS, dict(Counter(WHEEL_LAYOUT)))

    def test_segment_aliases_are_normalized(self):
        self.assertEqual("10X", normalize_segment("10"))
        self.assertEqual("GOLDEN_TORNADO", normalize_segment("golden tornado"))

    def test_standard_result_pays_only_matching_direct_bet(self):
        result = settle_bets({"2X": 10, "WIND": 4}, base_result="2X")
        self.assertEqual(20, result.total_return)
        self.assertEqual(6, result.net)
        self.assertEqual(2, result.winning_multiplier)

    def test_wind_bet_is_copied_to_every_betting_outcome(self):
        distribution = distribute_wind_bet({"WIND": 20, "5X": 3})
        self.assertEqual(8, len(distribution))
        self.assertTrue(all(value == 20 for value in distribution.values()))

    def test_wind_landing_has_no_immediate_return(self):
        result = settle_bets({"2X": 10, "WIND": 10}, base_result="WIND")
        self.assertEqual(0, result.total_return)
        self.assertEqual(-20, result.net)

    def test_wind_coverage_and_direct_bet_pay_together_next_round(self):
        result = settle_bets(
            {"2X": 10},
            base_result="2X",
            wind_distributed_bets=distribute_wind_bet({"WIND": 10}),
        )
        self.assertEqual(40, result.total_return)
        self.assertEqual(40, result.returns["2X"])
        self.assertEqual(10, result.total_stake)

    def test_wind_coverage_follows_a_landed_bonus_multiplier(self):
        result = settle_bets(
            {"TORNADO": 3},
            base_result="TORNADO",
            wind_distributed_bets=distribute_wind_bet({"WIND": 2}),
            tower_multiplier=50,
        )
        self.assertEqual(250, result.total_return)
        self.assertEqual(250, result.returns["TORNADO"])

    def test_storm_clouds_are_positive_and_total_15x(self):
        for _ in range(100):
            clouds = choose_storm_clouds()
            self.assertEqual(3, len(clouds))
            self.assertEqual(15, sum(clouds))
            self.assertTrue(all(value > 0 for value in clouds))

    def test_storm_selected_cloud_pays_the_storm_bet(self):
        result = settle_bets(
            {"STORM": 10, "5X": 3},
            base_result="STORM",
            storm_multiplier=8,
        )
        self.assertEqual(80, result.total_return)
        self.assertEqual(67, result.net)
        self.assertEqual(8, result.winning_multiplier)

    def test_tornado_selected_tile_pays_bonus_bet(self):
        result = settle_bets(
            {"TORNADO": 2, "5X": 10},
            base_result="TORNADO",
            tower_multiplier=37,
        )
        self.assertEqual(74, result.total_return)
        self.assertEqual(62, result.net)

    def test_tornado_cannot_settle_above_50x(self):
        with self.assertRaises(ValueError):
            settle_bets({}, base_result="TORNADO", tower_multiplier=51)

    def test_golden_tornado_keeps_500x_maximum(self):
        result = settle_bets({"GOLDEN_TORNADO": 2}, base_result="GOLDEN_TORNADO", tower_multiplier=500)
        self.assertEqual(1000, result.total_return)


if __name__ == "__main__":
    unittest.main()
