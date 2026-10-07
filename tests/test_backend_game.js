"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { BackendRound, BackendGame } = require("../static/js/backend-game.js");

function state(changes = {}) {
  return {
    state: 6, roundId: 101, sourceRound: 12, timestamp: 1000,
    baseResult: "GOLDEN_TORNADO", finalResult: null, wheelPosition: 12,
    ...changes,
  };
}

function result(profitMultiplier = 75) {
  return { profitMultiplier, purpose: `MULTIPLIER_${profitMultiplier}` };
}

test("local multiplier fields never substitute for the backend RNG result", () => {
  const round = new BackendRound("567");
  round.accept(state({ tower_multiplier: 500, winning_multiplier: 500, TowerMultiplier: 500 }));
  assert.equal(round.current.rngResult, null);
  round.accept(state({ timestamp: 1001, rngResult: result(1000) }));
  assert.deepEqual(round.current.rngResult, result(1000));
});

test("RNG is accepted only in reveal states and for the Golden Tornado bonus", () => {
  for (const code of [1, 2, 3, 4, 5, 9, 99]) {
    const round = new BackendRound("567");
    round.accept(state({ state: code, rngResult: result() }));
    assert.equal(round.current.rngResult, null);
  }
  const round = new BackendRound("567");
  round.accept(state({ baseResult: "TORNADO", rngResult: result() }));
  assert.equal(round.current.rngResult, null);
  round.accept(state({ timestamp: 1001, baseResult: "WIND", finalResult: "GOLDEN_TORNADO", state: 7, rngResult: result() }));
  assert.deepEqual(round.current.rngResult, result());
});

test("new rounds clear results and old rounds, timestamps, IDs and tables are ignored", () => {
  const round = new BackendRound("567");
  round.accept(state({ rngResult: result(), stateId: 10 }));
  assert.equal(round.accept(state({ stateId: 9, rngResult: result(50) })), false);
  assert.equal(round.accept(state({ timestamp: 999 })), false);
  assert.equal(round.accept(state({ tableId: 42 })), false);
  round.accept(state({ state: 1, roundId: 102, timestamp: 2000 }));
  assert.equal(round.current.rngResult, null);
  assert.equal(round.accept(state({ timestamp: 3000, rngResult: result() })), false);
  assert.equal(round.current.roundId, 102);
});

test("newer source timestamps survive a backend stateId counter restart", () => {
  const round = new BackendRound("567");
  round.accept(state({ rngResult: result(), stateId: 10 }));
  assert.equal(round.accept(state({ state: 8, timestamp: 2000, stateId: 1, rngResult: result() })), true);
  assert.equal(round.current.state, 8);
});

test("duplicates and completion cannot replace an already confirmed result", () => {
  const round = new BackendRound("567");
  const event = state({ rngResult: result() });
  assert.equal(round.accept(event), true);
  assert.equal(round.accept(event), false);
  round.accept(state({ state: 9, timestamp: 2000 }));
  assert.deepEqual(round.current.rngResult, result());
  assert.throws(() => round.accept(state({ state: 8, timestamp: 3000, rngResult: result(50) })), /conflicting/i);
  assert.deepEqual(round.current.rngResult, result());
});

test("malformed backend outcomes fail closed", () => {
  for (const value of [0, -1, NaN, Infinity, "75", 500, null]) {
    const round = new BackendRound("567");
    assert.throws(() => round.accept(state({ rngResult: result(value) })), /RNG/);
    assert.equal(round.current, null);
  }
  const round = new BackendRound("567");
  assert.throws(() => round.accept(state({ rngResult: { profitMultiplier: 75, purpose: "MULTIPLIER_50" } })), /RNG/);
  assert.throws(() => round.accept({ game_state: "BONUS_ACTIVE" }), /state/i);
});

