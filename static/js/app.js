"use strict";

const initialState = JSON.parse(document.getElementById("initialState").textContent);
const segments = initialState.wheel_segments;
const segmentAngle = (Math.PI * 2) / segments.length;

const EGoldenTornadoSourceState = Object.freeze({
  ROUND_START: 1,
  BETTING_OPEN: 2,
  BETTING_CLOSED: 3,
  WHEEL_SPINNING: 4,
  BASE_RESULT: 5,
  BONUS_ACTIVE: 6,
  BONUS_RESPIN: 7,
  PAYOUT: 8,
  ROUND_COMPLETE: 9,
  PAUSED: 99,
});
const sourceStateNames = Object.fromEntries(
  Object.entries(EGoldenTornadoSourceState).map(([name, code]) => [code, name.replaceAll("_", " ")])
);

function sourceStateCode(state) {
  return Number(state.game_state_code ?? state.wire_payload?.GameState ?? 99);
}

const colors = {
  "1X": ["#512767", "#a956c5"],
  "2X": ["#154c91", "#3a91df"],
  "5X": ["#246f32", "#63bc4b"],
  "10X": ["#9f2e19", "#ef7330"],
  WIND: ["#0b668e", "#42c2ec"],
  STORM: ["#183f66", "#4299cc"],
  TORNADO: ["#652069", "#d264d5"],
  GOLDEN_TORNADO: ["#9b5c0f", "#ffd66b"],
};

const shortLabels = {
  WIND: "WIND",
  STORM: "STORM",
  TORNADO: "TORNADO",
  GOLDEN_TORNADO: "GOLDEN",
};

const canvas = document.getElementById("wheelCanvas");
const ctx = canvas.getContext("2d");
const cx = canvas.width / 2;
const cy = canvas.height / 2;
const outerRadius = 348;
const innerRadius = 150;
const labelRadius = 271;
let wheelRotation = 0;
let spinAnimation = null;
let lastFrame = performance.now();
let towerTimer = null;
let currentState = initialState;
let selectedChip = 1;
let lastPointerStep = null;
let hasRenderedState = false;
let lastAnnouncement = { key: "", time: 0 };
let lastTowerReveal = "";
let lastStormPhase = "";
let lastTornadoPhase = "";
let tornadoScrambleTimer = null;
let tornadoPickRound = null;
const tornadoButtons = [...document.querySelectorAll(".tornado-tile")];
const weatherIcons = ["LIGHTNING", "WIND", "CLOUDS", "RAIN", "TORNADO"];
let currentView = "simulator";
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function segmentCenter(index) {
  return index * segmentAngle - Math.PI / 2;
}

function drawTornadoLogo() {
  const logoRadius = 112;
  const gradient = ctx.createRadialGradient(-22, -28, 4, 0, 0, logoRadius);
  gradient.addColorStop(0, "#ffe89c");
  gradient.addColorStop(.16, "#e99a32");
  gradient.addColorStop(.42, "#8c3021");
  gradient.addColorStop(.75, "#261419");
  gradient.addColorStop(1, "#090a0b");
  ctx.beginPath();
  ctx.arc(0, 0, logoRadius, 0, Math.PI * 2);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.strokeStyle = "#efb84b";
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.save();
  ctx.lineCap = "round";
  ctx.shadowColor = "rgba(255, 172, 50, .45)";
  ctx.shadowBlur = 12;
  for (let arm = 0; arm < 4; arm += 1) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(4, -3);
    ctx.bezierCurveTo(23, -10, 40, -50, 80, -65);
    ctx.strokeStyle = arm % 2 ? "#f59a31" : "#f9d56e";
    ctx.lineWidth = 13;
    ctx.stroke();
  }
  ctx.restore();

  ctx.beginPath();
  ctx.arc(0, 0, 22, 0, Math.PI * 2);
  ctx.fillStyle = "#3d1415";
  ctx.fill();
  ctx.strokeStyle = "#ffe28a";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.save();
  ctx.fillStyle = "#fff0bc";
  ctx.font = "700 9px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.letterSpacing = "2px";
  ctx.fillText("GOLDEN", 0, 49);
  ctx.fillStyle = "#f4bd4f";
  ctx.font = "800 12px Arial Narrow, sans-serif";
  ctx.fillText("TORNADO", 0, 63);
  ctx.restore();
}

