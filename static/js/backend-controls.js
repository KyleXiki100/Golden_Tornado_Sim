"use strict";

const backendBetPositions = ["1X", "2X", "5X", "10X", "GOLDEN_TORNADO"];
const BackendSourceRound = typeof module !== "undefined" && module.exports
  ? require("./backend-game.js").BackendRound : window.BackendRound;

class BackendControls {
  constructor(options) {
    this.document = options.document;
    this.postJson = options.postJson;
    this.requestId = options.requestId || (() => `gt-backend-${crypto.randomUUID()}`);
    this.context = {};
    this.source = {};
    this.sourceOnline = false;
    this.attempted = new Set();
    this.betPending = false;
    this.forcePending = false;
    this.node("backendSubmitBet").addEventListener("click", () => this.submitBet());
    this.node("backendStartRound").addEventListener("click", () => this.startRound());
    this.node("backendForceRound").addEventListener("click", () => this.forceRound());
    this.node("backendStopAuto").addEventListener("click", () => this.stopAuto());
    this.render();
  }

  node(id) { return this.document.getElementById(id); }
  text(id, value) { this.node(id).textContent = value; }

  roundKey() {
    const { connection, state } = this.context;
    return connection && state ? `${connection.origin}|${connection.tableId}|${connection.code}|${state.roundId}` : null;
  }

  update(context) {
    const previousKey = this.roundKey();
    this.context = context;
    if (previousKey !== this.roundKey()) this.text("backendBetReceipt", "");
    this.render();
  }

  updateSource(state, online = this.sourceOnline) {
    this.source = state;
    this.sourceOnline = online;
    this.render();
  }

  canBet() {
    return this.context.connected && this.sourceOnline && this.source.game_state === "BETTING_OPEN"
      && (!this.source.betting_closes_at || Date.parse(this.source.betting_closes_at) > Date.now())
      && this.context.state?.state === 2 && BackendSourceRound.matchesSource(this.context.state, this.source)
      && !this.betPending && !this.attempted.has(this.roundKey());
  }

  canForce() {
    const { tcp, busy, autoplay, player_mode } = this.source;
    return this.context.connected && this.sourceOnline && tcp?.enabled && tcp.running && tcp.clients > 0
      && !busy && !autoplay && !player_mode && !this.forcePending;
  }

  render() {
    this.node("backendSubmitBet").disabled = !this.canBet();
    for (const position of backendBetPositions) this.node(`backendStake${position}`).disabled = this.betPending;
    this.text("backendBetStatus", !this.context.connected ? "Connect to BackV2 to bet."
      : this.source.game_state !== "BETTING_OPEN" ? "Simulator betting is closed. Start a normal or forced round."
        : this.context.state?.state !== 2 || !BackendSourceRound.matchesSource(this.context.state, this.source)
          ? "Betting Open · waiting for BackV2 to confirm this simulator round."
          : "Betting Open · submit your wager to BackV2 for this round.");
    this.updateCountdown();
    this.node("backendStartRound").disabled = !this.canForce();
    this.node("backendForceRound").disabled = !this.canForce();
    this.node("backendStopAuto").disabled = !this.sourceOnline || this.forcePending
      || !(this.source.autoplay || this.source.player_mode);
    const { tcp } = this.source;
    this.text("backendSourceStatus", !this.sourceOnline ? "Simulator source disconnected."
      : !tcp?.running || !tcp.enabled || !tcp.clients ? "No TCP source client. Connect BackV2 to the simulator TCP port in Studio."
        : this.source.autoplay || this.source.player_mode ? "Automatic rounds are running. Stop automatic play before forcing a round."
          : this.source.busy ? "Source round in progress. Wait for it to finish."
            : `Source ready · ${tcp.clients} TCP client(s). Ensure table ${this.context.connection?.tableId || "—"} uses this source.`);
  }

