from __future__ import annotations

import math
import random


class CrashRound:
    growth = 0.14

    def __init__(self, round_id: str, target: float | None = None):
        self.round_id = round_id
        self.target = target if target is not None else min(50, max(1, math.floor(100 / max(random.random(), 0.0001)) / 100))
        if not math.isfinite(self.target) or not 1 <= self.target <= 50:
            raise ValueError("crash point must be between 1X and 50X")
        self.phase = "INTRO"
        self.multiplier = 1.0
        self.cashout_multiplier: float | None = None
        self.started_at: float | None = None
        self.deadline: float | None = None

    @property
    def award(self) -> float:
        return self.cashout_multiplier or 0

    def launch(self, now: float) -> None:
        self.started_at = now
        self.deadline = now + math.log(self.target) / self.growth
        self.phase = "RUNNING"
        self.advance(now)

    def advance(self, now: float) -> None:
        if self.phase != "RUNNING":
            return
        if now >= self.deadline:
            self.multiplier = self.target
            self.phase = "CAPPED" if self.target == 50 else "CRASHED"
            if self.phase == "CAPPED" and self.cashout_multiplier is None:
                self.cashout_multiplier = 50.0
        else:
            elapsed = max(0, now - self.started_at)
            self.multiplier = min(self.target, math.floor(math.exp(elapsed * self.growth) * 100) / 100)

    def cashout(self, now: float) -> bool:
        self.advance(now)
        if self.phase != "RUNNING" or self.cashout_multiplier is not None:
            return False
        self.cashout_multiplier = self.multiplier
        return True

    def snapshot(self) -> dict:
        return {
            "round_id": self.round_id,
            "phase": self.phase,
            "multiplier": self.multiplier,
            "cashout_multiplier": self.cashout_multiplier,
            "cashout_open": self.phase == "RUNNING" and self.cashout_multiplier is None,
            "crash_point": self.target if self.phase in ("CRASHED", "CAPPED") else None,
        }