function fixture(reducedMotion = false) {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      textContent: "", value: "", disabled: false, hidden: false, style: {},
      classList: { toggle() {} }, addEventListener(event, callback) { this[event] = callback; },
    });
    return nodes.get(id);
  };
  node("backendUrl").value = "http://localhost:3000";
  node("backendUserKey").value = "test-session";
  node("backendTableId").value = "567";
  const timers = new Map();
  let next = 0;
  const sockets = [];
  const game = new BackendGame({
    document: { getElementById: node },
    io(url, options) {
      const socket = { url, options, handlers: {}, on(event, callback) { this.handlers[event] = callback; }, disconnect() { this.disconnected = true; } };
      sockets.push(socket);
      return socket;
    },
    reducedMotion,
    setTimeout(callback) { timers.set(++next, callback); return next; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(callback) { timers.set(++next, callback); return next; },
    clearInterval(id) { timers.delete(id); },
  });
  game.updateSource(source());
  const flush = () => { for (const [id, callback] of [...timers]) { timers.delete(id); callback(); } };
  return { game, node, sockets, timers, flush };
}

test("a full Postman URL populates the session fields and removes the key from the URL", () => {
  const { game, node, sockets } = fixture();
  node("backendUrl").value = "http://127.0.0.1:14205?code=test-imported&tableId=789&ref=local-test";
  game.connect();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, "http://127.0.0.1:14205");
  assert.deepEqual(sockets[0].options.query, { code: "test-imported", tableId: "789", ref: "local-test" });
  assert.equal(node("backendUrl").value, "http://127.0.0.1:14205");
  assert.equal(node("backendUserKey").value, "test-imported");
  assert.equal(node("backendTableId").value, "789");
});

test("cosmetics finish on the backend result, without restarting for duplicates", () => {
  const { game, node, sockets, timers, flush } = fixture();
  game.connect();
  const socket = sockets[0];
  assert.equal(socket.options.query.code, "test-session");
  assert.equal(socket.options.query.tableId, "567");
  socket.handlers.connect();
  socket.handlers.state(state({ rngResult: result(1000) }));
  assert.notEqual(node("backendAward").textContent, "1000X");
  const count = timers.size;
  socket.handlers.state(state({ timestamp: 1001, rngResult: result(1000) }));
  assert.equal(timers.size, count);
  flush();
  assert.equal(node("backendAward").textContent, "1000X");
  assert.match(node("backendResultStatus").textContent, /confirmed/i);
});

test("missing RNG never becomes a winner and payout waits for backend confirmation", () => {
  const { game, node, sockets, flush } = fixture();
  game.connect();
  sockets[0].handlers.state(state());
  flush();
  assert.equal(node("backendAward").textContent, "—");
  sockets[0].handlers.state(state({ state: 8, timestamp: 2000, winning_multiplier: 500 }));
  assert.equal(node("backendAward").textContent, "—");
  assert.match(node("backendResultStatus").textContent, /waiting/i);
});

test("disconnect cancels a pending reveal and reconnect restores only a backend result", () => {
  const { game, node, sockets, flush } = fixture();
  game.connect();
  const socket = sockets[0];
  socket.handlers.state(state({ rngResult: result() }));
  socket.handlers.disconnect();
  flush();
  assert.equal(node("backendAward").textContent, "—");
  socket.handlers.connect();
  socket.handlers["auth-data"]({ lastState: state({ rngResult: result() }) });
  flush();
  assert.equal(node("backendAward").textContent, "75X");
});

test("switching away cancels reveals and rejects late socket callbacks", () => {
  const { game, node, sockets, flush } = fixture();
  game.connect();
  const socket = sockets[0];
  socket.handlers.state(state({ rngResult: result() }));
  game.disconnect();
  socket.handlers.state(state({ timestamp: 2000, rngResult: result(50) }));
  flush();
  assert.equal(node("backendAward").textContent, "—");
  assert.equal(socket.disconnected, true);
});

