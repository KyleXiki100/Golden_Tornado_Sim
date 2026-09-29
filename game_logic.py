"""Pure Golden Tornado trial rules shared by the web and TCP simulator."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
import math
import random
from typing import Iterable, Mapping


STANDARD_MULTIPLIERS = {"1X": 1, "2X": 2, "5X": 5, "10X": 10}
BONUS_SEGMENTS = ("WIND", "STORM", "TORNADO", "GOLDEN_TORNADO")
BET_OPTIONS = tuple(STANDARD_MULTIPLIERS) + BONUS_SEGMENTS

SEGMENT_COUNTS = {
    "1X": 18,
    "2X": 12,
    "5X": 8,
    "10X": 5,
    "WIND": 4,
    "STORM": 3,
    "TORNADO": 3,
    "GOLDEN_TORNADO": 1,
}

TORNADO_VALUES = tuple(range(1, 51))
TORNADO_ICONS = ("LIGHTNING", "WIND", "CLOUDS", "RAIN", "TORNADO")
TORNADO_GRID_SIZE = 100
GOLDEN_TORNADO_VALUES = tuple(range(50, 501, 50))


@dataclass(frozen=True)
class Settlement:
    total_stake: float
    total_return: float
    net: float
    winning_multiplier: float
    returns: dict[str, float]

    def as_dict(self) -> dict:
        return {
            "total_stake": self.total_stake,
            "total_return": self.total_return,
            "net": self.net,
            "winning_multiplier": self.winning_multiplier,
            "returns": self.returns,
        }


def build_wheel_layout() -> tuple[str, ...]:
    """Create a stable, reasonably distributed 54-segment trial layout.

    The document specifies counts but explicitly says its screenshot is not the
    final layout. This greedy spread keeps adjacent duplicates down while
    preserving every documented count exactly.
    """

    remaining = Counter(SEGMENT_COUNTS)
    layout: list[str] = []
    priority = {name: index for index, name in enumerate(SEGMENT_COUNTS)}

    while sum(remaining.values()):
        candidates = [name for name, count in remaining.items() if count]
        candidates.sort(key=lambda name: (-remaining[name], priority[name]))
        chosen = candidates[0]
        if layout and chosen == layout[-1] and len(candidates) > 1:
            chosen = candidates[1]
        layout.append(chosen)
        remaining[chosen] -= 1

    return tuple(layout)


WHEEL_LAYOUT = build_wheel_layout()


def normalize_segment(value: object, *, allow_none: bool = False) -> str | None:
    if value is None or str(value).strip() == "":
        if allow_none:
            return None
        raise ValueError("segment is required")
    normalized = str(value).strip().upper().replace(" ", "_").replace("-", "_")
    aliases = {
        "1": "1X",
        "2": "2X",
        "5": "5X",
        "10": "10X",
        "GOLDEN": "GOLDEN_TORNADO",
        "GOLDENTORNADO": "GOLDEN_TORNADO",
    }
    normalized = aliases.get(normalized, normalized)
    if normalized not in BET_OPTIONS:
        raise ValueError(f"unknown segment: {value}")
    return normalized


def normalize_bets(raw_bets: Mapping[object, object] | None) -> dict[str, float]:
    bets = {name: 0.0 for name in BET_OPTIONS}
    for raw_name, raw_amount in (raw_bets or {}).items():
        name = normalize_segment(raw_name)
        amount = round(float(raw_amount), 2)
        if amount < 0:
            raise ValueError("bets cannot be negative")
        bets[name] = amount
    return bets


def choose_base_result(rng: random.Random = random) -> tuple[str, int]:
    index = rng.randrange(len(WHEEL_LAYOUT))
    return WHEEL_LAYOUT[index], index


def choose_index(segment: str, rng: random.Random = random) -> int:
    segment = normalize_segment(segment)
    matches = [i for i, value in enumerate(WHEEL_LAYOUT) if value == segment]
    return rng.choice(matches)


def distribute_wind_bet(
    raw_bets: Mapping[object, object] | None,
) -> dict[str, float]:
    """Copy the WIND stake onto every betting outcome without adding stake."""

    wind_stake = normalize_bets(raw_bets)["WIND"]
    return {name: wind_stake for name in BET_OPTIONS}


def choose_storm_clouds(rng: random.Random = random) -> tuple[int, int, int]:
    """Return three positive cloud multipliers whose combined value is 15X."""

    first, second = sorted(rng.sample(range(1, 15), 2))
    return first, second - first, 15 - second


def choose_tornado_tiles(rng: random.Random = random) -> list[dict]:
    icons = list(TORNADO_ICONS) * (TORNADO_GRID_SIZE // len(TORNADO_ICONS))
    rng.shuffle(icons)
    return [{"icon": icon, "multiplier": rng.choice(TORNADO_VALUES)} for icon in icons]


def _money(value: float) -> float:
    return round(value + 1e-9, 2)


def settle_bets(
    raw_bets: Mapping[object, object] | None,
    *,
    base_result: str,
    final_result: str | None = None,
    tower_multiplier: float | None = None,
    storm_multiplier: int | None = None,
    tornado_variant: str = "GRID",
) -> Settlement:
    """Settle one trial round using gross-return multipliers.

    WIND copies its stake to the respin result, STORM pays the multiplier
    hidden behind the selected cloud, and tower bonuses pay their bonus bets.
    """

    bets = normalize_bets(raw_bets)
    base_result = normalize_segment(base_result)
    final_result = normalize_segment(final_result, allow_none=True)
    returns = {name: 0.0 for name in BET_OPTIONS}
    winning_multiplier = 0
    tornado_result = base_result == "TORNADO" or (base_result == "WIND" and final_result == "TORNADO")
    crash_result = tornado_result and tornado_variant == "CRASH"
    if tornado_result and not crash_result:
        tower_multiplier = validate_tower_multiplier("TORNADO", tower_multiplier)

    if crash_result:
        if tower_multiplier is None or not math.isfinite(tower_multiplier) or not (tower_multiplier == 0 or 1 <= tower_multiplier <= 50):
            raise ValueError("crash settlement requires a cashout from 1X to 50X, or 0 for a loss")
        winning_multiplier = tower_multiplier
        returns["TORNADO"] = _money(bets["TORNADO"] * winning_multiplier)
        if base_result == "WIND":
            returns["WIND"] = _money(bets["WIND"] * winning_multiplier)
    elif base_result in STANDARD_MULTIPLIERS:
        winning_multiplier = STANDARD_MULTIPLIERS[base_result]
        returns[base_result] = _money(bets[base_result] * winning_multiplier)
    elif base_result == "WIND":
        if final_result in STANDARD_MULTIPLIERS:
            winning_multiplier = STANDARD_MULTIPLIERS[final_result]
        elif final_result == "STORM":
            if storm_multiplier is None or int(storm_multiplier) <= 0:
                raise ValueError("WIND into STORM requires a cloud multiplier")
            winning_multiplier = int(storm_multiplier)
        elif final_result in ("TORNADO", "GOLDEN_TORNADO"):
            if tower_multiplier is None or int(tower_multiplier) <= 0:
                raise ValueError("WIND into a tower bonus requires a multiplier")
            winning_multiplier = int(tower_multiplier)
        else:
            raise ValueError("WIND settlement requires a resolved final result")
        returns[final_result] = _money(bets[final_result] * winning_multiplier)
        returns[base_result] = _money(bets[base_result] * winning_multiplier)
    elif base_result == "STORM":
        if storm_multiplier is None or not 1 <= int(storm_multiplier) <= 13:
            raise ValueError("STORM settlement requires a valid cloud multiplier")
        winning_multiplier = int(storm_multiplier)
        returns[base_result] = _money(bets[base_result] * winning_multiplier)
    elif base_result in ("TORNADO", "GOLDEN_TORNADO"):
        if tower_multiplier is None or int(tower_multiplier) <= 0:
            raise ValueError("tower settlement requires a positive multiplier")
        winning_multiplier = int(tower_multiplier)
        returns[base_result] = _money(bets[base_result] * winning_multiplier)

    total_stake = _money(sum(bets.values()))
    total_return = _money(sum(returns.values()))
    return Settlement(
        total_stake=total_stake,
        total_return=total_return,
        net=_money(total_return - total_stake),
        winning_multiplier=winning_multiplier,
        returns=returns,
    )


def validate_tower_multiplier(bonus: str, value: object | None) -> int | None:
    if value is None or str(value).strip() == "":
        return None
    parsed = int(value)
    allowed: Iterable[int]
    if normalize_segment(bonus) == "TORNADO":
        allowed = TORNADO_VALUES
    else:
        allowed = GOLDEN_TORNADO_VALUES
    if parsed not in allowed:
        raise ValueError(f"{parsed} is not a valid {bonus} multiplier")
    return parsed