  updateCountdown() {
    const seconds = this.source.game_state === "BETTING_OPEN" && this.source.betting_closes_at
      ? Math.max(0, Math.ceil((Date.parse(this.source.betting_closes_at) - Date.now()) / 1000)) : null;
    this.text("backendCountdown", seconds === null || !Number.isFinite(seconds) ? "—" : `${seconds}s`);
    this.node("backendSubmitBet").disabled = !this.canBet();
  }

  async submitBet() {
    if (!this.canBet()) return;
    this.text("backendBetReceipt", "");
    const positions = {};
    for (const position of backendBetPositions) {
      const amount = Number(this.node(`backendStake${position}`).value || 0);
      if (!Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER) {
        this.text("backendBetReceipt", "Enter finite, non-negative stake amounts.");
        return;
      }
      if (amount > 0) positions[position] = amount;
    }
    const total = Object.values(positions).reduce((sum, amount) => sum + amount, 0);
    if (!total || !Number.isFinite(total) || total > Number.MAX_SAFE_INTEGER) {
      this.text("backendBetReceipt", "Enter a positive wager total.");
      return;
    }
    const key = this.roundKey();
    const { connection, state } = this.context;
    const id = this.requestId();
    this.betPending = true;
    this.attempted.add(key);
    this.render();
    this.text("backendBetReceipt", `Submitting wager for backend round ${state.roundId}…`);
    try {
      const result = await this.postJson("/api/backv2/bet", {
        id, backv2_url: connection.origin, user_key: connection.code,
        table_id: connection.tableId, positions,
      });
      if (result.accepted === false) this.attempted.delete(key);
      if (this.roundKey() !== key) return;
      if (result.accepted === true) {
        this.text("backendBetReceipt", `Backend accepted ${total.toFixed(2)} · round ${state.roundId} · ${id}`);
        this.showBalance(result.response?.balance);
      } else if (result.accepted === false) {
        this.text("backendBetReceipt", `Backend rejected [${result.response?.errorCode ?? "unknown"}]: ${result.response?.message || "Wager not accepted"}`);
      } else {
        throw new Error("Unconfirmed wager response");
      }
    } catch {
      if (this.roundKey() === key) this.text("backendBetReceipt", `Wager status unknown · ${id}. Check BackV2 before betting again; no automatic retry.`);
    } finally {
      this.betPending = false;
      this.render();
    }
  }

  showBalance(balance) {
    if (typeof balance === "number" && Number.isFinite(balance)) this.text("backendBalance", balance.toFixed(2));
  }

  forceRound() { return this.startRound(true); }

  async startRound(forced = false) {
    if (!this.canForce()) return;
    const segment = this.node("backendForceSegment").value;
    if (forced && !backendBetPositions.includes(segment)) return;
    this.forcePending = true;
    this.render();
    this.text("backendForceStatus", "Requesting source round…");
    try {
      await this.postJson("/api/backend_round", forced ? { forced_segment: segment } : {});
      this.source = { ...this.source, busy: true };
      this.text("backendForceStatus", `${forced ? "Forced" : "Normal"} round requested. The simulator will open bets, close bets, then spin. Golden Tornado calculation stays with BackV2.`);
    } catch (error) {
      this.text("backendForceStatus", error.message);
    } finally {
      this.forcePending = false;
      this.render();
    }
  }

  async stopAuto() {
    if (this.node("backendStopAuto").disabled) return;
    this.forcePending = true;
    this.render();
    try {
      await this.postJson("/api/backend_round", { action: "stop_auto" });
      this.source = { ...this.source, autoplay: false, player_mode: false };
      this.text("backendForceStatus", "Automatic play stopped. Any active round will finish normally.");
    } catch (error) {
      this.text("backendForceStatus", error.message);
    } finally {
      this.forcePending = false;
      this.render();
    }
  }
}

if (typeof module !== "undefined" && module.exports) module.exports = { BackendControls };
if (typeof window !== "undefined") window.BackendControls = BackendControls;