test("reduced motion reveals directly and new rounds cancel old animation results", () => {
  const reduced = fixture(true);
  reduced.game.connect();
  reduced.sockets[0].handlers.state(state({ rngResult: result() }));
  assert.equal(reduced.node("backendAward").textContent, "75X");
  const { game, node, sockets, flush } = fixture();
  game.connect();
  sockets[0].handlers.state(state({ rngResult: result() }));
  sockets[0].handlers.state(state({ roundId: 102, state: 1, timestamp: 2000 }));
  flush();
  assert.equal(node("backendAward").textContent, "—");
});

test("invalid states and authentication timeout show errors without fallback", () => {
  const { game, node, sockets, flush } = fixture();
  game.connect();
  sockets[0].handlers.state(state({ rngResult: result(500) }));
  assert.match(node("backendError").textContent, /RNG/);
  assert.equal(node("backendAward").textContent, "—");
  game.connect();
  sockets[1].handlers.connect();
  flush();
  assert.match(node("backendError").textContent, /session|authentication/i);
});

test("reconnection does not reopen betting from a stale pre-disconnect state", () => {
  const { game, sockets } = fixture();
  let last;
  game.controls = { update(context) { last = context; }, text() {}, showBalance() {} };
  game.connect();
  const socket = sockets[0];
  socket.handlers.state(state({ state: 2, baseResult: null }));
  assert.equal(last.state.state, 2);
  socket.handlers.disconnect();
  socket.handlers.connect();
  socket.handlers["auth-data"]({ balance: 100 });
  assert.equal(last.connected, true);
  assert.equal(last.state, null);
  socket.handlers.state(state({ state: 2, baseResult: null }));
  assert.equal(last.state.state, 2);
});

function source(changes = {}) {
  return {
    game_number: 12, round_started_at: "1970-01-01T00:00:00.500Z", calculation_source: "BACKV2",
    game_state: "BONUS_ACTIVE", game_state_code: 6, game_state_label: "Bonus Active",
    base_result: "GOLDEN_TORNADO", final_result: null, active_bonus: "GOLDEN_TORNADO",
    wheel_position: 17, phase_copy: "Bonus feature in progress", ...changes,
  };
}

test("simulator owns the wheel and phases even when backend snapshots disagree", () => {
  const { game, sockets, flush } = fixture();
  game.connect();
  const local = source({ game_state: "WHEEL_SPINNING", game_state_code: 4, active_bonus: null, base_result: null });
  game.updateSource(local);
  sockets[0].handlers.state(state({ state: 8, wheelPosition: 3, rngResult: result() }));
  flush();
  const view = game.presentation(local);
  assert.equal(view.game_state, "WHEEL_SPINNING");
  assert.equal(view.wheel_position, 17);
  assert.equal(view.base_result, null);
  assert.equal(view.tower_multiplier, null);
});

test("matching backend award overlays the source round without local settlement", () => {
  const { game, sockets, flush } = fixture();
  game.connect();
  const local = source({ tower_multiplier: 500, winning_multiplier: 500, settlement: { total_return: 5000 } });
  game.updateSource(local);
  assert.equal(game.presentation(local).tower_multiplier, null);
  sockets[0].handlers.state(state({ rngResult: result(75) }));
  flush();
  assert.equal(game.presentation(local).tower_multiplier, 75);
  assert.equal(game.presentation(local).winning_multiplier, 75);
  assert.equal(game.presentation(local).settlement, null);
  assert.equal(game.presentation(local).wheel_position, 17);
});

test("source round changes and reused game numbers cannot reveal an old backend award", () => {
  const { game, sockets, flush } = fixture();
  game.connect();
  game.updateSource(source());
  sockets[0].handlers.state(state({ rngResult: result() }));
  const next = source({ round_started_at: "1970-01-01T00:00:03.000Z" });
  game.updateSource(next);
  flush();
  assert.equal(game.presentation(next).tower_multiplier, null);
  sockets[0].handlers.state(state({ roundId: 102, timestamp: 4000, sourceRound: 13, rngResult: result() }));
  flush();
  assert.equal(game.presentation(next).tower_multiplier, null);
});