function drawWheel() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(cx, cy);

  ctx.beginPath();
  ctx.arc(0, 0, outerRadius + 27, 0, Math.PI * 2);
  ctx.fillStyle = "#070809";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 225, 151, .18)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, outerRadius + 21, 0, Math.PI * 2);
  const rim = ctx.createRadialGradient(0, 0, outerRadius - 5, 0, 0, outerRadius + 22);
  rim.addColorStop(0, "#3d210f");
  rim.addColorStop(.34, "#9e5d18");
  rim.addColorStop(.5, "#ffe18a");
  rim.addColorStop(.63, "#a8651c");
  rim.addColorStop(.8, "#3b210f");
  rim.addColorStop(1, "#0a0908");
  ctx.fillStyle = rim;
  ctx.fill();

  ctx.rotate(wheelRotation);
  segments.forEach((segment, index) => {
    const center = segmentCenter(index);
    const start = center - segmentAngle / 2;
    const end = center + segmentAngle / 2;
    const pair = colors[segment];
    const fill = ctx.createRadialGradient(0, 0, innerRadius, 0, 0, outerRadius);
    fill.addColorStop(0, pair[0]);
    fill.addColorStop(.82, pair[1]);
    fill.addColorStop(1, pair[0]);
    ctx.beginPath();
    ctx.arc(0, 0, outerRadius, start, end);
    ctx.arc(0, 0, innerRadius, end, start, true);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,231,177,.4)";
    ctx.lineWidth = segment === "GOLDEN_TORNADO" ? 2.5 : .85;
    ctx.stroke();

    ctx.save();
    ctx.fillStyle = segment === "GOLDEN_TORNADO" ? "#3b2107" : "#fff6df";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,.65)";
    ctx.shadowBlur = 3;

    if (shortLabels[segment]) {
      // Bonus names are wider than a 54-segment arc. Run them radially along
      // their wedge so WIND / STORM / TORNADO never overlap their neighbours.
      ctx.rotate(center);
      ctx.translate(labelRadius - 5, 0);
      if (Math.cos(center) < 0) ctx.rotate(Math.PI);
      ctx.font = "800 11px Arial Narrow, Segoe UI, sans-serif";
      ctx.fillText(shortLabels[segment], 0, 0);
    } else {
      // Short multiplier labels remain tangential for quick scanning.
      ctx.rotate(center + Math.PI / 2);
      ctx.translate(0, -labelRadius);
      ctx.font = "800 13px Arial Narrow, Segoe UI, sans-serif";
      ctx.fillText(segment, 0, 0);
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc((outerRadius + 11) * Math.cos(center), (outerRadius + 11) * Math.sin(center), 2.75, 0, Math.PI * 2);
    ctx.fillStyle = index % 2 ? "#ffe18a" : "#d9932d";
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = 7;
    ctx.fill();
    ctx.shadowBlur = 0;
  });

  ctx.beginPath();
  ctx.arc(0, 0, innerRadius + 7, 0, Math.PI * 2);
  const hubRing = ctx.createRadialGradient(0, 0, innerRadius - 9, 0, 0, innerRadius + 7);
  hubRing.addColorStop(0, "#131012");
  hubRing.addColorStop(.82, "#171114");
  hubRing.addColorStop(.9, "#e1a43b");
  hubRing.addColorStop(1, "#5b3514");
  ctx.fillStyle = hubRing;
  ctx.fill();
  drawTornadoLogo();
  ctx.restore();
}

function normalizedPositive(angle) {
  return ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
}

function animateWheel(targetIndex, durationMs, direction) {
  const start = performance.now();
  const startRotation = wheelRotation;
  const desired = normalizedPositive(-targetIndex * segmentAngle);
  const current = normalizedPositive(startRotation);
  let travel;
  if (direction === "CCW") {
    const correction = -normalizedPositive(current - desired);
    travel = correction - Math.PI * 2 * 6;
  } else {
    const correction = normalizedPositive(desired - current);
    travel = correction + Math.PI * 2 * 6;
  }
  spinAnimation = { start, startRotation, travel, duration: Math.max(350, durationMs) };
  lastPointerStep = null;
  document.getElementById("stageCard").classList.add("is-spinning");
}

function triggerClass(element, className, duration = 500) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  window.setTimeout(() => element.classList.remove(className), duration);
}

function renderFrame(now) {
  const elapsed = now - lastFrame;
  lastFrame = now;
  if (spinAnimation) {
    const progress = Math.min(1, (now - spinAnimation.start) / spinAnimation.duration);
    const eased = 1 - Math.pow(1 - progress, 4);
    wheelRotation = spinAnimation.startRotation + spinAnimation.travel * eased;
    const pointerStep = Math.floor(normalizedPositive(wheelRotation) / segmentAngle);
    if (pointerStep !== lastPointerStep && progress < .97) {
      lastPointerStep = pointerStep;
      triggerClass(document.getElementById("wheelPointer"), "tick", 95);
    }
    if (progress >= 1) {
      spinAnimation = null;
      const stage = document.getElementById("stageCard");
      stage.classList.remove("is-spinning");
      triggerClass(stage, "result-impact", 680);
      flashScreen();
    }
  } else {
    wheelRotation += elapsed * 0.000025;
  }
  drawWheel();
  requestAnimationFrame(renderFrame);
}

function displaySegment(value) {
  return value ? String(value).replaceAll("_", " ") : "\u2014";
}

function money(value) {
  return `\u20ac${Number(value || 0).toFixed(2)}`;
}

function setText(id, value) {
  document.getElementById(id).textContent = value;
}

function setResultText(id, value) {
  const element = document.getElementById(id);
  if (element.textContent === value) return;
  element.textContent = value;
  const card = element.closest("article");
  if (card && hasRenderedState) triggerClass(card, "changed", 650);
}

