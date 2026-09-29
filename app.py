#!/usr/bin/env python3
"""Golden Tornado trial simulator with a web UI and TCP JSON feed."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
import queue
import random
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request as UrlRequest, urlopen

from flask import Flask, Response, jsonify, render_template, request, stream_with_context

from crash_game import CrashRound
from game_logic import (
    BET_OPTIONS,
    BONUS_SEGMENTS,
    GOLDEN_TORNADO_VALUES,
    SEGMENT_COUNTS,
    STANDARD_MULTIPLIERS,
    TORNADO_VALUES,
    WHEEL_LAYOUT,
    choose_base_result,
    choose_index,
    choose_storm_clouds,
    choose_tornado_tiles,
    distribute_wind_bet,
    normalize_bets,
    normalize_segment,
    settle_bets,
    validate_tower_multiplier,
)
from tcp_transport import TcpJsonServer


WEB_HOST = os.getenv("GT_WEB_HOST", "0.0.0.0")
WEB_PORT = int(os.getenv("GT_WEB_PORT", "7654"))
TCP_HOST = os.getenv("GT_TCP_HOST", "0.0.0.0")
TCP_PORT = int(os.getenv("GT_TCP_PORT", "9999"))
BACKV2_URL = os.getenv("GT_BACKV2_URL", "http://127.0.0.1:3000")
BACKV2_TABLE_ID = os.getenv("GT_BACKV2_TABLE_ID", "567")

PROTOCOL_VERSION = "GT-TRIAL-1"
MAX_GAME_NUMBER = 9999

GAME_STATES = {
    "ROUND_START": (1, "Round Start"),
    "BETTING_OPEN": (2, "Betting Open"),
    "BETTING_CLOSED": (3, "Betting Closed"),
    "WHEEL_SPINNING": (4, "Wheel Spinning"),
    "BASE_RESULT": (5, "Base Result"),
    "BONUS_ACTIVE": (6, "Bonus Active"),
    "BONUS_RESPIN": (7, "Bonus Respin"),
    "PAYOUT": (8, "Payout"),
    "ROUND_COMPLETE": (9, "Round Complete"),
    "PAUSED": (99, "Paused / Manual"),
}
CODE_TO_STATE = {code: name for name, (code, _label) in GAME_STATES.items()}

PHASE_COPY = {
    "ROUND_START": "Preparing a new round",
    "BETTING_OPEN": "Place bets on a multiplier or bonus",
    "BETTING_CLOSED": "No more bets",
    "WHEEL_SPINNING": "The main wheel is spinning",
    "BASE_RESULT": "Main wheel result",
    "BONUS_ACTIVE": "Bonus feature in progress",
    "BONUS_RESPIN": "Bonus wheel respin",
    "PAYOUT": "Round settlement",
    "ROUND_COMPLETE": "Round complete",
    "PAUSED": "Manual protocol state",
}

app = Flask(__name__)
app.config["SECRET_KEY"] = os.getenv("GT_SECRET_KEY", "golden-tornado-trial")

state_lock = threading.RLock()
control_lock = threading.Lock()
subscriber_lock = threading.Lock()
subscribers: set[queue.Queue] = set()

state: dict[str, Any] = {
    "sequence": 0,
    "game_number": 1,
    "game_state": "BETTING_OPEN",
    "base_result": None,
    "final_result": None,
    "active_bonus": None,
    "boosted_multipliers": {},
    "wind_distributed_bets": {},
    "tower_multiplier": None,
    "storm_clouds": [],
    "storm_phase": None,
    "storm_selection_open": False,
    "storm_choice": None,
    "tornado_tiles": [],
    "tornado_phase": None,
    "tornado_selection_open": False,
    "tornado_choice": None,
    "tornado_round_id": None,
    "tornado_variant": "GRID",
    "crash": None,
    "winning_multiplier": 0,
    "wheel_position": None,
    "direction": 0,
    "bets": {name: 0.0 for name in BET_OPTIONS},
    "settlement": None,
    "betting_closes_at": None,
    "player_round": False,
    "updated_at": datetime.now(timezone.utc).isoformat(),
}

control = {"busy": False, "autoplay": False, "player_mode": False, "speed": 0.65}
round_cancel_event = threading.Event()
storm_pick_condition = threading.Condition()
storm_pending_values: list[int] | None = None
storm_pending_choice: int | None = None
tornado_pick_condition = threading.Condition()
tornado_pending_tiles: list[dict] | None = None
tornado_pending_choice: int | None = None
tcp_server: TcpJsonServer | None = None
active_crash: CrashRound | None = None


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def next_game_number(number: int) -> int:
    return number + 1 if number < MAX_GAME_NUMBER else 1


def browser_snapshot() -> dict:
    with state_lock:
        snapshot = dict(state)
        snapshot["bets"] = dict(state["bets"])
        snapshot["boosted_multipliers"] = dict(state["boosted_multipliers"])
        snapshot["wind_distributed_bets"] = dict(state["wind_distributed_bets"])
        snapshot["storm_clouds"] = list(state["storm_clouds"])
        snapshot["tornado_tiles"] = [dict(tile) for tile in state["tornado_tiles"]]
        snapshot["settlement"] = (
            dict(state["settlement"]) if state["settlement"] is not None else None
        )
    state_name = snapshot["game_state"]
    code, label = GAME_STATES[state_name]
    snapshot.update(
        {
            "game_state_code": code,
            "game_state_label": label,
            "phase_copy": PHASE_COPY[state_name],
            "busy": control["busy"],
            "autoplay": control["autoplay"],
            "player_mode": control["player_mode"],
            "speed": control["speed"],
            "tcp": tcp_server.status() if tcp_server is not None else {},
            "wheel_segments": list(WHEEL_LAYOUT),
        }
    )
    snapshot["wire_payload"] = wire_payload(snapshot)
    return snapshot


def wire_payload(snapshot: dict | None = None) -> dict:
    if snapshot is None:
        with state_lock:
            snapshot = dict(state)
            snapshot["boosted_multipliers"] = dict(state["boosted_multipliers"])
            snapshot["settlement"] = state["settlement"]
    state_name = snapshot["game_state"]
    code, label = GAME_STATES[state_name]
    return {
        "ProtocolVersion": PROTOCOL_VERSION,
        "MessageType": "GameState",
        "Sequence": snapshot["sequence"],
        "GameNumber": f"{snapshot['game_number']:04d}",
        "GameState": str(code),
        "GameStateName": label,
        "BaseResult": snapshot["base_result"],
        "ActiveBonus": snapshot["active_bonus"],
        "FinalResult": snapshot["final_result"],
        "BoostedMultipliers": snapshot["boosted_multipliers"],
        "WindDistributedBets": snapshot["wind_distributed_bets"],
        "TowerMultiplier": snapshot["tower_multiplier"],
        "StormClouds": snapshot["storm_clouds"],
        "StormPhase": snapshot["storm_phase"],
        "StormSelectionOpen": snapshot["storm_selection_open"],
        "StormChoice": snapshot["storm_choice"],
        "TornadoTiles": snapshot["tornado_tiles"],
        "TornadoPhase": snapshot["tornado_phase"],
        "TornadoSelectionOpen": snapshot["tornado_selection_open"],
        "TornadoChoice": snapshot["tornado_choice"],
        "TornadoRoundId": snapshot["tornado_round_id"],
        "TornadoVariant": snapshot["tornado_variant"],
        "TornadoCrash": snapshot["crash"],
        "WinMultiplier": snapshot["winning_multiplier"],
        "WheelPosition": snapshot["wheel_position"],
        "Direction": "CW" if snapshot["direction"] == 0 else "CCW",
        "Settlement": snapshot["settlement"],
        "Timestamp": snapshot["updated_at"],
    }


def emit_sse(event: str, payload: dict) -> None:
    with subscriber_lock:
        targets = list(subscribers)
    for target in targets:
        try:
            target.put_nowait((event, payload))
        except queue.Full:
            try:
                target.get_nowait()
                target.put_nowait((event, payload))
            except (queue.Empty, queue.Full):
                pass


def publish_state(*, broadcast_tcp: bool = True) -> dict:
    snapshot = browser_snapshot()
    emit_sse("state", snapshot)
    if broadcast_tcp and tcp_server is not None:
        tcp_server.broadcast(snapshot["wire_payload"])
    return snapshot


def publish_event(event: str, payload: dict) -> None:
    emit_sse(event, payload)
    if tcp_server is not None:
        tcp_server.broadcast(
            {
                "ProtocolVersion": PROTOCOL_VERSION,
                "MessageType": event.title().replace("_", ""),
                **payload,
                "Timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )


def set_state(**changes: Any) -> dict:
    with state_lock:
        state.update(changes)
        state["sequence"] += 1
        state["updated_at"] = datetime.now(timezone.utc).isoformat()
    return publish_state()


class RoundCancelled(Exception):
    """Raised inside a round when the active UI mode is stopped."""


def wait_for_round(seconds: float) -> None:
    if round_cancel_event.wait(max(0.02, seconds)):
        raise RoundCancelled()


def sleep_for(seconds: float, speed: float) -> None:
    wait_for_round(seconds * speed)


def round_betting_duration(options: dict, speed: float) -> float:
    """Return the unscaled betting window for the selected round mode."""
    if options.get("live_betting") or options.get("full_sequence"):
        return 15.0
    return 3.0 * speed


def spin_event(segment: str, wheel_index: int, duration: float, direction: int, stage: str) -> None:
    publish_event(
        "wheel_spin",
        {
            "GameNumber": f"{state['game_number']:04d}",
            "Stage": stage,
            "TargetSegment": segment,
            "WheelPosition": wheel_index,
            "DurationMs": round(duration * 1000),
            "Direction": "CW" if direction == 0 else "CCW",
        },
    )


def run_storm_feature(game_number: int, speed: float) -> int:
    global storm_pending_values, storm_pending_choice
    clouds = list(choose_storm_clouds())
    set_state(
        game_state="BONUS_ACTIVE",
        active_bonus="STORM",
        storm_clouds=clouds,
        storm_phase="REVEAL",
    )
    sleep_for(2.8, speed)

    random.shuffle(clouds)
    with storm_pick_condition:
        storm_pending_values = clouds
        storm_pending_choice = None
    scramble_ms = round(2.3 * speed * 1000)
    set_state(storm_clouds=[None, None, None], storm_phase="SCRAMBLING")
    publish_event(
        "storm_scramble",
        {"GameNumber": f"{game_number:04d}", "DurationMs": scramble_ms},
    )
    wait_for_round(max(0.35, scramble_ms / 1000))
    set_state(storm_phase="CHOOSE", storm_selection_open=True)

    if control["autoplay"]:
        with storm_pick_condition:
            storm_pending_choice = random.randrange(3)
            storm_pick_condition.notify_all()

    with storm_pick_condition:
        deadline = time.monotonic() + 20.0
        while storm_pending_choice is None and time.monotonic() < deadline:
            storm_pick_condition.wait(timeout=min(0.25, deadline - time.monotonic()))
            if round_cancel_event.is_set():
                raise RoundCancelled()
        chosen_index = storm_pending_choice
        if chosen_index is None:
            chosen_index = random.randrange(3)
        storm_multiplier = clouds[chosen_index]
        storm_pending_values = None
        storm_pending_choice = None
    set_state(
        storm_clouds=clouds,
        storm_phase="RESULT",
        storm_selection_open=False,
        storm_choice=chosen_index,
    )
    sleep_for(1.8, speed)
    return storm_multiplier


def run_tornado_feature(game_number: int, speed: float, forced_multiplier: object | None) -> int:
    global tornado_pending_tiles, tornado_pending_choice
    forced_value = validate_tower_multiplier("TORNADO", forced_multiplier)
    tiles = choose_tornado_tiles()
    if forced_value is not None:
        tiles = [{**tile, "multiplier": forced_value} for tile in tiles]
    hidden_tiles = [{"icon": tile["icon"], "multiplier": None} for tile in tiles]
    set_state(
        game_state="BONUS_ACTIVE",
        active_bonus="TORNADO",
        tornado_tiles=hidden_tiles,
        tornado_phase="INTRO",
        tornado_selection_open=False,
        tornado_choice=None,
        tornado_round_id=f"{game_number}-{state['sequence'] + 1}",
        tower_multiplier=None,
    )
    wait_for_round(max(1.0, 1.2 * speed))
    set_state(tornado_tiles=tiles, tornado_phase="REVEAL")
    wait_for_round(max(3.0, 3.5 * speed))
    set_state(tornado_tiles=hidden_tiles, tornado_phase="SCRAMBLING")
    tiles = list(tiles)
    random.shuffle(tiles)
    wait_for_round(max(1.5, 2.3 * speed))
    with tornado_pick_condition:
        tornado_pending_tiles = tiles
        tornado_pending_choice = None
    set_state(
        tornado_tiles=[{"icon": tile["icon"], "multiplier": None} for tile in tiles],
        tornado_phase="CHOOSE",
        tornado_selection_open=True,
    )
    with tornado_pick_condition:
        if control["autoplay"] and tornado_pending_choice is None:
            tornado_pending_choice = random.randrange(len(tiles))
        deadline = time.monotonic() + 20.0
        while tornado_pending_choice is None:
            if round_cancel_event.is_set():
                raise RoundCancelled()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            tornado_pick_condition.wait(timeout=min(0.25, remaining))
        if round_cancel_event.is_set():
            raise RoundCancelled()
        chosen_index = tornado_pending_choice
        if chosen_index is None:
            chosen_index = random.randrange(len(tiles))
        multiplier = tiles[chosen_index]["multiplier"]
        tornado_pending_tiles = None
        tornado_pending_choice = None
    set_state(
        tornado_tiles=tiles,
        tornado_phase="RESULT",
        tornado_selection_open=False,
        tornado_choice=chosen_index,
        tower_multiplier=multiplier,
    )
    wait_for_round(max(2.0, 2.5 * speed))
    return multiplier


def run_tornado_crash(game_number: int, forced_multiplier: object | None) -> float:
    global active_crash
    target = validate_tower_multiplier("TORNADO", forced_multiplier)
    with state_lock:
        active_crash = game = CrashRound(f"{game_number}-{state['sequence'] + 1}", target)
        set_state(game_state="BONUS_ACTIVE", active_bonus="TORNADO", crash=game.snapshot())
    wait_for_round(1.8)
    with state_lock:
        game.launch(time.monotonic())
        set_state(crash=game.snapshot())
    while game.phase == "RUNNING":
        wait_for_round(0.1)
        with state_lock:
            game.advance(time.monotonic())
            if control["autoplay"] and game.multiplier >= 2:
                game.cashout(time.monotonic())
            set_state(crash=game.snapshot())
    set_state(crash=game.snapshot(), tower_multiplier=game.award)
    wait_for_round(3.0)
    return game.award


def run_tower_feature(
    bonus: str,
    game_number: int,
    speed: float,
    forced_multiplier: object | None,
) -> float:
    if bonus == "TORNADO":
        if state["tornado_variant"] == "CRASH":
            return run_tornado_crash(game_number, forced_multiplier)
        return run_tornado_feature(game_number, speed, forced_multiplier)
    set_state(game_state="BONUS_ACTIVE", active_bonus=bonus)
    forced_tower = validate_tower_multiplier(bonus, forced_multiplier)
    tower_multiplier = forced_tower or random.choice(GOLDEN_TORNADO_VALUES)
    duration = 6.2
    publish_event(
        "tower_start",
        {
            "GameNumber": f"{game_number:04d}",
            "Bonus": bonus,
            "TargetMultiplier": tower_multiplier,
            "DurationMs": round(duration * speed * 1000),
        },
    )
    sleep_for(duration, speed)
    set_state(tower_multiplier=tower_multiplier)
    return tower_multiplier


def _round_worker(options: dict) -> None:
    global storm_pending_values, storm_pending_choice, tornado_pending_tiles, tornado_pending_choice, active_crash
    speed = clamp(float(options.get("speed", control["speed"])), 0.1, 3.0)
    try:
        live_betting = bool(options.get("live_betting", False))
        bets = normalize_bets(None if live_betting else options.get("bets"))
        forced_base = normalize_segment(options.get("forced_segment"), allow_none=True)
        forced_final = normalize_segment(options.get("forced_final"), allow_none=True)
        direction = random.randint(0, 1)
        with state_lock:
            game_number = state["game_number"]
            if state["game_state"] == "ROUND_COMPLETE":
                game_number = next_game_number(game_number)

        set_state(
            game_number=game_number,
            game_state="ROUND_START",
            base_result=None,
            final_result=None,
            active_bonus=None,
            boosted_multipliers={},
            wind_distributed_bets={},
            tower_multiplier=None,
            storm_clouds=[],
            storm_phase=None,
            storm_selection_open=False,
            storm_choice=None,
            tornado_tiles=[],
            tornado_phase=None,
            tornado_selection_open=False,
            tornado_choice=None,
            tornado_round_id=None,
            crash=None,
            winning_multiplier=0,
            wheel_position=None,
            direction=direction,
            bets=bets,
            settlement=None,
            betting_closes_at=None,
            player_round=live_betting,
        )
        sleep_for(0.7, speed)
        betting_duration = round_betting_duration(options, speed)
        betting_closes_at = (
            datetime.now(timezone.utc) + timedelta(seconds=betting_duration)
        ).isoformat()
        set_state(game_state="BETTING_OPEN", betting_closes_at=betting_closes_at)
        wait_for_round(betting_duration)
        if live_betting:
            with state_lock:
                bets = normalize_bets(state["bets"])
        set_state(game_state="BETTING_CLOSED", bets=bets, betting_closes_at=None)
        sleep_for(0.8, speed)

        if forced_base is None:
            base_result, base_index = choose_base_result()
        else:
            base_result = forced_base
            base_index = choose_index(base_result)

        spin_duration = 4.8 * speed
        set_state(game_state="WHEEL_SPINNING", wheel_position=base_index)
        spin_event(base_result, base_index, spin_duration, direction, "BASE")
        wait_for_round(spin_duration)
        set_state(game_state="BASE_RESULT", base_result=base_result)
        sleep_for(1.3, speed)

        final_result: str | None = None
        tower_multiplier: float | None = None
        storm_multiplier: int | None = None

        if base_result == "WIND":
            wind_distribution = distribute_wind_bet(bets)
            set_state(
                game_state="BONUS_ACTIVE",
                active_bonus=base_result,
                wind_distributed_bets=wind_distribution,
            )
            sleep_for(2.2, speed)
            next_result = forced_final
            while True:
                if next_result is None:
                    final_result, final_index = choose_base_result()
                else:
                    final_result = next_result
                    final_index = choose_index(final_result)
                respin_duration = 4.2 * speed
                set_state(game_state="BONUS_RESPIN", final_result=final_result, wheel_position=final_index)
                spin_event(final_result, final_index, respin_duration, direction, "WIND_RESPIN")
                wait_for_round(respin_duration)
                if final_result != "WIND":
                    break
                set_state(game_state="BONUS_ACTIVE", active_bonus="WIND")
                sleep_for(1.2, speed)
                next_result = None

            if final_result == "STORM":
                storm_multiplier = run_storm_feature(game_number, speed)
            elif final_result in ("TORNADO", "GOLDEN_TORNADO"):
                tower_multiplier = run_tower_feature(
                    final_result,
                    game_number,
                    speed,
                    options.get("forced_bonus_multiplier"),
                )
        elif base_result == "STORM":
            storm_multiplier = run_storm_feature(game_number, speed)
        elif base_result in ("TORNADO", "GOLDEN_TORNADO"):
            tower_multiplier = run_tower_feature(
                base_result,
                game_number,
                speed,
                options.get("forced_bonus_multiplier"),
            )

        settlement = settle_bets(
            bets,
            base_result=base_result,
            final_result=final_result,
            tower_multiplier=tower_multiplier,
            storm_multiplier=storm_multiplier,
            tornado_variant=state["tornado_variant"],
        ).as_dict()
        set_state(
            game_state="PAYOUT",
            winning_multiplier=settlement["winning_multiplier"],
            settlement=settlement,
        )
        sleep_for(2.0, speed)
        set_state(game_state="ROUND_COMPLETE")
        sleep_for(1.0, speed)
    except RoundCancelled:
        set_state(
            game_state="PAUSED",
            betting_closes_at=None,
            player_round=False,
            storm_selection_open=False,
            tornado_selection_open=False,
        )
    except Exception as exc:
        publish_event("simulator_error", {"Error": str(exc)})
        set_state(game_state="PAUSED", tornado_selection_open=False)
    finally:
        with state_lock:
            active_crash = None
        with storm_pick_condition:
            storm_pending_values = None
            storm_pending_choice = None
            storm_pick_condition.notify_all()
        with tornado_pick_condition:
            tornado_pending_tiles = None
            tornado_pending_choice = None
            tornado_pick_condition.notify_all()
        with control_lock:
            control["busy"] = False
        publish_state(broadcast_tcp=False)
        if control["player_mode"]:
            threading.Timer(0.25, start_player_round_if_enabled).start()


def start_round(options: dict | None = None) -> bool:
    options = options or {}
    forced_base = normalize_segment(options.get("forced_segment"), allow_none=True)
    forced_final = normalize_segment(options.get("forced_final"), allow_none=True)
    forced_bonus = forced_final if forced_base == "WIND" else forced_base
    if forced_bonus in ("TORNADO", "GOLDEN_TORNADO"):
        validate_tower_multiplier(forced_bonus, options.get("forced_bonus_multiplier"))
    with control_lock:
        if control["busy"]:
            return False
        control["busy"] = True
        round_cancel_event.clear()
    threading.Thread(
        target=_round_worker,
        args=(options or {},),
        daemon=True,
        name="gt-round",
    ).start()
    return True


def start_player_round_if_enabled() -> bool:
    if not control["player_mode"]:
        return False
    return start_round({"speed": control["speed"], "live_betting": True})


def autoplay_worker() -> None:
    while True:
        if control["player_mode"] and not control["busy"]:
            start_player_round_if_enabled()
        elif control["autoplay"] and not control["busy"]:
            start_round({"speed": control["speed"], "bets": state["bets"]})
        time.sleep(0.25)


def apply_manual_state(body: dict) -> dict:
    if control["busy"]:
        raise RuntimeError("cannot set manual state while a round is running")
    requested = body.get("game_state", "PAUSED")
    if isinstance(requested, int) or str(requested).isdigit():
        name = CODE_TO_STATE.get(int(requested))
    else:
        name = str(requested).strip().upper()
    if name not in GAME_STATES:
        raise ValueError("invalid game state")

    changes: dict[str, Any] = {"game_state": name}
    for field in ("base_result", "final_result", "active_bonus"):
        if field in body:
            changes[field] = normalize_segment(body[field], allow_none=True)
    if "winning_multiplier" in body:
        changes["winning_multiplier"] = max(0, int(body["winning_multiplier"]))
    if "game_number" in body:
        changes["game_number"] = int(clamp(int(body["game_number"]), 1, MAX_GAME_NUMBER))
    return set_state(**changes)


def handle_tcp_command(message: dict) -> dict:
    command = str(message.get("cmd", message.get("Command", "get_state"))).lower()
    if command == "get_state":
        return wire_payload()
    if command == "spin":
        options = {
            "forced_segment": message.get("forced_segment", message.get("ForcedSegment")),
            "forced_final": message.get("forced_final", message.get("ForcedFinal")),
            "forced_bonus_multiplier": message.get(
                "forced_bonus_multiplier", message.get("ForcedBonusMultiplier")
            ),
            "bets": message.get("bets", message.get("Bets")),
            "speed": message.get("speed", control["speed"]),
            "full_sequence": message.get("full_sequence", message.get("FullSequence", False)),
        }
        accepted = start_round(options)
        return {"MessageType": "CommandAck", "Command": "spin", "Accepted": accepted}
    if command == "autoplay":
        control["autoplay"] = bool(message.get("running", message.get("Running", False)))
        publish_state(broadcast_tcp=False)
        return {
            "MessageType": "CommandAck",
            "Command": "autoplay",
            "Running": control["autoplay"],
        }
    if command == "storm_pick":
        accepted = accept_storm_pick(message.get("cloud", message.get("Cloud")))
        return {"MessageType": "CommandAck", "Command": "storm_pick", "Accepted": accepted}
    if command == "tornado_pick":
        accepted = accept_tornado_pick(
            message.get("tile", message.get("Tile")),
            message.get("round_id", message.get("RoundId")),
        )
        return {"MessageType": "CommandAck", "Command": "tornado_pick", "Accepted": accepted}
    if command == "tornado_cashout":
        accepted = accept_tornado_cashout(message.get("round_id", message.get("RoundId")))
        return {"MessageType": "CommandAck", "Command": command, "Accepted": accepted}
    if command == "set_state":
        snapshot = apply_manual_state(message)
        return {
            "MessageType": "CommandAck",
            "Command": "set_state",
            "Accepted": True,
            "State": snapshot["wire_payload"],
        }
    raise ValueError(f"unsupported command: {command}")


def transport_changed() -> None:
    publish_state(broadcast_tcp=False)


tcp_server = TcpJsonServer(
    TCP_HOST,
    TCP_PORT,
    message_handler=handle_tcp_command,
    state_provider=wire_payload,
    clients_changed=transport_changed,
)


@app.get("/")
def index() -> str:
    return render_template(
        "index.html",
        initial_state=browser_snapshot(),
        game_states=GAME_STATES,
        bet_options=BET_OPTIONS,
        tornado_values=TORNADO_VALUES,
        golden_values=GOLDEN_TORNADO_VALUES,
        backv2_url=BACKV2_URL,
        backv2_table_id=BACKV2_TABLE_ID,
        embed=request.args.get("embed") == "1",
    )


@app.get("/api/state")
def api_get_state():
    return jsonify(browser_snapshot())


@app.post("/api/spin")
def api_spin():
    body = request.get_json(silent=True) or {}
    try:
        normalize_bets(body.get("bets"))
        if body.get("forced_segment"):
            normalize_segment(body["forced_segment"])
        accepted = start_round(body)
        return jsonify({"ok": accepted, "error": None if accepted else "round already running"}), (202 if accepted else 409)
    except (TypeError, ValueError) as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400


@app.post("/api/autoplay")
def api_autoplay():
    body = request.get_json(silent=True) or {}
    control["autoplay"] = bool(body.get("running", False))
    if "speed" in body:
        control["speed"] = clamp(float(body["speed"]), 0.1, 3.0)
    snapshot = publish_state()
    return jsonify({"ok": True, "running": control["autoplay"], "state": snapshot})


@app.post("/api/player_mode")
def api_player_mode():
    body = request.get_json(silent=True) or {}
    requested = bool(body.get("running", False))
    switching_modes = requested != control["player_mode"]
    control["player_mode"] = requested
    if switching_modes and control["busy"]:
        round_cancel_event.set()
        with storm_pick_condition:
            storm_pick_condition.notify_all()
        with tornado_pick_condition:
            tornado_pick_condition.notify_all()
    if control["player_mode"]:
        control["autoplay"] = False
        start_player_round_if_enabled()
    snapshot = publish_state()
    return jsonify({"ok": True, "running": control["player_mode"], "state": snapshot})


@app.post("/api/player_bet")
def api_player_bet():
    body = request.get_json(silent=True) or {}
    try:
        with state_lock:
            source_state_code = GAME_STATES[state["game_state"]][0]
            if (
                not control["player_mode"]
                or not state["player_round"]
                or source_state_code != GAME_STATES["BETTING_OPEN"][0]
            ):
                raise RuntimeError("betting is closed")
            if body.get("clear"):
                state["bets"] = {name: 0.0 for name in BET_OPTIONS}
            else:
                option = normalize_segment(body.get("option"))
                amount = int(body.get("amount", 0))
                if amount not in (1, 5, 10, 50, 100, 500):
                    raise ValueError("invalid chip value")
                state["bets"][option] += amount
            state["sequence"] += 1
            state["updated_at"] = datetime.now(timezone.utc).isoformat()
        snapshot = publish_state()
        return jsonify({"ok": True, "state": snapshot})
    except (RuntimeError, TypeError, ValueError) as exc:
        return jsonify({"ok": False, "error": str(exc)}), 409


@app.post("/api/backv2/bet")
def api_backv2_bet():
    body = request.get_json(silent=True) or {}
    try:
        backv2_url = str(body.get("backv2_url") or BACKV2_URL).strip().rstrip("/")
        user_key = str(body.get("user_key") or "").strip()
        table_id = str(body.get("table_id") or BACKV2_TABLE_ID).strip()
        raw_positions = body.get("positions") or {}

        if not backv2_url.startswith(("http://", "https://")):
            raise ValueError("BackV2 URL must start with http:// or https://")
        if not user_key:
            raise ValueError("BackV2 userKey is required")
        if not table_id:
            raise ValueError("BackV2 tableId is required")
        if not isinstance(raw_positions, dict):
            raise ValueError("positions must be an object")

        positions: dict[str, float | int] = {}
        for position, raw_amount in raw_positions.items():
            amount = float(raw_amount)
            if amount <= 0:
                continue
            positions[str(position)] = int(amount) if amount.is_integer() else amount

        if not positions:
            raise ValueError("place at least one wager before submitting")

        total = round(sum(float(amount) for amount in positions.values()), 4)
        payload = {
            "id": body.get("id") or f"gt-sim-{state['game_number']}-{time.time_ns()}",
            "tableId": table_id,
            "total": total,
            "userKey": user_key,
            "betDetails": {"positions": positions},
        }
        upstream_request = UrlRequest(
            f"{backv2_url}/game-session/bet",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        with urlopen(upstream_request, timeout=8) as response:
            response_body = response.read().decode("utf-8")
            backv2_response = json.loads(response_body) if response_body else {}

        error_code = backv2_response.get("errorCode")
        accepted = error_code in (None, 0)
        return jsonify(
            {
                "ok": True,
                "accepted": accepted,
                "request": payload,
                "response": backv2_response,
            }
        )
    except HTTPError as exc:
        error_body = exc.read().decode("utf-8", errors="replace")
        return jsonify(
            {
                "ok": False,
                "error": f"BackV2 returned HTTP {exc.code}",
                "response": error_body,
            }
        ), 502
    except URLError as exc:
        return jsonify({"ok": False, "error": f"Cannot reach BackV2: {exc.reason}"}), 502
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400


def accept_storm_pick(raw_index: object) -> bool:
    global storm_pending_choice
    try:
        index = int(raw_index)
    except (TypeError, ValueError):
        return False
    with storm_pick_condition:
        with state_lock:
            selection_open = state["storm_selection_open"]
        if not selection_open or storm_pending_values is None or not 0 <= index < 3:
            return False
        if storm_pending_choice is not None:
            return False
        storm_pending_choice = index
        storm_pick_condition.notify_all()
        return True


@app.post("/api/storm_pick")
def api_storm_pick():
    body = request.get_json(silent=True) or {}
    accepted = accept_storm_pick(body.get("cloud"))
    return jsonify({"ok": accepted, "error": None if accepted else "cloud selection is not open"}), (202 if accepted else 409)


def accept_tornado_pick(index: object, round_id: object) -> bool:
    global tornado_pending_choice
    if type(index) is not int:
        return False
    with tornado_pick_condition:
        with state_lock:
            selection_open = (
                state["game_state"] == "BONUS_ACTIVE"
                and state["active_bonus"] == "TORNADO"
                and state["tornado_selection_open"]
                and state["tornado_phase"] == "CHOOSE"
                and state["tornado_round_id"] == round_id
            )
        if not selection_open or tornado_pending_tiles is None or round_cancel_event.is_set():
            return False
        if not 0 <= index < len(tornado_pending_tiles) or tornado_pending_choice is not None:
            return False
        tornado_pending_choice = index
        tornado_pick_condition.notify_all()
        return True


@app.post("/api/tornado_pick")
def api_tornado_pick():
    body = request.get_json(silent=True) or {}
    accepted = accept_tornado_pick(body.get("tile"), body.get("round_id"))
    return jsonify({"ok": accepted, "error": None if accepted else "tile selection is not open or already received"}), (202 if accepted else 409)


@app.post("/api/tornado_variant")
def api_tornado_variant():
    body = request.get_json(silent=True) or {}
    variant = body.get("variant")
    if variant not in ("GRID", "CRASH"):
        return jsonify({"ok": False, "error": "choose GRID or CRASH"}), 400
    with control_lock:
        if control["busy"] or control["autoplay"] or control["player_mode"]:
            return jsonify({"ok": False, "error": "stop automatic play and finish the round before switching"}), 409
        snapshot = set_state(tornado_variant=variant)
    return jsonify({"ok": True, "state": snapshot})


def accept_tornado_cashout(round_id: object) -> bool:
    with state_lock:
        if (
            active_crash is None
            or active_crash.round_id != round_id
            or state["game_state"] != "BONUS_ACTIVE"
            or state["active_bonus"] != "TORNADO"
            or state["tornado_variant"] != "CRASH"
            or round_cancel_event.is_set()
        ):
            return False
        accepted = active_crash.cashout(time.monotonic())
        set_state(crash=active_crash.snapshot())
        return accepted


@app.post("/api/tornado_cashout")
def api_tornado_cashout():
    body = request.get_json(silent=True) or {}
    accepted = accept_tornado_cashout(body.get("round_id"))
    return jsonify({"ok": accepted, "error": None if accepted else "cashout is closed or already received"}), (202 if accepted else 409)


@app.post("/api/state")
def api_set_state():
    try:
        return jsonify(apply_manual_state(request.get_json(silent=True) or {}))
    except (RuntimeError, TypeError, ValueError) as exc:
        return jsonify({"ok": False, "error": str(exc)}), 409


@app.get("/api/tcp_config")
def api_tcp_config():
    return jsonify(tcp_server.status())


@app.post("/api/tcp_config")
def api_set_tcp_config():
    body = request.get_json(silent=True) or {}
    try:
        host = str(body.get("bind_host", tcp_server.host)).strip()
        port = int(body.get("port", tcp_server.port))
        enabled = bool(body.get("enabled", tcp_server.enabled))
        if not host:
            raise ValueError("bind host is required")
        if not 1 <= port <= 65535:
            raise ValueError("TCP port must be between 1 and 65535")
        tcp_server.reconfigure(host, port, enabled)
        time.sleep(0.05)
        return jsonify({"ok": tcp_server.last_error is None, **tcp_server.status()})
    except (TypeError, ValueError) as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400


@app.get("/api/events")
def api_events():
    events: queue.Queue = queue.Queue(maxsize=64)

    @stream_with_context
    def stream():
        with subscriber_lock:
            subscribers.add(events)
        try:
            yield f"event: state\ndata: {json.dumps(browser_snapshot())}\n\n"
            while True:
                try:
                    event, payload = events.get(timeout=15)
                    yield f"event: {event}\ndata: {json.dumps(payload)}\n\n"
                except queue.Empty:
                    yield ": keepalive\n\n"
        finally:
            with subscriber_lock:
                subscribers.discard(events)

    return Response(
        stream(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    tcp_server.start()
    threading.Thread(target=autoplay_worker, daemon=True, name="gt-autoplay").start()
    print(f"Golden Tornado simulator: http://{WEB_HOST}:{WEB_PORT}")
    print(f"TCP NDJSON feed + commands: {TCP_HOST}:{TCP_PORT}")
    app.run(host=WEB_HOST, port=WEB_PORT, threaded=True, use_reloader=False)
