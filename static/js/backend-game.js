"use strict";

const backendPhases = Object.freeze({
  1: "Round Start", 2: "Betting Open", 3: "Betting Closed", 4: "Wheel Spinning",
  5: "Base Result", 6: "Bonus Active", 7: "Bonus Respin", 8: "Payout",
  9: "Round Complete", 99: "Paused",
});
const backendMultipliers = Object.freeze([15, 20, 25, 50, 75, 100, 200, 1000]);
const backendLabels = ["1X", "2X", "5X", "10X", "WIND", "STORM", "TORNADO", "GOLDEN_TORNADO"];

class BackendRound {
  constructor(tableId) {
    this.tableId = String(tableId);
    this.current = null;
  }

  static matchesSource(data, source) {
    const startedAt = Date.parse(source?.round_started_at);
    return Boolean(data && source && Number.isFinite(startedAt)
      && Number(data.sourceRound) === source.game_number && data.timestamp >= startedAt);
  }

  accept(data) {
    if (!data || typeof data !== "object") throw new Error("Invalid backend state.");
    if (data.tableId != null && String(data.tableId) !== this.tableId) return false;
    if (!Number.isInteger(data.state) || !backendPhases[data.state]
      || !Number.isSafeInteger(data.roundId) || data.roundId <= 0
      || !Number.isFinite(data.timestamp) || data.timestamp < 0) {
      throw new Error("Invalid backend state or round identifier.");
    }
    const previous = this.current;
    const sameRound = previous?.roundId === data.roundId;
    if (previous && (data.roundId < previous.roundId || data.timestamp < previous.timestamp)) return false;
    if (sameRound && data.timestamp === previous.timestamp
      && Number.isSafeInteger(data.stateId) && Number.isSafeInteger(previous.stateId)
      && data.stateId <= previous.stateId) return false;
    const baseResult = data.baseResult ?? null;
    const finalResult = data.finalResult ?? null;
    if ([baseResult, finalResult].some(label => label !== null && !backendLabels.includes(label))) {
      throw new Error("Invalid backend result label.");
    }
    const golden = (finalResult || baseResult) === "GOLDEN_TORNADO";
    let rngResult = sameRound && golden ? previous.rngResult : null;
    if (golden && [6, 7, 8].includes(data.state) && data.rngResult != null) {
      const { profitMultiplier, purpose } = data.rngResult;
      if (!backendMultipliers.includes(profitMultiplier) || purpose !== `MULTIPLIER_${profitMultiplier}`) {
        throw new Error("Invalid backend RNG result; no local result will be used.");
      }
      if (rngResult && rngResult.profitMultiplier !== profitMultiplier) {
        throw new Error("Conflicting backend RNG results for the same round.");
      }
      rngResult = { profitMultiplier, purpose };
    }
    const next = {
      roundId: data.roundId, sourceRound: data.sourceRound, state: data.state,
      timestamp: data.timestamp, stateId: data.stateId, baseResult, finalResult,
      wheelPosition: Number.isInteger(data.wheelPosition) && data.wheelPosition >= 0 && data.wheelPosition < 54
        ? data.wheelPosition : null,
      rngResult,
    };
    if (JSON.stringify(next) === JSON.stringify(previous)) return false;
    this.current = next;
    return true;
  }
}

class BackendGame {
  constructor(options) {
    this.document = options.document;
    this.io = options.io;
    this.controls = options.controls;
    this.onChange = options.onChange || (() => {});
    this.source = null;
    this.confirmedMultiplier = null;
    this.sessionReady = false;
    this.stateReady = false;
    this.connection = null;
    this.reducedMotion = options.reducedMotion;
    this.setTimeout = options.setTimeout || setTimeout.bind(globalThis);
    this.clearTimeout = options.clearTimeout || clearTimeout.bind(globalThis);
    this.socket = null;
    this.round = null;
    this.animationRound = null;
    this.revealTimer = null;
    this.authTimer = null;
    this.node("backendConnect").addEventListener("click", () => this.connect());
    this.node("backendDisconnect").addEventListener("click", () => this.disconnect());
  }

  node(id) { return this.document.getElementById(id); }
  text(id, value) { this.node(id).textContent = value; }