function announceEvent(key, eyebrow, title, subtitle, tone = "gold") {
  const now = Date.now();
  if (lastAnnouncement.key === key && now - lastAnnouncement.time < 2400) return;
  lastAnnouncement = { key, time: now };
  const announcer = document.getElementById("eventAnnouncer");
  announcer.dataset.tone = tone;
  setText("eventEyebrow", eyebrow);
  setText("eventTitle", title);
  setText("eventSubtitle", subtitle);
  triggerClass(announcer, "show", 2750);
}

function flashScreen() {
  if (reduceMotion) return;
  const flash = document.createElement("i");
  flash.className = "fx-flash";
  document.getElementById("fxLayer").appendChild(flash);
  window.setTimeout(() => flash.remove(), 850);
}

function launchConfetti(colors = ["#f6c052", "#ffe7a2", "#ffffff"], count = 70) {
  if (reduceMotion) return;
  const layer = document.getElementById("fxLayer");
  for (let index = 0; index < count; index += 1) {
    const particle = document.createElement("i");
    particle.className = "fx-particle";
    particle.style.setProperty("--x", `${Math.random() * 100}%`);
    particle.style.setProperty("--size", `${4 + Math.random() * 8}px`);
    particle.style.setProperty("--duration", `${1.8 + Math.random() * 2}s`);
    particle.style.setProperty("--delay", `${Math.random() * .45}s`);
    particle.style.setProperty("--rotate", `${Math.random() * 180}deg`);
    particle.style.setProperty("--spin", `${360 + Math.random() * 900}deg`);
    particle.style.setProperty("--drift", `${-140 + Math.random() * 280}px`);
    particle.style.setProperty("--particle-color", colors[index % colors.length]);
    layer.appendChild(particle);
    window.setTimeout(() => particle.remove(), 4500);
  }
}

function launchWindFx(count = 18) {
  if (reduceMotion) return;
  const layer = document.getElementById("fxLayer");
  for (let index = 0; index < count; index += 1) {
    const streak = document.createElement("i");
    streak.className = "fx-wind-streak";
    streak.style.setProperty("--y", `${8 + Math.random() * 84}%`);
    streak.style.setProperty("--width", `${15 + Math.random() * 38}vw`);
    streak.style.setProperty("--duration", `${.65 + Math.random() * .7}s`);
    streak.style.setProperty("--delay", `${Math.random() * .9}s`);
    layer.appendChild(streak);
    window.setTimeout(() => streak.remove(), 2400);
  }
}

function phaseSlug(state) {
  return String(state.game_state || "paused").toLowerCase().replaceAll("_", "-");
}

function handleStateEffects(state, previousState) {
  const stateCode = sourceStateCode(state);
  const previousCode = sourceStateCode(previousState);
  const phaseChanged = stateCode !== previousCode;
  const bonusChanged = state.active_bonus && state.active_bonus !== previousState.active_bonus;

  if (phaseChanged && stateCode === EGoldenTornadoSourceState.WHEEL_SPINNING) {
    announceEvent(`spin-${state.game_number}-${state.sequence}`, "Main wheel", "The wheel is live", "54 segments. One result.", "gold");
  }

  if (phaseChanged && stateCode === EGoldenTornadoSourceState.BASE_RESULT && state.base_result) {
    announceEvent(`base-${state.game_number}-${state.base_result}`, "Base result", displaySegment(state.base_result), "Result locked", state.base_result === "GOLDEN_TORNADO" ? "golden" : "gold");
  }

  if (bonusChanged || (phaseChanged && stateCode === EGoldenTornadoSourceState.BONUS_ACTIVE)) {
    const bonus = state.active_bonus;
    if (bonus === "WIND") {
      announceEvent(`wind-${state.game_number}`, "Special event", "Wind takes the wheel", "Your stake now covers every outcome", "storm");
      launchWindFx();
    } else if (bonus === "STORM") {
      announceEvent(`storm-${state.game_number}`, "Bonus unlocked", "Storm clouds", "Watch closely, then choose your cloud", "storm");
    } else if (bonus === "TORNADO") {
      logLine(state.tornado_variant === "CRASH"
        ? "TORNADO CRASH: cash out before the storm breaks. Maximum 50X."
        : "TORNADO: 100 weather tiles, reveal, scramble, then pick for up to 50X.");
    } else if (bonus === "GOLDEN_TORNADO") {
      announceEvent(`golden-${state.game_number}`, "Premium event", "Golden Tornado", "The 500X tower is awake", "golden");
      launchConfetti(["#f6c052", "#ffe7a2", "#d69426"], 46);
    }
  }

  if (phaseChanged && stateCode === EGoldenTornadoSourceState.BONUS_RESPIN) {
    announceEvent(`respin-${state.game_number}-${state.sequence}`, "Wind bonus", "Full wheel respin", "Every outcome is covered", "storm");
    launchWindFx(22);
  }

  if (phaseChanged && stateCode === EGoldenTornadoSourceState.PAYOUT) {
    const settlement = state.settlement || {};
    const totalReturn = Number(settlement.total_return || 0);
    if (totalReturn > 0) {
      announceEvent(`payout-${state.game_number}`, "Round paid", money(totalReturn), `${state.winning_multiplier || 0}X winning value`, "win");
      launchConfetti(["#f6c052", "#ffe7a2", "#62e38d", "#ffffff"], totalReturn >= 100 ? 100 : 62);
      flashScreen();
    } else {
      announceEvent(`settled-${state.game_number}`, "Round complete", "No return", "The next round is coming up", "gold");
    }
  }
}

