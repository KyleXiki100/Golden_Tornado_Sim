"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { BackendControls } = require("../static/js/backend-controls.js");

function fixture() {
  const nodes = {};
  const node = id => nodes[id] ||= {
    value: "", textContent: "", disabled: false,
    addEventListener(event, callback) { this[event] = callback; },
  };
  node("backendForceSegment").value = "GOLDEN_TORNADO";
  node("backendStakeGOLDEN_TORNADO").value = "10";
  const requests = [];
  const controls = new BackendControls({
    document: { getElementById: node },
    postJson: async (url, body) => { requests.push({ url, body }); return { accepted: true, response: { balance: 900 } }; },
    requestId: () => "test-request-id",
  });
  const context = {
    connected: true,
    connection: { origin: "http://127.0.0.1:14205", code: "test-session", tableId: "567" },
    state: { state: 2, roundId: 101, sourceRound: 12, timestamp: 1000 },
  };
  controls.update(context);
  controls.updateSource({ game_number: 12, round_started_at: "1970-01-01T00:00:00.500Z", game_state: "BETTING_OPEN", tcp: { running: true, enabled: true, clients: 1 }, busy: false, autoplay: false, player_mode: false }, true);
  return { controls, node, context, requests };
}

test("bets use the actual backend session and are sent only on an explicit click", async () => {
  const { controls, node, requests } = fixture();
  assert.equal(requests.length, 0);
  await controls.submitBet();
  assert.equal(requests[0].url, "/api/backv2/bet");
  assert.deepEqual(requests[0].body, {
    id: "test-request-id", backv2_url: "http://127.0.0.1:14205", user_key: "test-session",
    table_id: "567", positions: { GOLDEN_TORNADO: 10 },
  });
  assert.match(node("backendBetReceipt").textContent, /accepted/i);
  assert.equal(node("backendSubmitBet").disabled, true);
  await controls.submitBet();
  assert.equal(requests.length, 1);
});

test("closed betting, disconnects and non-finite stakes cannot submit", async () => {
  const { controls, node, context, requests } = fixture();
  controls.update({ ...context, state: { state: 3, roundId: 101 } });
  await controls.submitBet();
  controls.update({ ...context, connected: false });
  await controls.submitBet();
  controls.update(context);
  for (const amount of ["Infinity", "NaN", "-1", "0"]) {
    node("backendStakeGOLDEN_TORNADO").value = amount;
    await controls.submitBet();
  }
  assert.equal(requests.length, 0);
});

test("in-flight and uncertain submissions cannot be retried or leak into later rounds", async () => {
  const { controls, node, context, requests } = fixture();
  let reject;
  controls.postJson = (url, body) => {
    requests.push({ url, body });
    return new Promise((_, rejectRequest) => { reject = rejectRequest; });
  };
  const pending = controls.submitBet();
  await controls.submitBet();
  assert.equal(requests.length, 1);
  reject(new Error("connection lost"));
  await pending;
  assert.match(node("backendBetReceipt").textContent, /unknown|unconfirmed/i);
  controls.update({ ...context, connected: false });
  controls.update(context);
  assert.equal(node("backendSubmitBet").disabled, true);
  controls.update({ ...context, state: { ...context.state, roundId: 102 } });
  assert.equal(node("backendSubmitBet").disabled, false);
});

test("explicit backend rejection is shown and permits a corrected wager", async () => {
  const { controls, node } = fixture();
  controls.postJson = async () => ({ accepted: false, response: { errorCode: 15, message: "Betting is closed" } });
  await controls.submitBet();
  assert.match(node("backendBetReceipt").textContent, /rejected.*15/i);
  assert.equal(node("backendSubmitBet").disabled, false);
});

test("normal rounds use the same source endpoint without a forced result", async () => {
  const { controls, requests } = fixture();
  await controls.startRound();
  assert.deepEqual(requests, [{ url: "/api/backend_round", body: {} }]);
});

test("betting closes with the simulator and never uses an unrelated backend round", async () => {
  const { controls, context, requests } = fixture();
  controls.updateSource({ ...controls.source, game_state: "BETTING_CLOSED" }, true);
  await controls.submitBet();
  controls.updateSource({ ...controls.source, game_state: "BETTING_OPEN", game_number: 13 }, true);
  controls.update(context);
  await controls.submitBet();
  assert.equal(requests.length, 0);
});

test("forced rounds use the local TCP source without supplying an RNG multiplier or bet", async () => {
  const { controls, requests } = fixture();
  await controls.forceRound();
  assert.deepEqual(requests, [{ url: "/api/backend_round", body: { forced_segment: "GOLDEN_TORNADO" } }]);
});

test("force controls require a backend session, an idle source and a TCP client", async () => {
  const { controls, context, requests } = fixture();
  controls.update({ ...context, connected: false });
  await controls.forceRound();
  controls.update(context);
  for (const extra of [{ busy: true }, { autoplay: true }, { player_mode: true }, { tcp: { clients: 0 } }]) {
    controls.updateSource({ tcp: { running: true, enabled: true, clients: 1 }, ...extra }, true);
    await controls.forceRound();
  }
  assert.equal(requests.length, 0);
});

test("stopping automatic rounds is separate and does not cancel the active round", async () => {
  const { controls, requests } = fixture();
  controls.updateSource({ busy: true, autoplay: true }, true);
  await controls.stopAuto();
  assert.deepEqual(requests, [{ url: "/api/backend_round", body: { action: "stop_auto" } }]);
});
