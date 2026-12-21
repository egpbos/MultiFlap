export const W = 420;
export const H = 640;
export const GROUND_H = 84;
export const PIPE_W = 78;
export const GAP = 172;
export const SPACING = 235;
export const SPEED = 168;
export const GRAVITY = 1450;
export const LANES = [80, 210, 340];
export const BASE_R = 24;
export const COSTS = { w: [3, 6, 10], l: [5], s: [8] };
export const SHIELD_PIPES = 8;

function circleRect(cx, cy, r, rx, ry, rw, rh) {
  const nx = Math.max(rx, Math.min(cx, rx + rw));
  const ny = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

function makePlayer(slot) {
  return {
    slot,
    active: false,
    y: H * 0.42,
    vy: 0,
    angle: 0,
    alive: false,
    respawnT: 0,
    invulnT: 0,
    coins: 0,
    upg: { w: 0, l: false, s: false },
    shield: false,
    pipesSinceShield: 0,
    ghost: null,
    spriteSet: false,
  };
}

export class HostSim {
  constructor() {
    this.players = [0, 1, 2].map(makePlayer);
    this.slots = new Map();
    this.pipes = [];
    this.pipeId = 0;
    this.events = [];
    this.running = false;
    this.t = 0;
    this.wipeT = 0;
  }

  assign(fromId) {
    if (this.slots.has(fromId)) return this.slots.get(fromId);
    for (const p of this.players) {
      if (!p.active) {
        p.active = true;
        p.alive = true;
        this.slots.set(fromId, p.slot);
        return p.slot;
      }
    }
    return 3;
  }

  slotOf(fromId) {
    return this.slots.has(fromId) ? this.slots.get(fromId) : null;
  }

  start() {
    this.running = true;
    this.wipeT = 0;
  }

  radius(p) {
    return p.upg.l ? 16 : BASE_R;
  }

  flapV(p) {
    return -420 - 45 * p.upg.w;
  }

  handleInput(fromId, kind, up) {
    const slot = this.slotOf(fromId);
    if (slot == null || slot > 2) return;
    const p = this.players[slot];
    if (kind === "flap") {
      if (!this.running || !p.alive) return;
      if (!p.spriteSet) {
        this.events.push({ k: "nohead", p: slot });
        return;
      }
      p.vy = this.flapV(p);
      this.events.push({ k: "flap", p: slot });
    } else if (kind === "buy") {
      this.buy(p, up);
    }
  }

  buy(p, up) {
    if (!this.running) return;
    const spend = (cost) => {
      if (p.coins >= cost) {
        p.coins -= cost;
        this.events.push({ k: "buy", p: p.slot, u: up });
        return true;
      }
      return false;
    };
    if (up === "w" && p.upg.w < 3 && spend(COSTS.w[p.upg.w])) p.upg.w++;
    else if (up === "l" && !p.upg.l && spend(COSTS.l[0])) p.upg.l = true;
    else if (up === "s" && !p.upg.s && spend(COSTS.s[0])) {
      p.upg.s = true;
      p.shield = true;
    }
  }

  die(p) {
    p.alive = false;
    p.respawnT = 3;
    p.ghost = { x: LANES[p.slot], y: p.y, t: 0 };
    this.events.push({ k: "hit", p: p.slot, fatal: true });
  }

  tick(dt) {
    this.t += dt;
    if (this.wipeT > 0) this.wipeT -= dt;
    if (!this.running) return;

    for (const p of this.pipes) p.x -= SPEED * dt;
    this.pipes = this.pipes.filter((p) => p.x + PIPE_W > -60);
    const last = this.pipes[this.pipes.length - 1];
    if (!last || last.x < W - SPACING) {
      const minY = 70;
      const maxY = H - GROUND_H - GAP - 70;
      this.pipes.push({
        id: ++this.pipeId,
        x: last ? Math.max(W + 10, last.x + SPACING) : W + 40,
        gapY: minY + Math.random() * (maxY - minY),
        tilt: (Math.random() - 0.5) * 0.16,
      });
    }

    let anyActive = false;
    let anyAlive = false;
    for (const p of this.players) {
      if (!p.active) continue;
      anyActive = true;
      if (p.alive) anyAlive = true;
      const x = LANES[p.slot];
      const r = this.radius(p);
      if (p.alive) {
        p.vy += GRAVITY * dt;
        p.y += p.vy * dt;
        if (p.y < r) {
          p.y = r;
          p.vy = 0;
        }
        const target = Math.max(-0.38, Math.min(1.2, (p.vy + 120) / 750));
        p.angle += (target - p.angle) * Math.min(1, dt * 12);
        if (p.invulnT > 0) p.invulnT -= dt;
        for (const pipe of this.pipes) {
          const key = "s" + p.slot;
          if (!pipe[key] && pipe.x + PIPE_W < x - r) {
            pipe[key] = true;
            p.coins++;
            p.pipesSinceShield++;
            if (p.upg.s && p.pipesSinceShield >= SHIELD_PIPES) {
              p.shield = true;
              p.pipesSinceShield = 0;
            }
            this.events.push({ k: "score", p: p.slot });
          }
        }
        if (p.invulnT <= 0) {
          for (const pipe of this.pipes) {
            const hit =
              circleRect(x, p.y, r, pipe.x, -40, PIPE_W, pipe.gapY + 40) ||
              circleRect(x, p.y, r, pipe.x, pipe.gapY + GAP, PIPE_W, H - GROUND_H - pipe.gapY - GAP);
            if (hit) {
              if (p.shield) {
                p.shield = false;
                p.pipesSinceShield = 0;
                p.invulnT = 1;
                this.events.push({ k: "hit", p: p.slot, fatal: false });
              } else {
                this.die(p);
              }
              break;
            }
          }
        }
        if (p.alive && p.y + r >= H - GROUND_H) {
          p.y = H - GROUND_H - r;
          if (p.shield) {
            p.shield = false;
            p.pipesSinceShield = 0;
            p.vy = this.flapV(p);
            p.invulnT = 1;
            this.events.push({ k: "hit", p: p.slot, fatal: false });
          } else {
            this.die(p);
          }
        }
      } else {
        p.respawnT -= dt;
        if (p.ghost) {
          p.ghost.t += dt;
          p.ghost.y = Math.max(40, p.ghost.y - 18 * dt);
          const mate = this.players.find((q) => q.active && q.alive && q.slot !== p.slot);
          if (mate) {
            const tx = LANES[mate.slot];
            p.ghost.x += Math.max(-70 * dt, Math.min(70 * dt, tx - p.ghost.x));
          }
          if (p.ghost.t > 6) p.ghost = null;
        }
        if (p.respawnT <= 0) {
          p.alive = true;
          p.y = H * 0.42;
          p.vy = 0;
          p.invulnT = 1.5;
          p.ghost = null;
          this.events.push({ k: "revive", p: p.slot, auto: true });
        }
      }
    }

    for (const dead of this.players) {
      if (!dead.active || dead.alive || !dead.ghost) continue;
      for (const live of this.players) {
        if (!live.active || !live.alive || live.slot === dead.slot) continue;
        const dx = LANES[live.slot] - dead.ghost.x;
        const dy = live.y - dead.ghost.y;
        if (dx * dx + dy * dy < 32 * 32) {
          dead.alive = true;
          dead.y = dead.ghost.y;
          dead.vy = -200;
          dead.invulnT = 1.5;
          dead.ghost = null;
          dead.respawnT = 0;
          this.events.push({ k: "revive", p: dead.slot, auto: false, by: live.slot });
          break;
        }
      }
    }

    if (anyActive && !anyAlive && this.wipeT <= 0) {
      this.wipeT = 2;
      this.events.push({ k: "wipe" });
    }
  }

  view() {
    return {
      t: "state",
      running: this.running,
      wipe: this.wipeT > 0,
      pipes: this.pipes.map((p) => ({ id: p.id, x: p.x, gapY: p.gapY, tilt: p.tilt })),
      players: this.players.map((p) => ({
        slot: p.slot,
        active: p.active,
        y: p.y,
        angle: p.angle,
        alive: p.alive,
        coins: p.coins,
        upg: { ...p.upg },
        shield: p.shield,
        psh: p.pipesSinceShield,
        spriteSet: p.spriteSet,
        invuln: p.invulnT > 0,
        ghost: p.ghost ? { x: p.ghost.x, y: p.ghost.y, t: p.ghost.t } : null,
      })),
    };
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}