function updateBoosts(boosts, windDistribution) {
  const container = document.getElementById("boostList");
  container.replaceChildren();
  const entries = Object.entries(boosts || {});
  const windAmount = Number((windDistribution || {}).WIND || 0);
  if (windAmount) {
    const coverage = document.createElement("span");
    coverage.className = "wind-coverage-summary";
    coverage.textContent = `WIND distributed: ${money(windAmount)} on all 8 outcomes`;
    container.appendChild(coverage);
  }
  if (!entries.length && !windAmount) {
    const empty = document.createElement("span");
    empty.textContent = "No active boosts";
    container.appendChild(empty);
    return;
  }
  entries.forEach(([name, value]) => {
    const tag = document.createElement("span");
    tag.textContent = `${name} → ${value}X`;
    container.appendChild(tag);
  });
}

function updateWindDistribution(distribution) {
  const values = distribution || {};
  document.querySelectorAll(".bet-input").forEach(input => {
    const tile = input.closest(".bet-tile");
    tile.querySelector(".wind-copy")?.remove();
    tile.classList.remove("wind-funded");
    const amount = Number(values[input.dataset.bet] || 0);
    if (!amount) return;
    const badge = document.createElement("em");
    badge.className = "wind-copy";
    badge.textContent = `WIND ${money(amount)}`;
    tile.appendChild(badge);
    tile.classList.add("wind-funded");
  });
}

function updateTower(state) {
  const panel = document.getElementById("towerPanel");
  const vortex = document.getElementById("towerVortex");
  const active = state.active_bonus === "GOLDEN_TORNADO";
  panel.hidden = !active;
  vortex.hidden = !active;
  if (!active) {
    clearInterval(towerTimer);
    towerTimer = null;
    vortex.className = "tower-vortex";
    lastTowerReveal = "";
    return;
  }
  const golden = state.active_bonus === "GOLDEN_TORNADO";
  const bonusName = golden ? "Golden Tornado" : "Tornado";
  vortex.className = `tower-vortex${golden ? " golden" : ""}${state.tower_multiplier ? " revealed" : ""}`;
  panel.classList.toggle("golden", golden);
  setText("towerName", `${bonusName} tower`);
  setText("towerOverlayName", bonusName.toUpperCase());
  if (state.tower_multiplier) {
    clearInterval(towerTimer);
    towerTimer = null;
    setText("towerValue", `${state.tower_multiplier}X`);
    setText("towerOverlayValue", `${state.tower_multiplier}X`);
    const revealKey = `${state.game_number}-${state.active_bonus}-${state.tower_multiplier}`;
    if (hasRenderedState && revealKey !== lastTowerReveal) {
      lastTowerReveal = revealKey;
      announceEvent(`tower-result-${revealKey}`, "Tower result", `${state.tower_multiplier}X`, `${bonusName} multiplier locked`, golden ? "golden" : "tornado");
      launchConfetti(golden ? ["#ffd664", "#fff0b7", "#d99b2b"] : ["#d875dd", "#f0b4f3", "#9b48a1"], golden ? 72 : 44);
      flashScreen();
    }
  } else if (!towerTimer) {
    const values = [50,100,150,200,250,300,350,400,450,500];
    towerTimer = setInterval(() => {
      const rollingValue = `${values[Math.floor(Math.random() * values.length)]}X`;
      setText("towerValue", rollingValue);
      setText("towerOverlayValue", rollingValue);
    }, 90);
  }
}

function updateStorm(state) {
  const game = document.getElementById("stormGame");
  const active = state.active_bonus === "STORM" && Boolean(state.storm_phase);
  game.hidden = !active;
  if (!active) {
    lastStormPhase = "";
    return;
  }

  const phase = String(state.storm_phase || "").toLowerCase();
  game.className = `storm-game ${phase}${state.storm_selection_open ? " choose" : ""}`;
  const prompts = {
    reveal: "Remember the multipliers",
    scrambling: "The tornado is scrambling the clouds",
    choose: "Pick a cloud",
    result: "Your Storm multiplier",
  };
  setText("stormPrompt", prompts[phase] || "Storm bonus");

  document.querySelectorAll(".storm-cloud").forEach((button, index) => {
    const value = (state.storm_clouds || [])[index];
    button.querySelector("span").textContent = value ? `${value}X` : "?";
    button.disabled = !state.storm_selection_open;
    button.classList.toggle("selected", phase === "result" && state.storm_choice === index);
    button.setAttribute("aria-label", state.storm_selection_open ? `Choose cloud ${index + 1}` : (value ? `Cloud worth ${value}X` : "Hidden cloud"));
  });

  if (hasRenderedState && phase !== lastStormPhase) {
    if (phase === "choose") {
      announceEvent(`storm-choose-${state.game_number}`, "Storm challenge", "Choose a cloud", "Trust your instinct", "storm");
    } else if (phase === "result" && state.storm_choice !== null) {
      const result = (state.storm_clouds || [])[state.storm_choice];
      announceEvent(`storm-result-${state.game_number}`, "Cloud revealed", `${result || 0}X`, "Storm multiplier locked", "storm");
      launchConfetti(["#65d7ff", "#d7f5ff", "#ffffff"], 42);
    }
  }
  lastStormPhase = phase;
}