  stopAnimation() {
    this.clearTimeout(this.revealTimer);
    this.revealTimer = null;
    this.animationRound = null;
    this.confirmedMultiplier = null;
    this.text("backendAward", "—");
  }

  connectionStatus(message) {
    this.text("backendConnectionStatus", message);
    const active = Boolean(this.socket);
    this.node("backendConnect").disabled = active;
    this.node("backendDisconnect").disabled = !active;
    for (const id of ["backendUrl", "backendUserKey", "backendTableId"]) this.node(id).disabled = active;
    this.controls?.update({ connected: this.sessionReady, state: this.stateReady ? this.round?.current : null, connection: this.connection });
  }

  disconnect(message = "Disconnected") {
    const socket = this.socket;
    this.socket = null;
    this.sessionReady = false;
    this.stateReady = false;
    if (socket) socket.disconnect();
    this.clearTimeout(this.authTimer);
    this.stopAnimation();
    this.text("backendResultStatus", "Connect to receive backend results.");
    this.connectionStatus(message);
    this.onChange();
  }

  fail(message) {
    this.disconnect("Connection stopped");
    this.text("backendError", message);
  }

  connect() {
    this.disconnect();
    this.text("backendError", "");
    try {
      const url = new URL(this.node("backendUrl").value.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
        || url.hash || url.pathname !== "/" || url.href.length > 2048) {
        throw new Error("Enter the BackV2 HTTP(S) origin or full connection URL, without a path.");
      }
      const code = (url.searchParams.get("code") ?? this.node("backendUserKey").value).trim();
      const tableId = (url.searchParams.get("tableId") ?? this.node("backendTableId").value).trim();
      const ref = url.searchParams.get("ref") || this.connection?.ref || "local-test";
      this.node("backendUrl").value = url.origin;
      this.node("backendUserKey").value = code;
      this.node("backendTableId").value = tableId;
      if (!code || !/^\d+$/.test(tableId) || !Number.isSafeInteger(Number(tableId)) || Number(tableId) <= 0) {
        throw new Error("An active user key and a positive table ID are required.");
      }
      if (typeof this.io !== "function") throw new Error("Socket.IO client missing. Run npm ci and npm run build:client, then reload.");
      this.round = new BackendRound(tableId);
      this.connection = { origin: url.origin, code, tableId, ref };
      this.controls?.text("backendBalance", "—");
      this.text("backendRound", "—");
      this.text("backendPhase", "Waiting for backend");
      this.text("backendPurpose", "—");
      this.text("backendPayload", "No backend state received.");
      const socket = this.io(url.origin, {
        query: { code, tableId, ref },
        transports: ["websocket"], forceNew: true, reconnection: true,
        reconnectionAttempts: 5, timeout: 10000,
      });
      this.socket = socket;
      this.connectionStatus("Connecting to BackV2…");
      const listen = (event, callback) => socket.on(event, data => {
        if (this.socket === socket) callback(data);
      });
      listen("connect", () => {
        this.sessionReady = false;
        this.stateReady = false;
        this.connectionStatus("Connected transport · awaiting session");
        this.clearTimeout(this.authTimer);
        this.authTimer = this.setTimeout(() => this.fail("No session state received. Check the active user key, table ID, and backend authentication."), 12000);
      });
      listen("state", data => this.receive(data));
      listen("auth-data", data => {
        this.clearTimeout(this.authTimer);
        this.sessionReady = true;
        this.controls?.showBalance(data?.balance);
        this.text("backendError", "");
        this.connectionStatus("Session connected · waiting for table state");
        if (data?.lastState?.roundId != null) this.receive(data.lastState, true);
      });
      listen("balance", data => this.controls?.showBalance(data?.balance));
      listen("disconnect", () => {
        this.sessionReady = false;
        this.stateReady = false;
        this.clearTimeout(this.authTimer);
        this.stopAnimation();
        this.connectionStatus("Disconnected · waiting to reconnect");
        this.text("backendResultStatus", "Connection lost. Waiting for backend confirmation.");
        this.onChange();
      });
      listen("connect_error", () => {
        this.sessionReady = false;
        this.stateReady = false;
        this.stopAnimation();
        this.connectionStatus("Connection failed · retrying");
        this.text("backendError", "Cannot connect. Check the backend URL, WebSocket access, and HTTPS settings.");
        this.onChange();
      });
      listen("reconnect_failed", () => this.fail("Reconnection failed. Check BackV2 and connect again."));
      listen("error-report", () => this.fail("BackV2 rejected the session. Check the user key and close any duplicate table connection."));
      listen("error", () => this.fail("BackV2 reported a connection error. Check the session and table."));
    } catch (error) {
      this.fail(error.message);
    }
  }

