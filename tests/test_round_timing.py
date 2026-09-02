import unittest

from app import round_betting_duration


class RoundTimingTests(unittest.TestCase):
    def test_force_play_uses_normal_betting_window(self):
        self.assertEqual(15.0, round_betting_duration({"full_sequence": True}, 0.35))
        self.assertEqual(15.0, round_betting_duration({"full_sequence": True}, 1.0))

    def test_player_mode_uses_normal_betting_window(self):
        self.assertEqual(15.0, round_betting_duration({"live_betting": True}, 0.65))

    def test_studio_preview_keeps_shortened_window(self):
        self.assertAlmostEqual(1.95, round_betting_duration({}, 0.65))


if __name__ == "__main__":
    unittest.main()