function setWeatherIcon(button, icon) {
  const shape = weatherIcons.includes(icon) ? icon : "TORNADO";
  button.dataset.icon = shape.toLowerCase();
  button.querySelector("use").setAttribute("href", `#weather-${shape}`);
}

function updateTornado(state) {
  const game = document.getElementById("tornadoGame");
  const active = state.active_bonus === "TORNADO" && Boolean(state.tornado_phase)
    && sourceStateCode(state) !== EGoldenTornadoSourceState.PAUSED;
  game.hidden = !active;
  document.getElementById("wheelStage").classList.toggle("tornado-active", active);
  if (!active || state.tornado_phase !== "SCRAMBLING") {
    clearInterval(tornadoScrambleTimer);
    tornadoScrambleTimer = null;
  }
  if (!active) {
    lastTornadoPhase = "";
    tornadoPickRound = null;
    setText("tornadoError", "");
    return;
  }
  const phase = state.tornado_phase.toLowerCase();
  const phaseKey = `${state.tornado_round_id}-${phase}`;
  const selected = phase === "result" ? state.tornado_choice : null;
  const canChoose = state.tornado_selection_open && tornadoPickRound !== state.tornado_round_id;
  game.className = `tornado-game ${phase}`;
  const prompts = {
    intro: "The weather grid is forming",
    reveal: "Every tile has a multiplier. Take a look!",
    scrambling: "Multipliers hidden. Scrambling the weather...",
    choose: canChoose ? "Pick one weather tile" : "Your choice is locked in",
    result: `You picked ${state.tower_multiplier}X`,
  };
  setText("tornadoPrompt", prompts[phase]);
  setText("tornadoHelp", phase === "choose"
    ? "One pick only. A random tile is selected after 20 seconds."
    : "Lightning / Wind / Clouds / Rain / Tornado");
  tornadoButtons.forEach((button, index) => {
    const tile = (state.tornado_tiles || [])[index];
    const value = phase === "reveal" || phase === "result" ? tile?.multiplier : null;
    setWeatherIcon(button, tile?.icon);
    button.querySelector("span").textContent = value == null ? "" : `${value}X`;
    button.disabled = !canChoose || phase !== "choose";
    button.classList.toggle("selected", selected === index);
    button.setAttribute("aria-pressed", String(selected === index));
    const label = `Tile ${index + 1}, ${tile?.icon || "weather"}${value == null ? ", hidden multiplier" : `, ${value}X`}`;
    button.setAttribute("aria-label", label);
    button.title = label;
  });
  if (phase === "scrambling" && !tornadoScrambleTimer && !reduceMotion) {
    tornadoScrambleTimer = setInterval(() => {
      tornadoButtons.forEach(button => setWeatherIcon(button, weatherIcons[Math.floor(Math.random() * weatherIcons.length)]));
    }, 140);
  }
  if (phaseKey !== lastTornadoPhase) {
    setText("tornadoError", "");
    if (phase === "intro") {
      document.getElementById("eventAnnouncer").classList.remove("show");
    } else if (phase === "result" && hasRenderedState) {
      launchConfetti(["#df79e4", "#ffd664", "#b4efff"], 52);
      logLine(`TORNADO: tile ${selected + 1} awarded ${state.tower_multiplier}X.`);
    }
  }
  lastTornadoPhase = phaseKey;
}

