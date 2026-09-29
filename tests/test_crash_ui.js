"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "../static/js/crash.js"), "utf8");

function fixture() {
  const nodes = {};
  const node = id => nodes[id] ||= {
    textContent: "", style: {}, disabled: false, hidden: false, classes: new Set(),
    classList: {
      toggle(name, on) { if (on) node(id).classes.add(name); else node(id).classes.delete(name); },
      remove(name) { node(id).classes.delete(name); },
    },
    addEventListener(event, handler) { this[event] = handler; },
  };
  const state = {
    sequence: 1, tornado_variant: "CRASH", busy: true, active_bonus: "TORNADO", game_state_code: 6,
    bets: { TORNADO: 2 }, wind_distributed_bets: { TORNADO: 3 },
    crash: { round_id: "1-20", phase: "INTRO", multiplier: 1, cashout_multiplier: null, cashout_open: false },
  };
  const context = vm.createContext({
    document: { getElementById: node, querySelector: () => null },
    currentState: state,
    tornadoAtmosphere: { update(state) { this.state = state; } },
    setText(id, text) { node(id).textContent = text; },
    sourceStateCode: state => state.game_state_code,
    EGoldenTornadoSourceState: { PAUSED: 99 },
    money: value => `€${value.toFixed(2)}`,
    postJson: async () => ({ ok: true }),
    updateState(next) { context.currentState = next; context.updateCrash(next); },
  });
  vm.runInContext(source, context);
  function render(changes = {}, crashChanges = {}) {
    Object.assign(state, changes);
    Object.assign(state.crash, crashChanges);
    context.updateCrash(state);
  }
  render();
  return { nodes, context, state, render };
}

test("intro, live, cashout and crash states keep the correct payout", () => {
  const { nodes, render } = fixture();
  assert.equal(nodes.crashGame.hidden, false);
  assert.equal(nodes.crashCashout.disabled, true);
  render({}, { phase: "RUNNING", multiplier: 2.34, cashout_open: true });
  assert.equal(nodes.crashCashout.disabled, false);
  assert.equal(nodes.crashMultiplier.textContent, "2.34×");
  assert.equal(nodes.crashCashoutValue.textContent, "€11.70");
  render({}, { cashout_multiplier: 2.34, cashout_open: false });
  assert.equal(nodes.crashCashout.disabled, true);
  assert.equal(nodes.crashReceipt.textContent, "RETURN LOCKED · €11.70");
  render({}, { phase: "CRASHED", multiplier: 4.56 });
  assert.equal(nodes.crashGame.className, "crash-game crashed cashed-out");
  assert.equal(nodes.crashCashoutValue.textContent, "2.34×");
  assert.equal(nodes.crashPrompt.textContent, "Safe! 2.34× locked.");
});

test("loss and 50X automatic cashout are distinct", () => {
  const { nodes, render } = fixture();
  render({}, { phase: "CRASHED", multiplier: 3.12 });
  assert.equal(nodes.crashCashoutValue.textContent, "0.00×");
  assert.equal(nodes.crashReceipt.hidden, true);
  assert.match(nodes.crashPrompt.textContent, /No cash-out, no return/);
  render({}, { phase: "CAPPED", multiplier: 50, cashout_multiplier: 50 });
  assert.equal(nodes.crashBoom.textContent, "MAX POWER");
  assert.equal(nodes.crashProgress.style.width, "100%");
  assert.equal(nodes.crashReceipt.textContent, "RETURN LOCKED · €250.00 · AUTO CASH-OUT");
});

test("cashout sends only the round token and locks repeated clicks", async () => {
  const { nodes, context, render } = fixture();
  const requests = [];
  context.postJson = async (url, body) => requests.push({ url, ...body });
  render({}, { phase: "RUNNING", multiplier: 2.34, cashout_open: true });
  await nodes.crashCashout.click();
  render();
  await nodes.crashCashout.click();
  assert.deepEqual(requests, [{ url: "/api/tornado_cashout", round_id: "1-20" }]);
  assert.equal(nodes.crashCashout.disabled, true);
});

test("cashout request failure permits retry while live", async () => {
  const { nodes, context, render } = fixture();
  context.postJson = async () => { throw new Error("Network interrupted"); };
  render({}, { phase: "RUNNING", cashout_open: true });
  await nodes.crashCashout.click();
  assert.equal(nodes.crashCashout.disabled, false);
  assert.equal(nodes.crashError.textContent, "Network interrupted");
});

test("disconnect, pause, next round and leaving the bonus disable cashout", () => {
  const { nodes, context, render } = fixture();
  render({}, { phase: "RUNNING", cashout_open: true });
  context.setCrashConnection(false);
  assert.equal(nodes.crashCashout.disabled, true);
  assert.match(nodes.crashPrompt.textContent, /Reconnecting/);
  context.setCrashConnection(true);
  assert.equal(nodes.crashCashout.disabled, false);
  render({ game_state_code: 99 });
  assert.equal(nodes.crashGame.hidden, true);
  assert.equal(nodes.crashCashout.disabled, true);
  render({ game_state_code: 6 }, { round_id: "2-30", phase: "INTRO", cashout_open: false });
  assert.equal(nodes.crashCashout.disabled, true);
  render({ active_bonus: null });
  assert.equal(nodes.crashGame.hidden, true);
  assert(!nodes.wheelStage.classes.has("crash-active"));
});

test("cycle button preserves both games and locks in active or automatic rounds", async () => {
  const { nodes, context, state, render } = fixture();
  assert.equal(nodes.cycleTornado.disabled, true);
  render({ busy: false });
  const variants = [];
  context.postJson = async (url, body) => {
    assert.equal(url, "/api/tornado_variant");
    variants.push(body.variant);
    Object.assign(state, { sequence: state.sequence + 1, tornado_variant: body.variant });
    return { state };
  };
  await nodes.cycleTornado.click();
  assert.equal(nodes.tornadoVariantName.textContent, "Tile Hunt");
  await nodes.cycleTornado.click();
  assert.equal(nodes.tornadoVariantName.textContent, "Crash");
  assert.deepEqual(variants, ["GRID", "CRASH"]);
  for (const flag of ["autoplay", "player_mode", "busy"]) {
    render({ [flag]: true });
    assert.equal(nodes.cycleTornado.disabled, true);
    render({ [flag]: false });
  }
});

test("failed switch preserves the current game and shows a local error", async () => {
  const { nodes, context, render } = fixture();
  render({ busy: false });
  context.postJson = async () => { throw new Error("Round already started"); };
  await nodes.cycleTornado.click();
  assert.equal(nodes.tornadoVariantName.textContent, "Crash");
  assert.equal(nodes.tornadoVariantError.textContent, "Round already started");
  assert.equal(nodes.cycleTornado.disabled, false);
});
