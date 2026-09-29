"use strict";

class TornadoAtmosphere {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.frame = null;
    this.state = null;
    this.phaseStarted = 0;
    this.started = 0;
    this.lastFrame = 0;
    this.rotation = 0;
    this.smoke = this.makeSmoke();
    this.particles = Array.from({ length: 440 }, (_, i) => ({
      height: ((i * 0.61803398875) % 1),
      angle: i * 2.39996323,
      size: 0.65 + ((i * 0.75487766) % 1) * 0.7,
    }));
    this.resizeObserver = new ResizeObserver(() => this.wake());
    this.resizeObserver.observe(canvas);
    this.motion.addEventListener("change", () => this.wake());
    document.addEventListener("visibilitychange", () => this.wake());
  }

  makeSmoke() {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = 64;
    const ctx = sprite.getContext("2d");
    const gradient = ctx.createRadialGradient(29, 26, 1, 32, 32, 31);
    gradient.addColorStop(0, "rgba(222,211,243,.35)");
    gradient.addColorStop(.3, "rgba(164,146,192,.26)");
    gradient.addColorStop(.65, "rgba(89,73,122,.14)");
    gradient.addColorStop(1, "rgba(39,28,59,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    return sprite;
  }

  update(state) {
    const now = performance.now();
    if (state && state.round_id !== this.state?.round_id) {
      this.started = now;
      this.rotation = 0;
    }
    if (state?.phase !== this.state?.phase || state?.round_id !== this.state?.round_id) this.phaseStarted = now;
    this.state = state ? { ...state } : null;
    this.wake();
  }

  wake() {
    if (!this.state || document.hidden) {
      if (this.frame !== null) cancelAnimationFrame(this.frame);
      this.frame = null;
      this.lastFrame = 0;
      return;
    }
    if (this.frame === null) this.frame = requestAnimationFrame(now => this.render(now));
  }

  render(now) {
    this.frame = null;
    if (!this.state || document.hidden) return;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(width * ratio) || this.canvas.height !== Math.round(height * ratio)) {
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
    }
    const ctx = this.ctx;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const reduced = this.motion.matches;
    const age = Math.max(0, (now - this.phaseStarted) / 1000);
    const ended = this.state.phase === "CRASHED" || this.state.phase === "CAPPED";
    const energy = Math.min(1, Math.max(0, Math.log(this.state.multiplier || 1) / Math.log(50)));
    const delta = this.lastFrame ? Math.min((now - this.lastFrame) / 1000, .05) : 0;
    this.lastFrame = now;
    if (!reduced && !ended) this.rotation += delta * (2.2 + energy * 2.8);
    const time = reduced ? 3 : (now - this.started) / 1000;
    const intro = this.state.phase === "INTRO" && !reduced ? Math.min(1, (now - this.started) / 1600) : 1;
    const reveal = 1 - Math.pow(1 - intro, 3);
    const burstAge = reduced ? 2.6 : age;
    ctx.save();
    if (ended && !reduced && age < .55) {
      const shake = (1 - age / .55) * width * .011;
      ctx.translate(Math.sin(age * 89) * shake, Math.cos(age * 67) * shake * .45);
    }
    this.drawGround(ctx, width, height, time, energy, ended, burstAge);
    if (!ended || burstAge < .32) {
      ctx.save();
      ctx.translate(width * .5, height * .9);
      const collapse = ended ? Math.max(0, 1 - burstAge / .32) : 1;
      ctx.scale((.45 + reveal * .55) * collapse, reveal * (ended ? 1 + burstAge : 1));
      ctx.translate(-width * .5, -height * .9);
      ctx.globalAlpha = reveal * collapse;
      this.drawFunnel(ctx, width, height, time, energy);
      ctx.restore();
    }
    if (ended) this.drawBurst(ctx, width, height, burstAge, this.state.phase === "CAPPED", reduced);
    ctx.restore();
    if (!reduced && (!ended || age < 3.2)) this.frame = requestAnimationFrame(next => this.render(next));
  }

  point(p, angle, width, height, time) {
    const radius = width * (.016 + .295 * Math.pow(p, 1.65));
    const bend = Math.sin(time * 1.2 + p * 4) * width * .026 * (1 - p);
    const depth = Math.cos(angle);
    return {
      x: width * .5 + bend + Math.sin(angle) * radius,
      y: height * (.895 - p * .585) + depth * radius * .18,
      depth, radius,
    };
  }

  drawGround(ctx, width, height, time, energy, ended, age) {
    const glow = ctx.createRadialGradient(width * .5, height * .875, 0, width * .5, height * .875, width * .4);
    glow.addColorStop(0, ended ? "rgba(227,140,78,.2)" : `rgba(176,120,245,${.18 + energy * .12})`);
    glow.addColorStop(1, "rgba(40,20,60,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, height * .55, width, height * .45);
    ctx.save();
    ctx.translate(width * .5, height * .895);
    ctx.scale(1, .2);
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.ellipse(0, 0, width * (.12 + i * .07), width * (.12 + i * .07), time * .5 + i, .25, Math.PI * 1.7);
      ctx.strokeStyle = `rgba(195,155,238,${ended ? Math.max(0, .14 - age * .1) : .14 - i * .025})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawFunnel(ctx, width, height, time, energy) {
    const halo = ctx.createRadialGradient(width * .5, height * .57, 0, width * .5, height * .57, width * .42);
    halo.addColorStop(0, `rgba(152,99,217,${.14 + energy * .16})`);
    halo.addColorStop(1, "rgba(82,52,139,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, height * .23, width, height * .74);
    const body = ctx.createLinearGradient(width * .25, 0, width * .77, 0);
    body.addColorStop(0, "rgba(40,31,58,0)");
    body.addColorStop(.3, "rgba(150,128,180,.32)");
    body.addColorStop(.55, "rgba(69,52,99,.6)");
    body.addColorStop(.85, "rgba(186,160,210,.26)");
    body.addColorStop(1, "rgba(51,31,81,0)");
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      for (let j = 0; j <= 40; j++) {
        const p = side === -1 ? j / 40 : 1 - j / 40;
        const point = this.point(p, side * Math.PI / 2, width, height, time);
        if (side === -1 && j === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
    }
    ctx.closePath();
    ctx.fillStyle = body;
    ctx.fill();
    const smoke = this.particles.map(particle => {
      const p = (particle.height + this.rotation * .023) % 1;
      const point = this.point(p, particle.angle + this.rotation - p * 8, width, height, time);
      return { ...point, size: width * (.025 + p * .11) * particle.size, p };
    }).sort((a, b) => a.depth - b.depth);
    const alpha = ctx.globalAlpha;
    for (const point of smoke) {
      ctx.globalAlpha = alpha * (.28 + (point.depth + 1) * .27);
      ctx.drawImage(this.smoke, point.x - point.size, point.y - point.size * .46, point.size * 2, point.size * .92);
    }
    ctx.globalAlpha = alpha;
    for (let strand = 0; strand < 14; strand++) {
      let previous = null;
      for (let j = 0; j <= 65; j++) {
        const p = j / 65;
        const point = this.point(p, this.rotation + strand * Math.PI * 2 / 14 - p * 19, width, height, time);
        if (previous && point.depth > -.15) {
          ctx.beginPath();
          ctx.moveTo(previous.x, previous.y);
          ctx.lineTo(point.x, point.y);
          ctx.strokeStyle = `rgba(225,209,248,${(.035 + Math.max(0, point.depth) * .13) * Math.sin(p * Math.PI)})`;
          ctx.lineWidth = (strand % 3 === 0 ? 1.7 : .7) * width / 460;
          ctx.stroke();
        }
        previous = point;
      }
    }
    for (let i = 0; i < 32; i++) {
      const p = (i / 32 + this.rotation * .016) % 1;
      const angle = i * 2.4 + this.rotation * 1.4;
      const point = this.point(p, angle, width, height, time);
      const spread = 1.25 + (i % 3) * .15;
      const x = width * .5 + (point.x - width * .5) * spread;
      ctx.beginPath();
      ctx.moveTo(x, point.y);
      ctx.lineTo(x + Math.cos(angle) * width * .016, point.y - height * .005);
      ctx.strokeStyle = i % 5 === 0 ? "rgba(255,217,149,.75)" : `rgba(209,190,238,${.18 + Math.max(0, point.depth) * .42})`;
      ctx.lineWidth = i % 5 === 0 ? 2 : 1;
      ctx.stroke();
    }
    for (let i = 0; i < 15; i++) {
      const angle = i * 2.4 + this.rotation * .35;
      const size = width * (.16 + (i % 4) * .016);
      const x = width * .5 + Math.sin(angle) * width * .23;
      const y = height * .31 + Math.cos(angle) * height * .025;
      ctx.drawImage(this.smoke, x - size, y - size * .23, size * 2, size * .46);
    }
  }

  drawBurst(ctx, width, height, age, capped, reduced) {
    if (age < .12) return;
    const t = age - .12;
    const x = width * .5;
    const y = height * .62;
    const color = capped ? "255,217,130" : "255,155,103";
    if (t > 0 && t < .65 && !reduced) {
      const flash = ctx.createRadialGradient(x, y, 0, x, y, width * (.1 + t * .75));
      flash.addColorStop(0, `rgba(255,238,215,${(1 - t / .65) * .8})`);
      flash.addColorStop(.25, `rgba(${color},${(1 - t / .65) * .55})`);
      flash.addColorStop(1, `rgba(${color},0)`);
      ctx.fillStyle = flash;
      ctx.fillRect(0, height * .25, width, height * .75);
    }
    for (let ring = 0; ring < 3; ring++) {
      const progress = Math.max(0, t - ring * .13);
      if (progress <= 0 || progress > 1.15 || reduced) continue;
      ctx.beginPath();
      ctx.ellipse(x, y + ring * height * .07, width * progress * .7, height * progress * (.4 - ring * .09), -.12, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${color},${Math.pow(1 - progress / 1.15, 2) * .7})`;
      ctx.lineWidth = 1 + (1 - progress / 1.15) * 3;
      ctx.stroke();
    }
    for (let i = 0; i < 60; i++) {
      const angle = i * 2.399963;
      const speed = .15 + (i % 9) * .032;
      const distance = (1 - Math.exp(-t * 2)) * width * speed;
      const px = x + Math.cos(angle) * distance;
      const py = y + Math.sin(angle) * distance * .7 + t * t * height * .025;
      const size = width * (.08 + t * .055) * (.5 + (i % 5) * .13);
      ctx.globalAlpha = Math.max(0, 1 - t / 3.2) * .55;
      ctx.drawImage(this.smoke, px - size, py - size * .55, size * 2, size * 1.1);
      if (t < 2.2 && !reduced) {
        ctx.globalAlpha = Math.max(0, 1 - t / 2.2);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - Math.cos(angle) * width * .018 * (1 - t / 2.2), py - Math.sin(angle) * height * .012);
        ctx.strokeStyle = i % 4 === 0 ? "#ffe8c3" : `rgb(${color})`;
        ctx.lineWidth = i % 4 === 0 ? 2 : 1;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
}

const tornadoAtmosphere = new TornadoAtmosphere(document.getElementById("crashCanvas"));