function updateState(state) {
  const previousState = hasRenderedState ? currentState : null;
  currentState = state;
  const stateCode = sourceStateCode(state);
  const dashboard = document.getElementById("dashboard");
  const stage = document.getElementById("stageCard");
  document.body.dataset.phase = phaseSlug(state);
  document.body.dataset.bonus = String(state.active_bonus || "none").toLowerCase().replaceAll("_", "-");
  dashboard.classList.toggle("state-betting-open", stateCode === EGoldenTornadoSourceState.BETTING_OPEN);
  stage.classList.toggle("is-spinning", stateCode === EGoldenTornadoSourceState.WHEEL_SPINNING || Boolean(spinAnimation));
  setText("phaseTitle", state.game_state_label);
  setText("phaseCode", String(state.game_state_code).padStart(2, "0"));
  setText("phaseLabel", state.game_state_label);
  setText("phaseCopy", state.phase_copy);
  setText("roundNumber", String(state.game_number).padStart(4, "0"));
  setResultText("baseResult", displaySegment(state.base_result));
  setResultText("activeBonus", displaySegment(state.active_bonus));
  setResultText("finalResult", displaySegment(state.final_result));
  setResultText("winMultiplier", state.winning_multiplier ? `${state.winning_multiplier}X` : "\u2014");
  setText("wirePayload", JSON.stringify(state.wire_payload, null, 2));
  setText("clientCount", state.tcp.clients || 0);

  const tcpStatus = document.getElementById("tcpStatus");
  tcpStatus.classList.toggle("online", Boolean(state.tcp.enabled && state.tcp.running));
  tcpStatus.classList.toggle("error", Boolean(state.tcp.last_error));
  tcpStatus.lastChild.textContent = state.tcp.last_error
    ? ` TCP error`
    : state.tcp.enabled && state.tcp.running
      ? ` TCP :${state.tcp.port}`
      : " TCP disabled";

  const spinButton = document.getElementById("spinButton");
  spinButton.disabled = state.busy;
  spinButton.querySelector("small").textContent = state.busy ? "Round live" : "Start round";
  spinButton.querySelector("b").textContent = state.busy ? state.game_state_label : "Spin the wheel";
  document.getElementById("autoplay").checked = state.autoplay;
  updateBoosts(state.boosted_multipliers, state.wind_distributed_bets);
  updateWindDistribution(state.wind_distributed_bets);
  updateTower(state);
  updateStorm(state);
  updateTornado(state);
  updateCrash(state);

  const settlement = state.settlement || {};
  setText("totalStake", money(settlement.total_stake));
  setText("totalReturn", money(settlement.total_return));
  const net = Number(settlement.net || 0);
  setText("netResult", `${net > 0 ? "+" : ""}${money(net)}`);
  document.getElementById("netResult").style.color = net < 0 ? "#ee817a" : "";
  updatePlayerView(state);
  if (previousState) handleStateEffects(state, previousState);
  if (window.parent !== window) {
    window.parent.postMessage({ type: "golden-tornado:state", state }, "*");
  }
  hasRenderedState = true;
}

function updatePlayerView(state) {
  const stateCode = sourceStateCode(state);
  const bettingOpen = stateCode === EGoldenTornadoSourceState.BETTING_OPEN && state.player_mode && state.player_round;
  const card = document.getElementById("playerBetCard");
  card.classList.toggle("betting-open", bettingOpen);
  card.classList.toggle("betting-closed", !bettingOpen);
  document.querySelectorAll(".player-outcome").forEach(button => {
    const amount = Number((state.bets || {})[button.dataset.playerBet] || 0);
    button.disabled = !bettingOpen;
    button.classList.toggle("has-bet", amount > 0);
    button.querySelector("strong").textContent = money(amount);
  });
  const total = Object.values(state.bets || {}).reduce((sum, amount) => sum + Number(amount || 0), 0);
  setText("playerTotalBet", money(total));
  document.getElementById("submitBackv2Bet").disabled = !bettingOpen || total <= 0;
  const settlement = state.settlement || {};
  setText("playerReturn", money(settlement.total_return));
  const net = Number(settlement.net || 0);
  setText("playerNet", `${net > 0 ? "+" : ""}${money(net)}`);
  document.getElementById("playerNet").style.color = net < 0 ? "#ee817a" : "";
  setText("playerBetStatus", bettingOpen ? "BETTING OPEN \u2014 PLACE YOUR BETS" : state.game_state_label);
  setText("playerStateCode", `STATE ${stateCode} \u00b7 ${sourceStateNames[stateCode] || "UNKNOWN"}`);
}

function updatePlayerCountdown() {
  const countdown = document.getElementById("playerCountdown");
  const value = countdown.querySelector("strong");
  const label = countdown.querySelector("small");
  const bettingOpen = sourceStateCode(currentState) === EGoldenTornadoSourceState.BETTING_OPEN
    && currentState.player_mode
    && currentState.player_round;
  if (bettingOpen && currentState.betting_closes_at) {
    const seconds = Math.max(0, Math.ceil((Date.parse(currentState.betting_closes_at) - Date.now()) / 1000));
    value.textContent = String(seconds);
    label.textContent = seconds === 1 ? "second" : "seconds";
    countdown.style.setProperty("--progress", `${Math.min(1, seconds / 15)}turn`);
    countdown.classList.remove("closed");
  } else {
    const roundStarting = sourceStateCode(currentState) === EGoldenTornadoSourceState.ROUND_START;
    value.textContent = roundStarting ? "READY" : "CLOSED";
    label.textContent = roundStarting ? "next round" : "no more bets";
    countdown.style.setProperty("--progress", "0turn");
    countdown.classList.add("closed");
  }
}

