import { W, H, GROUND_H, PIPE_W, GAP, SPEED, LANES, BASE_R } from "./sim2.js";

const PLAYER_COLORS = ["#e0483e", "#2f7fe0", "#3a9e4f"];
const PLAYER_NAMES = ["P1", "P2", "P3"];

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    this.ctx.scale(dpr, dpr);
    this.wallSprite = null;
    this.playerSprites = [null, null, null];
    this.t = 0;
    this.groundOffset = 0;
    this.phases = [0, 0, 0];
    this.pipeView = new Map();
    this.birdView = [null, null, null];
    this.bannerText = null;
    this.clouds = Array.from({ length: 5 }, () => ({
      x: Math.random() * W,
      y: 40 + Math.random() * (H - GROUND_H - 180),
      s: 0.7 + Math.random() * 0.9,
      speed: 12 + Math.random() * 18,
    }));
  }

  setPlayerSprite(slot, img) {
    if (slot >= 0 && slot <= 2) this.playerSprites[slot] = img;
  }

  setWallFromData(url) {
    const img = new Image();
    img.onload = () => {
      this.wallSprite = img;
    };
    img.src = url;
  }

  flap(slot) {
    if (this.phases[slot] !== undefined) this.phases[slot] = -Math.PI / 2;
  }

  frame(dt, state, immediate) {
    this.t += dt;
    const ctx = this.ctx;
    this.groundOffset = (this.groundOffset + SPEED * dt) % 48;
    for (const c of this.clouds) {
      c.x -= c.speed * dt;
      if (c.x < -120) {
        c.x = W + 120;
        c.y = 40 + Math.random() * (H - GROUND_H - 180);
      }
    }
    for (let i = 0; i < 3; i++) this.phases[i] += dt * 14;

    // smooth pipe positions between host states
    if (state && state.pipes) {
      const seen = new Set();
      for (const p of state.pipes) {
        seen.add(p.id);
        const v = this.pipeView.get(p.id);
        if (!v) this.pipeView.set(p.id, { x: p.x, gapY: p.gapY, tilt: p.tilt });
        else if (immediate) Object.assign(v, p);
        else {
          v.x += (p.x - v.x) * Math.min(1, dt * 20);
          v.gapY = p.gapY;
          v.tilt = p.tilt;
        }
      }
      for (const id of this.pipeView.keys()) if (!seen.has(id)) this.pipeView.delete(id);
    }
    for (const v of this.pipeView.values()) if (!immediate) v.x -= SPEED * dt;

    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#7ec8ff");
    g.addColorStop(1, "#d8f3ff");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    for (const c of this.clouds) this.drawCloud(ctx, c.x, c.y, c.s);
    for (const p of this.pipeView.values()) this.drawPipe(ctx, p);
    this.drawGround(ctx);
    if (state) {
      for (const pl of state.players) {
        if (!pl.active) continue;
        if (pl.ghost) this.drawGhost(ctx, pl);
        if (pl.alive) this.drawBird(ctx, pl, immediate);
      }
    }
    if (state && !state.running) {
      this.banner(ctx, "Waiting for host to start…");
    } else if (state && state.wipe) {
      this.banner(ctx, "WIPEOUT!");
    } else if (this.bannerText) {
      this.banner(ctx, this.bannerText);
    }
  }

  banner(ctx, text) {
    ctx.font = "700 30px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#333";
    ctx.strokeText(text, W / 2, H / 2);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, W / 2, H / 2);
  }

  drawCloud(ctx, x, y, s) {
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    for (const [dx, dy, r] of [[0, 0, 18], [20, -9, 14], [40, 0, 16]]) {
      ctx.beginPath();
      ctx.arc(x + dx * s, y + dy * s, r * s, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawGround(ctx) {
    const y = H - GROUND_H;
    ctx.fillStyle = "#ded28a";
    ctx.fillRect(0, y, W, GROUND_H);
    ctx.fillStyle = "#8ed54f";
    ctx.fillRect(0, y, W, 10);
    ctx.fillStyle = "rgba(0,0,0,0.07)";
    for (let x = -48 - this.groundOffset; x < W; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, y + 10);
      ctx.lineTo(x + 20, y + 10);
      ctx.lineTo(x + 8, y + GROUND_H);
      ctx.lineTo(x - 12, y + GROUND_H);
      ctx.fill();
    }
  }

  drawPipe(ctx, p) {
    const body = (x, y, h, lipY) => {
      ctx.fillStyle = "#6fb63b";
      ctx.fillRect(x, y, PIPE_W, h);
      ctx.fillStyle = "#93d75c";
      ctx.fillRect(x + 9, y, 11, h);
      ctx.fillStyle = "#4d8a28";
      ctx.fillRect(x + PIPE_W - 11, y, 11, h);
      ctx.fillStyle = "#6fb63b";
      ctx.fillRect(x - 6, lipY, PIPE_W + 12, 26);
      ctx.fillStyle = "#93d75c";
      ctx.fillRect(x + 3, lipY, 11, 26);
      ctx.strokeStyle = "#3c6f1f";
      ctx.lineWidth = 3;
      ctx.strokeRect(x - 6, lipY, PIPE_W + 12, 26);
    };
    body(p.x, -40, p.gapY + 40, p.gapY - 26);
    body(p.x, p.gapY + GAP, H - GROUND_H - p.gapY - GAP, p.gapY + GAP);
    const s = this.wallSprite;
    if (!s) return;
    let hw = PIPE_W * 1.7;
    let hh = (hw * s.height) / s.width;
    const maxH = GAP * 0.75;
    if (hh > maxH) {
      hh = maxH;
      hw = (hh * s.width) / s.height;
    }
    const cx = p.x + PIPE_W / 2;
    const head = (cy, rot) => {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.25)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 3;
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.drawImage(s, -hw / 2, -hh / 2, hw, hh);
      ctx.restore();
    };
    head(p.gapY - 12 + hh / 2, p.tilt);
    head(p.gapY + GAP + 12 - hh / 2, -p.tilt);
  }

  drawWing(ctx, side, angle, back) {
    ctx.save();
    ctx.translate(side * 15, -2);
    ctx.rotate(side * (0.3 + angle));
    ctx.fillStyle = back ? "#d8d8d8" : "#ffffff";
    ctx.strokeStyle = "#333";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(side * 15, 0, 17, 8.5, side * 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  drawHeadSprite(ctx, scale, sprite) {
    const s = sprite;
    if (s) {
      const k = Math.min(56 / s.height, 74 / s.width) * scale;
      ctx.drawImage(s, (-s.width * k) / 2, (-s.height * k) / 2, s.width * k, s.height * k);
    } else {
      ctx.fillStyle = "#ffd23e";
      ctx.strokeStyle = "#333";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(8, -8, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#222";
      ctx.beginPath();
      ctx.arc(10, -8, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ff8c42";
      ctx.beginPath();
      ctx.moveTo(18, -1);
      ctx.lineTo(34, 4);
      ctx.lineTo(18, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  drawBird(ctx, pl, immediate) {
    const x = LANES[pl.slot];
    let y = pl.y;
    if (!immediate) {
      const v = this.birdView[pl.slot];
      y = v === null ? pl.y : v + (pl.y - v) * Math.min(1, 0.35);
      this.birdView[pl.slot] = y;
    } else {
      this.birdView[pl.slot] = pl.y;
    }
    const wing = Math.sin(this.phases[pl.slot]) * 0.55;
    const r = pl.upg && pl.upg.l ? 16 : BASE_R;
    ctx.save();
    ctx.translate(x, y);
    if (pl.invuln) ctx.globalAlpha = Math.sin(this.t * 30) > 0 ? 1 : 0.4;
    ctx.rotate(pl.angle);
    this.drawWing(ctx, -1, wing * 0.7, true);
    this.drawHeadSprite(ctx, r / BASE_R, this.playerSprites[pl.slot]);
    this.drawWing(ctx, 1, wing, false);
    ctx.restore();
    if (pl.shield) {
      ctx.strokeStyle = "rgba(60,200,255,0.9)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, r + 8, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = PLAYER_COLORS[pl.slot];
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 3;
    ctx.strokeText(PLAYER_NAMES[pl.slot], x, y - r - 14);
    ctx.fillText(PLAYER_NAMES[pl.slot], x, y - r - 14);
  }

  drawGhost(ctx, pl) {
    const g = pl.ghost;
    const pulse = 1 + Math.sin(this.t * 5) * 0.12;
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.globalAlpha = 0.55;
    this.drawHeadSprite(ctx, 0.9, this.playerSprites[pl.slot]);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(g.x, g.y, 30 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#333";
    ctx.lineWidth = 3;
    ctx.strokeText("fly here to revive", g.x, g.y + 44);
    ctx.fillText("fly here to revive", g.x, g.y + 44);
    ctx.restore();
  }
}