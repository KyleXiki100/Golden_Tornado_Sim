# Golden Tornado trial simulator

For server, GitLab CI, PM2, Nginx, DNS, and HTTPS setup, see
[`DEPLOYMENT.md`](DEPLOYMENT.md).

A web-based simulator for the trial game logic in `GOLDEN TORNADO GAME LOGIC.docx`. It models the 54-segment wheel, all four bonus features, simple test bets, payout settlement, forced outcomes, autoplay, manual protocol states, and a bidirectional **TCP** feed. It does not use UDP.

## Run

Python 3.10 or newer is recommended.

```powershell
python -m pip install -r requirements.txt
python app.py
```

Open `http://localhost:7654`. The TCP server listens on `0.0.0.0:9999` by default. These values can be changed with `GT_WEB_HOST`, `GT_WEB_PORT`, `GT_TCP_HOST`, and `GT_TCP_PORT`; the TCP bind address and port can also be changed in the web UI.

Use **Force Play** when testing a selected outcome through the normal round sequence. Unlike the quick Studio preview, it keeps betting open for 15 seconds before closing bets and spinning the wheel. It runs one requested round at a time and does not enable Player autoplay.

## TCP framing

TCP is a byte stream, so every message is framed as one UTF-8 JSON object followed by `\n` (NDJSON). A client keeps its connection open and receives:

- a complete `GameState` as soon as it connects;
- a `GameState` after each state transition;
- `WheelSpin`, `TowerStart`, and error events as they occur.

The protocol version is deliberately named `GT-TRIAL-1`, because the source document does not define official field names, codes, or a transport format. Example state:

```json
{"ProtocolVersion":"GT-TRIAL-1","MessageType":"GameState","Sequence":12,"GameNumber":"0001","GameState":"6","GameStateName":"Bonus Active","BaseResult":"WIND","ActiveBonus":"WIND","FinalResult":null,"WindDistributedBets":{"1X":20,"2X":20,"5X":20,"10X":20,"WIND":20,"STORM":20,"TORNADO":20,"GOLDEN_TORNADO":20},"TowerMultiplier":null,"WinMultiplier":0,"WheelPosition":31,"Direction":"CW","Settlement":null,"Timestamp":"2026-08-06T12:00:00+00:00"}
```

TCP clients can send commands on the same connection, also terminated by a newline:

```json
{"cmd":"get_state"}
{"cmd":"spin","forced_segment":"WIND","forced_final":"2X","bets":{"WIND":10,"2X":10},"speed":0.35}
{"cmd":"spin","forced_segment":"TORNADO","forced_bonus_multiplier":50}
{"cmd":"spin","forced_segment":"1X","full_sequence":true}
{"cmd":"autoplay","running":true}
{"cmd":"set_state","game_state":"PAYOUT","base_result":"10X","winning_multiplier":10}
```

Use `python tcp_test_client.py` to watch the feed and enter commands interactively.

## Implemented trial rules

The wheel uses the documented distribution exactly:

| Segment | Count |
|---|---:|
| 1X | 18 |
| 2X | 12 |
| 5X | 8 |
| 10X | 5 |
| WIND | 4 |
| STORM | 3 |
| TORNADO | 3 |
| GOLDEN TORNADO | 1 |

- **WIND:** copies the player's WIND stake onto every betting outcome, visibly marking all eight bet tiles. Its full-wheel respin therefore always has a covered result; copied bonus bets enter that bonus, and another WIND starts another covered respin. The copied stake is promotional coverage and does not increase the player's total stake.
- **STORM:** reveals three cloud multipliers that always total `15X`, then a tornado scrambles them. The player picks one hidden cloud and that multiplier pays the STORM bet.
- **TORNADO:** shows a 10×10 grid of Lightning, Wind, Clouds, Rain, and Tornado tiles. Each tile independently receives a uniformly random whole-number multiplier from `1X` to `50X`. The grid appears first, reveals its multipliers for at least three seconds, then hides and scrambles the tiles. The player picks one tile and its assigned multiplier pays the TORNADO bet. A forced bonus value assigns that value to every tile for deterministic testing.
- **GOLDEN TORNADO:** awards one of `50X, 100X, ... 500X` to the GOLDEN TORNADO bet.
- Multipliers are treated as gross returns (`€10 × 5 = €50` returned).

During a WIND respin, both a matching direct bet and the copied WIND stake pay. Standard results use their ordinary multiplier; copied bonus results use the multiplier awarded by that feature. STORM and TORNADO are interactive pick features; if no choice arrives within 20 seconds, the simulator makes a random selection so the round can complete. Tornado picks can also be sent as `{"cmd":"tornado_pick","tile":42,"round_id":"<TornadoRoundId>"}`, using a zero-based tile index and the current `TornadoRoundId` from the state feed. Hidden multipliers are not sent to the browser or TCP clients after scrambling; the selected award remains available as `TowerMultiplier` for settlement compatibility.

## Tests

```powershell
python -B -m unittest discover -s tests -v
node --test tests/test_tornado_ui.js
node --check static/js/app.js
```

The frontend interaction tests use Node's built-in test runner with DOM stubs, not a full browser. Use `-B` for Python tests to avoid updating the repository's tracked bytecode caches.
