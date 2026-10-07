# Project checks

- Backend: `python -B -m unittest discover -s tests -v`.
- Tornado frontend suites: `node --test tests/test_tornado_ui.js tests/test_crash_ui.js tests/test_tornado_fx.js`.
- Frontend syntax: `node --check static/js/app.js`, `node --check static/js/crash.js`, and `node --check static/js/tornado-fx.js`.
- The frontend suites use Node DOM stubs. They do not verify rendered CSS or animations.

# Tornado variants

- GRID remains the default. The selected variant applies to direct TORNADO bonuses; GOLDEN_TORNADO remains separate.
- WIND does not respin. Its covered stake is copied onto every outcome in the following normal round, including WIND so coverage can carry forward again.
- Crash timing is server-authoritative and uses real monotonic time, independent of the wheel speed setting. Keep the random target out of snapshots until the crash or 50X cap.
- Crash awards may be decimal multipliers or zero. Do not pass these through the integer grid award validator.
- This is a shared single-round simulator, not a per-player crash wagering service. Crash cash-out does not submit a BackV2 wager.