function logLine(message) {
  const log = document.getElementById("activityLog");
  const line = document.createElement("div");
  line.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  log.prepend(line);
  while (log.children.length > 40) log.lastChild.remove();
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function collectBets() {
  const bets = {};
  document.querySelectorAll(".bet-input").forEach(input => {
    bets[input.dataset.bet] = Number(input.value || 0);
  });
  return bets;
}

function showError(error) {
  document.getElementById("formError").textContent = error ? String(error.message || error) : "";
}

document.getElementById("spinButton").addEventListener("click", async () => {
  showError();
  const forcedSegment = document.getElementById("forcedSegment").value;
  const forcedFinal = document.getElementById("forcedFinal").value;
  const tower = document.getElementById("forcedTower").value;
  const towerIsForced = [forcedSegment, forcedFinal].some(value => value === "TORNADO" || value === "GOLDEN_TORNADO");
  try {
    await postJson("/api/spin", {
      bets: collectBets(),
      forced_segment: forcedSegment || null,
      forced_final: forcedFinal || null,
      forced_bonus_multiplier: towerIsForced && tower ? Number(tower) : null,
      speed: Number(document.getElementById("speed").value),
      full_sequence: currentView === "force",
    });
    const timing = currentView === "force" ? "; normal 15-second betting window" : "";
    logLine(`Round requested${forcedSegment ? `; forced ${displaySegment(forcedSegment)}` : ""}${timing}.`);
  } catch (error) {
    showError(error);
  }
});

document.getElementById("autoplay").addEventListener("change", async event => {
  try {
    await postJson("/api/autoplay", {
      running: event.target.checked,
      speed: Number(document.getElementById("speed").value),
    });
    logLine(`Autoplay ${event.target.checked ? "enabled" : "disabled"}.`);
  } catch (error) {
    showError(error);
  }
});

document.getElementById("clearBets").addEventListener("click", () => {
  document.querySelectorAll(".bet-input").forEach(input => { input.value = "0"; });
});

document.querySelectorAll(".view-tab").forEach(tab => {
  tab.setAttribute("aria-pressed", String(tab.classList.contains("active")));
  tab.addEventListener("click", async () => {
    const playerView = tab.dataset.view === "player";
    const forceView = tab.dataset.view === "force";
    currentView = tab.dataset.view;
    document.querySelectorAll(".view-tab").forEach(button => {
      const active = button === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    document.getElementById("dashboard").classList.toggle("player-view", playerView);
    document.getElementById("dashboard").classList.toggle("force-view", forceView);
    document.getElementById("outcomeControls").open = forceView;
    setText("spinButtonEyebrow", forceView ? "Start normal sequence" : "Start round");
    setText("spinButtonLabel", forceView ? "Run forced result" : "Spin the wheel");
    try {
      await postJson("/api/player_mode", { running: playerView });
      if (playerView) logLine("Player view enabled; 15-second betting cycle started.");
      if (forceView) logLine("Force Play enabled; forced rounds will use the normal 15-second betting sequence.");
    } catch (error) {
      showError(error);
    }
  });
});

window.addEventListener("message", async event => {
  const message = event.data;
  if (!message) return;
  if (message.type === "golden-tornado:set-view") {
    if (!["simulator", "force", "player"].includes(message.view)) return;
    document.querySelector(`.view-tab[data-view="${message.view}"]`)?.click();
    return;
  }
  if (message.type !== "golden-tornado:spin") return;
  try {
    await postJson("/api/spin", {
      ...(message.options || {}),
      full_sequence: currentView === "force",
    });
    window.parent.postMessage({ type: "golden-tornado:command", ok: true }, "*");
  } catch (error) {
    window.parent.postMessage({ type: "golden-tornado:command", ok: false, error: error.message }, "*");
  }
});

document.querySelectorAll(".chip").forEach(chip => {
  chip.addEventListener("click", () => {
    selectedChip = Number(chip.dataset.chip);
    document.querySelectorAll(".chip").forEach(button => button.classList.toggle("selected", button === chip));
  });
});

document.querySelectorAll(".player-outcome").forEach(button => {
  button.addEventListener("click", async () => {
    document.getElementById("playerError").textContent = "";
    try {
      const result = await postJson("/api/player_bet", { option: button.dataset.playerBet, amount: selectedChip });
      updateState(result.state);
    } catch (error) {
      document.getElementById("playerError").textContent = error.message;
    }
  });
});

document.getElementById("playerClearBets").addEventListener("click", async () => {
  document.getElementById("playerError").textContent = "";
  try {
    const result = await postJson("/api/player_bet", { clear: true });
    updateState(result.state);
  } catch (error) {
    document.getElementById("playerError").textContent = error.message;
  }
});

document.getElementById("submitBackv2Bet").addEventListener("click", async event => {
  const button = event.currentTarget;
  const resultLine = document.getElementById("backv2Result");
  document.getElementById("playerError").textContent = "";
  resultLine.textContent = "";
  resultLine.classList.remove("rejected");

  const positions = Object.fromEntries(
    Object.entries(currentState.bets || {}).filter(([, amount]) => Number(amount) > 0)
  );

  button.disabled = true;
  try {
    const result = await postJson("/api/backv2/bet", {
      backv2_url: document.getElementById("backv2Url").value,
      user_key: document.getElementById("backv2UserKey").value,
      table_id: document.getElementById("backv2TableId").value,
      positions,
    });
    if (result.accepted) {
      const balance = result.response && result.response.balance;
      resultLine.textContent = balance === undefined
        ? `BackV2 accepted €${Number(result.request.total).toFixed(2)}`
        : `BackV2 accepted · balance €${Number(balance).toFixed(2)}`;
      logLine(`BackV2 accepted wager ${result.request.id}.`);
    } else {
      const errorCode = result.response && result.response.errorCode;
      const message = result.response && result.response.message;
      resultLine.classList.add("rejected");
      resultLine.textContent = `BackV2 rejected${errorCode === undefined ? "" : ` [${errorCode}]`}: ${message || "unknown error"}`;
      logLine(`BackV2 rejected wager${errorCode === undefined ? "" : ` (${errorCode})`}.`);
    }
  } catch (error) {
    resultLine.classList.add("rejected");
    resultLine.textContent = error.message;
  } finally {
    updatePlayerView(currentState);
  }
});

tornadoButtons.forEach(button => {
  button.addEventListener("click", async () => {
    if (button.disabled || !currentState.tornado_selection_open) return;
    const roundId = currentState.tornado_round_id;
    tornadoPickRound = roundId;
    setText("tornadoError", "");
    updateTornado(currentState);
    try {
      await postJson("/api/tornado_pick", { tile: Number(button.dataset.tile), round_id: roundId });
    } catch (error) {
      if (currentState.tornado_round_id === roundId) {
        tornadoPickRound = null;
        updateTornado(currentState);
        setText("tornadoError", error.message);
      }
    }
  });
});

function updateForcedBonusOptions() {
  const base = document.getElementById("forcedSegment").value;
  const bonus = base === "WIND" ? document.getElementById("forcedFinal").value : base;
  const select = document.getElementById("forcedTower");
  select.querySelectorAll("option[data-bonus]").forEach(option => {
    option.disabled = option.dataset.bonus !== bonus;
    option.hidden = option.disabled;
  });
  if (select.selectedOptions[0]?.disabled) select.value = "";
}
document.getElementById("forcedSegment").addEventListener("change", updateForcedBonusOptions);
document.getElementById("forcedFinal").addEventListener("change", updateForcedBonusOptions);
updateForcedBonusOptions();

document.querySelectorAll(".storm-cloud").forEach(button => {
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    document.querySelectorAll(".storm-cloud").forEach(cloud => { cloud.disabled = true; });
    try {
      await postJson("/api/storm_pick", { cloud: Number(button.dataset.cloud) });
      logLine(`Storm cloud ${Number(button.dataset.cloud) + 1} selected.`);
    } catch (error) {
      showError(error);
    }
  });
});

document.getElementById("saveTcp").addEventListener("click", async () => {
  try {
    const result = await postJson("/api/tcp_config", {
      bind_host: document.getElementById("tcpHost").value,
      port: Number(document.getElementById("tcpPort").value),
      enabled: document.getElementById("tcpEnabled").checked,
    });
    logLine(`TCP ${result.enabled ? `listening on ${result.bind_host}:${result.port}` : "disabled"}.`);
  } catch (error) {
    logLine(`TCP configuration error: ${error.message}`);
  }
});

document.getElementById("sendManual").addEventListener("click", async () => {
  try {
    await postJson("/api/state", {
      game_state: document.getElementById("manualState").value,
      base_result: document.getElementById("manualBase").value || null,
      final_result: document.getElementById("manualFinal").value || null,
      winning_multiplier: Number(document.getElementById("manualMultiplier").value || 0),
    });
    logLine("Manual state broadcast to TCP clients.");
  } catch (error) {
    logLine(`Manual state rejected: ${error.message}`);
  }
});

const events = new EventSource("/api/events");
events.addEventListener("open", () => {
  setCrashConnection(true);
  logLine("Browser event stream connected.");
});
events.addEventListener("error", () => setCrashConnection(false));
events.addEventListener("state", event => updateState(JSON.parse(event.data)));
events.addEventListener("wheel_spin", event => {
  const data = JSON.parse(event.data);
  animateWheel(data.WheelPosition, data.DurationMs, data.Direction);
  logLine(`${data.Stage}: wheel targeting ${displaySegment(data.TargetSegment)}.`);
});
events.addEventListener("tower_start", event => {
  const data = JSON.parse(event.data);
  logLine(`${displaySegment(data.Bonus)} tower activated.`);
});
events.addEventListener("storm_scramble", event => {
  const data = JSON.parse(event.data);
  document.getElementById("stormGame").style.setProperty("--storm-scramble-duration", `${data.DurationMs}ms`);
  logLine("STORM: tornado scrambling the three clouds.");
});
events.addEventListener("simulator_error", event => {
  const data = JSON.parse(event.data);
  logLine(`Simulator error: ${data.Error}`);
});
events.onerror = () => logLine("Browser event stream reconnecting\u2026");

updateState(initialState);
setInterval(updatePlayerCountdown, 200);
updatePlayerCountdown();
requestAnimationFrame(renderFrame);
logLine("Golden Tornado trial simulator ready.");
