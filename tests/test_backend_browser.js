"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright-core");

const origin = process.env.GT_TEST_ORIGIN || "http://127.0.0.1:7655";

test("browser connects, forces source rounds, bets and reveals only backend RNG", async () => {
  const browser = await chromium.launch({ channel: process.env.GT_TEST_BROWSER || "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    const requests = [];
    page.on("pageerror", error => errors.push(error.stack));
    await page.addInitScript(() => {
      window.EventSource = class {
        constructor() {
          this.listeners = {};
          setTimeout(() => {
            const source = JSON.parse(document.getElementById("initialState").textContent);
            source.tcp = { running: true, enabled: true, clients: 1, port: 9999 };
            source.busy = false;
            source.autoplay = false;
            source.player_mode = false;
            this.listeners.open?.({});
            this.listeners.state?.({ data: JSON.stringify(source) });
          }, 30);
        }
        addEventListener(event, callback) { this.listeners[event] = callback; }
      };
    });
    await page.route("**/api/**", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const path = new URL(route.request().url()).pathname;
      requests.push({ path, body: route.request().postDataJSON() });
      await route.fulfill({ json: path === "/api/backv2/bet"
        ? { ok: true, accepted: true, response: { balance: 990 } } : { ok: true } });
    });
    let backendSocket;
    const backendState = { state: 9, roundId: 101, sourceRound: 12, timestamp: 1000, baseResult: "1X", finalResult: null, wheelPosition: 0 };
    const send = (event, payload) => backendSocket.send(`42${JSON.stringify([event, payload])}`);
    await page.routeWebSocket("ws://127.0.0.1:14205/**", socket => {
      backendSocket = socket;
      const url = new URL(socket.url());
      assert.equal(url.searchParams.get("code"), "test-browser-session");
      assert.equal(url.searchParams.get("tableId"), "567");
      assert.equal(url.searchParams.get("ref"), "local-test");
      socket.send('0{"sid":"mock-session","upgrades":[],"pingInterval":25000,"pingTimeout":5000}');
      socket.send("40");
      send("auth-data", { lastState: backendState, balance: 1000 });
      socket.onMessage(message => { if (message === "2") socket.send("3"); });
    });
    await page.goto(origin);
    await page.locator('[data-view="backend"]').click();
    await page.locator("#backendUrl").fill("http://127.0.0.1:14205?code=test-browser-session&tableId=567&ref=local-test");
    await page.locator("#backendConnect").click();
    try {
      await page.waitForFunction(() => document.getElementById("backendConnectionStatus").textContent.includes("Receiving BackV2"), null, { timeout: 5000 });
    } catch {
      assert.fail(JSON.stringify({ errors, socketCreated: Boolean(backendSocket), status: await page.locator("#backendConnectionStatus").textContent(), error: await page.locator("#backendError").textContent() }));
    }
    assert.equal(await page.locator("#backendUrl").inputValue(), "http://127.0.0.1:14205");
    assert.equal(await page.locator("#backendSubmitBet").isDisabled(), true);
    assert.equal(requests.length, 0);
    await page.locator("#backendForceRound").click();
    assert.deepEqual(requests[0], { path: "/api/backend_round", body: { forced_segment: "GOLDEN_TORNADO" } });
    send("state", { ...backendState, state: 2, roundId: 102, timestamp: 2000, baseResult: null });
    await page.waitForFunction(() => !document.getElementById("backendSubmitBet").disabled);
    await page.locator("#backendStakeGOLDEN_TORNADO").fill("10");
    await page.locator("#backendSubmitBet").click();
    await page.waitForFunction(() => document.getElementById("backendBetReceipt").textContent.includes("accepted"));
    assert.equal(requests[1].path, "/api/backv2/bet");
    assert.deepEqual(requests[1].body.positions, { GOLDEN_TORNADO: 10 });
    assert.equal(await page.locator("#backendSubmitBet").isDisabled(), true);
    send("state", { ...backendState, state: 6, roundId: 102, timestamp: 3000, baseResult: "GOLDEN_TORNADO", winning_multiplier: 500 });
    await page.waitForFunction(() => !document.getElementById("backendBonus").hidden);
    assert.equal(await page.locator("#backendAward").textContent(), "—");
    send("state", { ...backendState, state: 6, roundId: 102, timestamp: 4000, baseResult: "GOLDEN_TORNADO", rngResult: { profitMultiplier: 75, purpose: "MULTIPLIER_75" } });
    await page.waitForFunction(() => document.getElementById("backendCosmetic").textContent.includes("X"));
    assert.equal(await page.locator("#backendAward").textContent(), "—");
    await page.waitForFunction(() => document.getElementById("backendAward").textContent === "75X");
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("body *")].filter(element => element.getBoundingClientRect().right > innerWidth && element.getBoundingClientRect().width > 0).slice(0, 10).map(element => ({ tag: element.tagName, id: element.id, className: element.className, right: element.getBoundingClientRect().right })))));
    await page.locator("#backendDisconnect").click();
    assert.equal(await page.locator("#backendAward").textContent(), "—");
    assert.equal(requests.length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
