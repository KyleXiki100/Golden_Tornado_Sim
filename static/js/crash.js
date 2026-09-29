"use strict";

let crashPendingRound = null;
let lastCrashRound = null;
let variantPending = false;
let crashConnected = true;

function updateTornadoVariant(state) {
  const crash = state.tornado_variant === "CRASH";
  const locked = state.busy || state.autoplay || state.player_mode;
  setText("tornadoVariantName", crash ? "Crash" : "Tile Hunt");
  setText("tornadoVariantCount", crash ? "02 / 02" : "01 / 02");
  const button = document.getElementById("cycleTornado");
  button.textContent = `Switch to ${crash ? "Tile Hunt" : "Crash"} ↔`;
  button.disabled = Boolean(locked || variantPending);
  setText("tornadoVariantHelp", locked
    ? "Finish the round and stop Autoplay / leave Player view to switch."
    : "Switch the Tornado bonus game before starting a round. Other bonuses stay the same.");
  const group = document.querySelector('optgroup[label^="Tornado"]');
  if (group) group.label = crash ? "Tornado (forced crash point; 50X auto-cashes out)" : "Tornado (all tiles use forced value)";
}

function updateCrash(state) {
  updateTornadoVariant(state);
  const game = document.getElementById("crashGame");
  const crash = state.crash;
  const active = state.active_bonus === "TORNADO" && Boolean(crash)
    && sourceStateCode(state) !== EGoldenTornadoSourceState.PAUSED;
  game.hidden = !active;
  document.getElementById("wheelStage").classList.toggle("crash-active", active);
  tornadoAtmosphere.update(active ? crash : null);
  const button = document.getElementById("crashCashout");
  if (!active) {
    button.disabled = true;
    crashPendingRound = null;
    lastCrashRound = null;
    return;
  }
  if (lastCrashRound !== crash.round_id) {
    crashPendingRound = null;
    setText("crashError", "");
    document.getElementById("eventAnnouncer").classList.remove("show");
    lastCrashRound = crash.round_id;
  }
  const phase = crash.phase.toLowerCase();
  const paid = crash.cashout_multiplier != null;
  const ended = phase === "crashed" || phase === "capped";
  const pending = crashPendingRound === crash.round_id;
  const value = Number(crash.multiplier).toFixed(2);
  game.className = `crash-game ${phase}${paid ? " cashed-out" : ""}`;
  setText("crashMultiplier", `${value}×`);
  setText("crashStatus", ended ? (phase === "capped" ? "Maximum reached" : "Crashed at") : phase === "intro" ? "Storm forming" : "Live multiplier");
  setText("crashCaption", paid ? `Locked at ${Number(crash.cashout_multiplier).toFixed(2)}×` : ended ? "The storm caught you" : "How long will you ride?");
  setText("crashBoom", phase === "capped" ? "MAX POWER" : "STORM BREAK");
  document.getElementById("crashProgress").style.width = `${Math.min(100, Math.log(Math.max(1, crash.multiplier)) / Math.log(50) * 100)}%`;
  button.disabled = !crash.cashout_open || pending || !crashConnected || ended || phase !== "running";
  setText("crashCashoutLabel", paid ? "Payout locked" : ended ? "Crashed · no payout" : pending ? "Locking payout..." : phase === "intro" ? "Get ready" : "Cash out now");
  const award = Number(crash.cashout_multiplier || 0);
  const stake = Number(state.bets?.TORNADO || 0) + Number(state.wind_distributed_bets?.TORNADO || 0);
  setText("crashCashoutValue", paid ? `${award.toFixed(2)}×` : ended ? "0.00×" : stake ? money(stake * crash.multiplier) : `${value}×`);
  const prompt = paid
    ? `Safe! ${award.toFixed(2)}× locked.${ended ? "" : " Watch the storm play out."}`
    : ended ? `Crashed at ${value}×. No cash-out, no return.`
      : phase === "intro" ? "The tornado is forming. Get ready..."
        : state.autoplay ? "Autoplay attempts to cash out at 2×."
          : "Cash out before the tornado breaks!";
  setText("crashPrompt", crashConnected ? prompt : "Connection interrupted. Reconnecting to the live round...");
  const receipt = document.getElementById("crashReceipt");
  receipt.hidden = !paid;
  receipt.textContent = `RETURN LOCKED · ${stake ? money(stake * award) : `${award.toFixed(2)}×`}${phase === "capped" && award === 50 ? " · AUTO CASH-OUT" : ""}`;
}

function setCrashConnection(connected) {
  crashConnected = connected;
  updateCrash(currentState);
}

document.getElementById("cycleTornado").addEventListener("click", async () => {
  if (document.getElementById("cycleTornado").disabled) return;
  variantPending = true;
  updateTornadoVariant(currentState);
  setText("tornadoVariantError", "");
  try {
    const result = await postJson("/api/tornado_variant", { variant: currentState.tornado_variant === "CRASH" ? "GRID" : "CRASH" });
    if (result.state.sequence >= currentState.sequence) updateState(result.state);
  } catch (error) {
    setText("tornadoVariantError", error.message);
  } finally {
    variantPending = false;
    updateTornadoVariant(currentState);
  }
});

document.getElementById("crashCashout").addEventListener("click", async () => {
  if (document.getElementById("crashCashout").disabled) return;
  const roundId = currentState.crash?.round_id;
  if (!roundId || crashPendingRound === roundId) return;
  crashPendingRound = roundId;
  setText("crashError", "");
  updateCrash(currentState);
  try {
    await postJson("/api/tornado_cashout", { round_id: roundId });
  } catch (error) {
    if (currentState.crash?.round_id === roundId) {
      crashPendingRound = null;
      updateCrash(currentState);
      setText("crashError", error.message);
    }
  }
});
