"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "../static/js/tornado-fx.js"), "utf8");

function fixture(reducedMotion = false) {
  let time = 0;
  let nextFrame = 0;
  const frames = new Map();
  const calls = [];
  const gradient = { addColorStop() {} };
  const ctx = new Proxy({ globalAlpha: 1 }, {
    get(target, key) {
      if (key.startsWith("create")) return () => gradient;
      return target[key] ?? ((...args) => calls.push([key, ...args]));
    },
  });
  const canvas = { clientWidth: 460, clientHeight: 435, width: 0, height: 0, getContext: () => ctx };
  const media = { matches: reducedMotion, addEventListener(event, listener) { this.listener = listener; } };
  const document = {
    hidden: false,
    getElementById: () => canvas,
    createElement: () => ({ getContext: () => ctx }),
    addEventListener(event, listener) { this.listener = listener; },
  };
  const context = vm.createContext({
    document,
    window: { matchMedia: () => media, devicePixelRatio: 3 },
    performance: { now: () => time },
    ResizeObserver: class { constructor(callback) { this.callback = callback; } observe() {} },
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  vm.runInContext(source, context);
  const fx = vm.runInContext("tornadoAtmosphere", context);
  function step(now) {
    time = now;
    const queued = [...frames.values()];
    frames.clear();
    queued.forEach(callback => callback(now));
  }
  return { fx, frames, calls, canvas, document, media, step };
}

const live = { round_id: "1", phase: "RUNNING", multiplier: 2 };

test("renderer draws a layered funnel with a capped high-DPI backing canvas", () => {
  const { fx, frames, canvas, calls, step } = fixture();
  fx.update(live);
  step(100);
  assert.equal(canvas.width, 920);
  assert.equal(canvas.height, 870);
  assert(calls.filter(call => call[0] === "drawImage").length >= 440);
  assert.equal(frames.size, 1);
  step(116);
  assert(fx.rotation > 0);
});

test("incoming ticks and cashout do not restart animation or duplicate loops", () => {
  const { fx, frames, step } = fixture();
  fx.update(live);
  step(100);
  const started = fx.phaseStarted;
  fx.update({ ...live, multiplier: 3, cashout_multiplier: 3 });
  fx.update({ ...live, multiplier: 4, cashout_multiplier: 3 });
  assert.equal(fx.phaseStarted, started);
  assert.equal(frames.size, 1);
});

test("crash renders expanding shockwaves and then stops its frame loop", () => {
  const { fx, frames, calls, step } = fixture();
  fx.update(live);
  step(100);
  fx.update({ ...live, phase: "CRASHED" });
  step(450);
  assert(calls.some(call => call[0] === "ellipse"));
  assert.equal(frames.size, 1);
  step(3500);
  assert.equal(frames.size, 0);
});

test("hidden tabs and leaving the bonus cancel rendering; returning resumes", () => {
  const { fx, frames, document, step } = fixture();
  fx.update(live);
  step(100);
  document.hidden = true;
  document.listener();
  assert.equal(frames.size, 0);
  document.hidden = false;
  document.listener();
  assert.equal(frames.size, 1);
  fx.update(null);
  assert.equal(frames.size, 0);
});

test("reduced motion uses a static funnel and static finale without a frame loop", () => {
  const { fx, frames, media, step } = fixture(true);
  fx.update(live);
  step(100);
  assert.equal(frames.size, 0);
  assert.equal(fx.rotation, 0);
  fx.update({ ...live, phase: "CAPPED", multiplier: 50 });
  step(200);
  assert.equal(frames.size, 0);
  media.matches = false;
  media.listener();
  assert.equal(frames.size, 1);
});

test("new rounds reset the timeline and resized canvases update their backing size", () => {
  const { fx, canvas, step } = fixture();
  fx.update(live);
  step(100);
  step(150);
  assert(fx.rotation > 0);
  fx.update({ ...live, round_id: "2", phase: "INTRO" });
  assert.equal(fx.rotation, 0);
  assert.equal(fx.started, 150);
  canvas.clientWidth = 320;
  step(160);
  assert.equal(canvas.width, 640);
});
