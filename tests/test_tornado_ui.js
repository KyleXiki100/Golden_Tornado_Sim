"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "../static/js/app.js"), "utf8");

function element() {
  const attributes = {};
  const classes = new Set();
  const children = {};
  return {
    attributes, classes, dataset: {}, textContent: "", hidden: false, disabled: true,
    classList: {
      toggle(name, active) { if (active) classes.add(name); else classes.delete(name); },
      remove(name) { classes.delete(name); },
    },
    setAttribute(name, value) { attributes[name] = value; },
    querySelector(name) { return children[name] ||= element(); },
    addEventListener(name, callback) { this[name] = callback; },
  };
}

function fixture(reducedMotion = false) {
  const nodes = {};
  const buttons = Array.from({ length: 100 }, (_, index) => {
    const button = element();
    button.dataset.tile = String(index);
    return button;
  });
  const intervals = new Map();
  let timer = 0;
  const context = vm.createContext({
    document: { getElementById(id) { return nodes[id] ||= element(); } },
    tornadoButtons: buttons,
    weatherIcons: ["LIGHTNING", "WIND", "CLOUDS", "RAIN", "TORNADO"],
    lastTornadoPhase: "", tornadoPickRound: null, tornadoScrambleTimer: null,
    reduceMotion: reducedMotion, hasRenderedState: true,
    EGoldenTornadoSourceState: { PAUSED: 99 }, sourceStateCode: state => state.game_state_code,
    setInterval(callback) { intervals.set(++timer, callback); return timer; },
    clearInterval(id) { intervals.delete(id); },
    setText(id, value) { (nodes[id] ||= element()).textContent = value; },
    launchConfetti() {}, logLine() {},
    postJson: async () => ({ ok: true }),
  });
  vm.runInContext(source.slice(source.indexOf("function setWeatherIcon("), source.indexOf("function updateState(")), context);
  vm.runInContext(source.slice(source.indexOf("tornadoButtons.forEach(button => {\n  button.addEventListener"), source.indexOf("function updateForcedBonusOptions(")), context);
  const state = {
    active_bonus: "TORNADO", game_state_code: 6, tornado_round_id: "1-20",
    tornado_phase: "INTRO", tornado_selection_open: false, tornado_choice: null, tower_multiplier: null,
    tornado_tiles: Array.from({ length: 100 }, (_, index) => ({ icon: context.weatherIcons[index % 5], multiplier: index % 50 + 1 })),
  };
  const render = changes => {
    Object.assign(state, changes);
    context.currentState = state;
    context.updateTornado(state);
  };
  return { nodes, buttons, context, state, render, intervals };
}

test("grid reveals values only in reveal and result phases", () => {
  const { render, buttons, nodes } = fixture();
  render({});
  assert.equal(nodes.tornadoGame.hidden, false);
  assert(buttons.every(button => button.disabled && button.querySelector("span").textContent === ""));
  render({ tornado_phase: "REVEAL" });
  assert.equal(buttons[49].querySelector("span").textContent, "50X");
  assert(buttons.every(button => button.disabled));
  render({ tornado_phase: "CHOOSE", tornado_selection_open: true });
  assert(buttons.every(button => !button.disabled && button.querySelector("span").textContent === ""));
  assert(!buttons[49].attributes["aria-label"].includes("50X"));
  render({ tornado_phase: "RESULT", tornado_choice: 49, tower_multiplier: 50, tornado_selection_open: false });
  assert.equal(buttons.filter(button => button.classes.has("selected")).length, 1);
  assert(buttons[49].classes.has("selected"));
  assert(buttons.every(button => button.disabled));
  assert.equal(nodes.tornadoPrompt.textContent, "You picked 50X");
});

test("scramble animation starts once and stops when picking or cancelling", () => {
  const { render, intervals, nodes } = fixture();
  render({ tornado_phase: "SCRAMBLING" });
  render({});
  assert.equal(intervals.size, 1);
  render({ tornado_phase: "CHOOSE", tornado_selection_open: true });
  assert.equal(intervals.size, 0);
  render({ tornado_phase: "SCRAMBLING" });
  render({ game_state_code: 99 });
  assert.equal(intervals.size, 0);
  assert.equal(nodes.tornadoGame.hidden, true);
  assert(!nodes.wheelStage.classes.has("tornado-active"));
});

test("reduced motion does not run the scramble timer", () => {
  const { render, intervals } = fixture(true);
  render({ tornado_phase: "SCRAMBLING" });
  assert.equal(intervals.size, 0);
});

test("click submits the tile and round token once and keeps all buttons locked", async () => {
  const { render, context, buttons } = fixture();
  const requests = [];
  context.postJson = async (url, body) => { requests.push({ url, ...body }); };
  render({ tornado_phase: "CHOOSE", tornado_selection_open: true });
  await buttons[42].click();
  render({});
  await buttons[43].click();
  assert.deepEqual(requests, [{ url: "/api/tornado_pick", tile: 42, round_id: "1-20" }]);
  assert(buttons.every(button => button.disabled));
});

test("failed pick allows retry and displays an error inside the grid", async () => {
  const { render, context, buttons, nodes } = fixture();
  context.postJson = async () => { throw new Error("Connection interrupted"); };
  render({ tornado_phase: "CHOOSE", tornado_selection_open: true });
  await buttons[5].click();
  assert(buttons.every(button => !button.disabled));
  assert.equal(nodes.tornadoError.textContent, "Connection interrupted");
});