  receive(data, resume = false) {
    try {
      const changed = this.round.accept(data);
      if (!changed && !((resume || !this.stateReady) && data.roundId === this.round.current?.roundId
        && data.timestamp === this.round.current.timestamp && data.state === this.round.current.state
        && (data.tableId == null || String(data.tableId) === this.round.tableId))) return;
      this.clearTimeout(this.authTimer);
      this.text("backendError", "");
      this.sessionReady = true;
      this.stateReady = true;
      this.connectionStatus("Receiving BackV2 table state");
      this.text("backendRound", String(this.round.current.roundId));
      this.text("backendPhase", backendPhases[this.round.current.state]);
      this.text("backendPayload", JSON.stringify(this.round.current, null, 2));
      this.syncResult(resume);
      this.onChange();
    } catch (error) {
      this.fail(error.message);
    }
  }

  sourceKey(source = this.source) {
    return source?.round_started_at ? `${source.game_number}:${source.round_started_at}` : null;
  }

  updateSource(source) {
    if (this.sourceKey(source) !== this.sourceKey()) this.stopAnimation();
    this.source = source;
    this.syncResult();
  }

  matchedResult() {
    const data = this.round?.current;
    const source = this.source;
    return this.sessionReady && this.stateReady && BackendRound.matchesSource(data, source)
      && source.active_bonus === "GOLDEN_TORNADO"
      && (source.final_result || source.base_result) === "GOLDEN_TORNADO"
      && [6, 7, 8, 9].includes(source.game_state_code)
      ? data.rngResult : null;
  }

  syncResult(resume = false) {
    const result = this.matchedResult();
    this.text("backendPurpose", result?.purpose || "—");
    if (!result) {
      this.stopAnimation();
      this.text("backendResultStatus", this.source?.active_bonus === "GOLDEN_TORNADO"
        ? "Waiting for the matching backend RNG result. Simulator phases continue; no local award is used."
        : "Simulator owns the wheel and round phases. BackV2 owns wager calculations.");
      return;
    }
    if (this.animationRound !== this.sourceKey()) {
      this.stopAnimation();
      this.animationRound = this.sourceKey();
      this.text("backendResultStatus", "Cosmetic tower animation · revealing the matched backend result…");
      this.revealTimer = this.setTimeout(() => this.reveal(), 2200);
    }
    if (resume || this.reducedMotion || this.source.game_state_code >= 8) this.reveal(false);
  }

  reveal(notify = true) {
    const result = this.matchedResult();
    if (!result || this.animationRound !== this.sourceKey()) return;
    this.clearTimeout(this.revealTimer);
    this.revealTimer = null;
    this.confirmedMultiplier = result.profitMultiplier;
    this.text("backendAward", `${result.profitMultiplier}X`);
    this.text("backendResultStatus", "Backend-confirmed profit multiplier · stake return is separate.");
    if (notify) this.onChange();
  }

  presentation(source) {
    const multiplier = this.sourceKey(source) === this.animationRound && this.matchedResult()
      ? this.confirmedMultiplier : null;
    const unsupported = ["STORM", "TORNADO"].includes(source.active_bonus);
    return {
      ...source, tower_multiplier: multiplier, winning_multiplier: multiplier,
      settlement: null, boosted_multipliers: {}, wind_distributed_bets: {},
      storm_phase: null, tornado_phase: null, crash: null,
      phase_copy: unsupported ? "This bonus calculation is not connected to BackV2 yet. No local payout is used."
        : source.active_bonus === "GOLDEN_TORNADO" && multiplier === null
          ? "Golden Tornado · awaiting the matching backend RNG result"
          : source.phase_copy,
    };
  }
}

if (typeof module !== "undefined" && module.exports) module.exports = { BackendRound, BackendGame };
if (typeof window !== "undefined") {
  window.BackendRound = BackendRound;
  window.BackendGame = BackendGame;
}