test("late backend RNG can reveal during source payout but cannot change the phase", () => {
  const { game, sockets, flush } = fixture();
  game.connect();
  const local = source({ game_state: "PAYOUT", game_state_code: 8 });
  game.updateSource(local);
  assert.equal(game.presentation(local).tower_multiplier, null);
  sockets[0].handlers.state(state({ rngResult: result(1000) }));
  flush();
  assert.equal(game.presentation(local).tower_multiplier, 1000);
  assert.equal(game.presentation(local).game_state, "PAYOUT");
});

test("URL adapter preserves Socket.IO 2 hostname and path conventions", () => {
  const parse = require("../static/js/socket-url.js");
  const ipv6 = parse("https://[::1]:8443/socket.io/?EIO=3");
  assert.equal(ipv6.host, "::1");
  assert.equal(ipv6.port, "8443");
  assert.equal(ipv6.protocol, "https");
  assert.equal(ipv6.path, "/socket.io/");
  assert.equal(ipv6.query, "EIO=3");
});

test("browser bundle performs the legacy handshake and receives backend state", () => {
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const vm = require("node:vm");
  let ws;
  class WebSocketStub {
    constructor(url) { this.url = url; this.binaryType = "arraybuffer"; ws = this; }
    send() {}
    close() {}
  }
  const context = vm.createContext({
    URL, WebSocket: WebSocketStub, location: { protocol: "http:", host: "localhost:7654", port: "7654" },
    setTimeout() { return 1; }, clearTimeout() {},
  });
  context.self = context;
  vm.runInContext(readFileSync(join(__dirname, "../static/js/socket.io-client.bundle.js"), "utf8"), context);
  assert.equal(typeof context.io, "function");
  const socket = context.io("http://localhost:3000", {
    transports: ["websocket"], query: { code: "test-session", tableId: "567", ref: "test" },
    forceNew: true, reconnection: false,
  });
  let received;
  socket.on("state", data => { received = data; });
  const url = new URL(ws.url);
  assert.equal(url.origin, "ws://localhost:3000");
  assert.equal(url.pathname, "/socket.io/");
  assert.equal(url.searchParams.get("EIO"), "3");
  assert.equal(url.searchParams.get("code"), "test-session");
  ws.onopen();
  ws.onmessage({ data: '0{"sid":"test","upgrades":[],"pingInterval":25000,"pingTimeout":5000}' });
  ws.onmessage({ data: "40" });
  ws.onmessage({ data: `42${JSON.stringify(["state", state({ rngResult: result() })])}` });
  assert.equal(received.rngResult.profitMultiplier, 75);
  assert.equal(socket.connected, true);
  socket.disconnect();
});

test("Backend Game tab does not change simulator mode and disconnects when leaving", async () => {
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const vm = require("node:vm");
  const source = readFileSync(join(__dirname, "../static/js/app.js"), "utf8");
  const nodes = {};
  const element = () => ({
    classList: { toggle() {}, contains() { return false; } },
    setAttribute() {}, addEventListener(event, callback) { this[event] = callback; },
  });
  const tabs = ["simulator", "backend"].map(view => ({ ...element(), dataset: { view } }));
  const requests = [];
  let disconnected = 0;
  const context = vm.createContext({
    window: { BackendGame: class { disconnect() { disconnected++; } }, addEventListener() {} },
    document: { querySelectorAll: () => tabs, getElementById: id => nodes[id] ||= element(), body: element() },
    reduceMotion: false, segments: [], currentView: "simulator", backendControls: {},
    setText() {}, logLine() {}, updateState() {}, currentState: {}, showError(error) { throw error; },
    postJson: async (url, data) => requests.push({ url, data }),
  });
  vm.runInContext(source.slice(source.indexOf("const backendGame ="), source.indexOf('window.addEventListener("message"')), context);
  await tabs[1].click();
  assert.equal(requests.length, 0);
  assert.equal(nodes.backendPanel.hidden, false);
  await tabs[0].click();
  assert.equal(disconnected, 1);
  assert.equal(nodes.backendPanel.hidden, true);
});
