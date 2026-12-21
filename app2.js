import { cutoutHead, cutoutEllipse } from "./cutout.js";
import { Renderer } from "./render2.js";
import { HostSim, COSTS } from "./sim2.js";
import { Net, makeRoomCode } from "./net.js";

const myId =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "id-" + Math.random().toString(36).slice(2);
const WS_PORT = (parseInt(location.port || "80", 10) || 80) + 1;

let role = null;
let mySlot = -1;
let sim = null;
let latest = null;
let lastShopSync = 0;
let rxCount = 0;
let helloTimer = null;
let currentWallPng = null;
const pending = new Map();
const pendingAddr = new Map();
const denied = new Set();
const approved = new Set();
const approveQueue = [];
let currentApproval = null;

const $ = (id) => document.getElementById(id);
const renderer = new Renderer($("game"));

class Sfx {
  constructor() {
    this.ac = null;
  }
  ensure() {
    if (!this.ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ac = new AC();
    }
    if (this.ac && this.ac.state === "suspended") this.ac.resume();
  }
  tone(freq, dur, type = "square", gain = 0.04, slide = 0) {
    if (!this.ac) return;
    const t = this.ac.currentTime;
    const osc = this.ac.createOscillator();
    const g = this.ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.ac.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
  flap() {
    this.tone(520, 0.08, "square", 0.03, -180);
  }
  score() {
    this.tone(660, 0.09);
    setTimeout(() => this.tone(880, 0.12), 90);
  }
  hit() {
    this.tone(220, 0.25, "sawtooth", 0.06, -160);
  }
  revive() {
    this.tone(440, 0.1);
    setTimeout(() => this.tone(660, 0.1), 100);
    setTimeout(() => this.tone(880, 0.16), 200);
  }
}
const sfx = new Sfx();

function relaySend(obj) {
  net.relaySend(obj);
}

function sendGame(obj) {
  if (role === "host") net.broadcastGame(obj);
  else net.sendToHome(obj);
}

const net = new Net(myId, null, {
  onRelay: (msg) => handleRelay(msg),
  onSigOffer: (from, sdp) => queueOffer(from, sdp, "relay"),
  onSigAnswer: async (sdp) => {
    try {
      await net.guestAcceptAnswer(sdp);
      setConn("Connected.");
      armFallbackCheck();
      $("connectBox").classList.add("hidden");
      $("headMenu").classList.remove("hidden");
    } catch (err) {
      setConn("Bad answer code.");
    }
  },
  onPeerOpen: (peerId) => peerOpened(peerId),
  onPeerClose: (peerId) => peerClosed(peerId),
  onGame: (from, msg) => handleGame(from, msg),
  onRoomTaken: () => setConn("Room code already taken. Create a new room."),
});

function stopHello() {
  if (helloTimer) clearInterval(helloTimer);
  helloTimer = null;
}

function showNextApproval() {
  if (currentApproval || !sim) return;
  const from = approveQueue.shift();
  if (!from) return;
  currentApproval = from;
  const free = sim.players.find((p) => !p.active);
  $("approveText").textContent = `${pending.get(from).addr} wants to join${free ? ` as P${free.slot + 1}` : " as spectator"}. Allow?`;
  $("approveBox").classList.remove("hidden");
}

async function doAccept(from, sdp, manual) {
  approved.add(from);
  try {
    const ans = await net.hostAcceptOffer(from, sdp);
    if (manual || !net.useRelay) {
      $("manHostOut").value = ans;
      setConn("Answer code ready. Send it to the player.");
    } else {
      relaySend({ t: "sig", from: myId, to: from, data: { kind: "answer", sdp: ans } });
      setConn("Player allowed. Connecting…");
    }
  } catch (err) {
    setConn("Join failed: " + err.message);
  }
}

$("allowBtn").addEventListener("click", () => {
  if (!currentApproval || !sim) return;
  const from = currentApproval;
  const entry = pending.get(from);
  currentApproval = null;
  pending.delete(from);
  $("approveBox").classList.add("hidden");
  if (entry.kind === "manual") {
    doAccept(from, entry.sdp, true).catch((err) => setConn("Join failed: " + err.message));
  } else if (entry.kind === "cloud") {
    const slot = sim.assign(from);
    net.sendToPeer(from, { t: "assign", to: from, slot });
    setConn(`Allowed P${slot + 1}.`);
  } else {
    approved.add(from);
    assignGuest(from);
    relaySend({ t: "allow", to: from });
    armFallbackCheck();
  }
  showNextApproval();
});

$("denyBtn").addEventListener("click", () => {
  if (!currentApproval || !sim) return;
  const from = currentApproval;
  const entry = pending.get(from);
  currentApproval = null;
  pending.delete(from);
  denied.add(from);
  if (!entry.manual) relaySend({ t: "deny", to: from });
  $("approveBox").classList.add("hidden");
  showNextApproval();
});

function setConn(text) {
  $("conn").textContent = text;
  $("ovStatus").textContent = text;
}

window.addEventListener("error", (e) => {
  setConn("Page error: " + (e.message || "unknown"));
});

function playEvents(evs) {
  for (const ev of evs) {
    if (ev.k === "flap") {
      renderer.flap(ev.p);
      if (ev.p === mySlot) sfx.flap();
    } else if (ev.k === "score") {
      if (ev.p === mySlot) sfx.score();
    } else if (ev.k === "hit") {
      sfx.hit();
    } else if (ev.k === "revive") {
      sfx.revive();
    }
  }
}

function queueOffer(from, sdp, kind) {
  if (approved.has(from)) {
    if (kind === "manual") doAccept(from, sdp, true).catch((err) => setConn("Join failed: " + err.message));
    return;
  }
  if (denied.has(from)) {
    if (kind === "relay") relaySend({ t: "deny", to: from });
    return;
  }
  if (pending.has(from)) return;
  pending.set(from, {
    addr: kind === "manual" ? "A manual code (no address)" : pendingAddr.get(from) || "a room joiner",
    sdp,
    kind,
  });
  approveQueue.push(from);
  showNextApproval();
}

function handleRelay(msg) {
  if (msg.t === "hello" && role === "host") {
    pendingAddr.set(msg.from, msg._addr || "unknown device");
    if (sim.slots.has(msg.from)) {
      relaySend({ t: "assign", to: msg.from, slot: sim.slots.get(msg.from) });
      return;
    }
    if (denied.has(msg.from)) {
      relaySend({ t: "deny", to: msg.from });
      return;
    }
    if (!pending.has(msg.from)) {
      pending.set(msg.from, { addr: pendingAddr.get(msg.from), sdp: null, manual: false });
      approveQueue.push(msg.from);
      showNextApproval();
    }
    return;
  }
  if (msg.t === "deny" && msg.to === myId) {
    stopHello();
    setConn("The host declined your join request.");
    return;
  }
  if (msg.t === "allow" && msg.to === myId && role === "guest") {
    setConn("Allowed. Creating join code…");
    net.guestMakeOffer()
      .then((sdp) => {
        relaySend({ t: "sig", from: myId, to: "host", data: { kind: "offer", sdp } });
        setConn("Join code sent. Waiting for the host…");
      })
      .catch((err) => setConn("Join failed: " + err.message));
    return;
  }
  if (msg.t === "assign" && msg.to === myId) {
    takeSlot(msg.slot);
  }
}

function takeSlot(slot) {
  mySlot = slot;
  stopHello();
  $("connectBox").classList.add("hidden");
  $("headMenu").classList.remove("hidden");
  $("shopCard").hidden = slot < 0 || slot > 2;
  $("who").textContent =
    slot === 3 ? "You are spectating." : `You are P${slot + 1}${role === "host" ? " (host)" : ""}.`;
}

function armFallbackCheck() {
  setTimeout(() => {
    let open = false;
    if (role === "host") open = net.peerIdsWithOpenChannel().length > 0;
    else {
      const e = net.peers.get("host");
      open = !!(e && e.dc && e.dc.readyState === "open");
    }
    if (open || net.fallback) return;
    net.fallback = true;
    setConn("WebRTC is blocked here; using the relay instead.");
  }, 4000);
}

function handleGame(from, msg) {
  if (msg.t === "state" && role === "guest") {
    latest = msg;
    playEvents(msg.events || []);
    return;
  }
  if (msg.t === "assign" && role === "guest") {
    takeSlot(msg.slot);
    return;
  }
  if (msg.t === "input" && role === "host") {
    rxCount++;
    sim.handleInput(from, msg.kind, msg.up);
    return;
  }
  if (msg.t === "sprite") {
    if (role === "host") {
      const slot = sim.slots.get(from);
      if (slot == null || slot > 2) return;
      sim.players[slot].spriteSet = !!msg.png;
      applySprite(slot, msg.png);
      net.broadcastGame({ t: "sprite", from: msg.from || from, slot, png: msg.png });
    } else {
      applySprite(msg.slot, msg.png);
    }
    return;
  }
  if (msg.t === "wall") {
    renderer.setWallFromData(msg.png);
  }
}

function assignGuest(fromId) {
  const slot = sim.assign(fromId);
  relaySend({ t: "assign", to: fromId, slot });
}

function peerOpened(peerId) {
  if (role === "host") {
    const slot = sim.slots.get(peerId);
    const entry = net.peers.get(peerId);
    if (slot != null) net.sendToPeer(peerId, { t: "assign", to: peerId, slot });
    else if (entry && entry.conn) queueOffer(peerId, null, "cloud");
    if (currentWallPng) net.sendToPeer(peerId, { t: "wall", png: currentWallPng });
    setConn(`Connected: ${peerId.slice(0, 8)}…`);
  } else {
    setConn("Connected.");
    stopHello();
    $("connectBox").classList.add("hidden");
    $("headMenu").classList.remove("hidden");
  }
}

function peerClosed(peerId) {
  if (role === "guest") {
    setConn("Lost the host connection.");
    return;
  }
  const slot = sim.slots.get(peerId);
  if (slot != null) {
    sim.slots.delete(peerId);
    const p = sim.players[slot];
    p.active = false;
    p.alive = false;
    p.spriteSet = false;
    p.ghost = null;
  }
  setConn("A player left.");
}

function setupHost(label) {
  role = "host";
  net.role = "host";
  if (!sim) {
    sim = new HostSim();
    sim.players[0].active = true;
    sim.players[0].alive = true;
    sim.slots.set(myId, 0);
    mySlot = 0;
    $("shopCard").hidden = false;
    $("wall-card").classList.remove("locked");
    $("startBtn").classList.remove("hidden");
  }
  $("who").textContent = `You are P1 (host${label ? ", " + label : ""}).`;
  $("connectBox").classList.add("hidden");
  $("headMenu").classList.remove("hidden");
  if (label === "solo") sim.start();
}

function connect(url, asRole) {
  setConn("Connecting…");
  net.relayConnect(url)
    .then(() => {
      net.ws.onclose = () => {
        net.useRelay = false;
        setConn("Disconnected from the host.");
      };
      if (asRole === "host") {
        setupHost("");
        setConn("Connected — you are the host.");
      } else {
        role = "guest";
        net.role = "guest";
        $("startBtn").classList.add("hidden");
        setConn("Connected. Waiting for host approval…");
        relaySend({ t: "hello", from: myId });
        helloTimer = setInterval(() => relaySend({ t: "hello", from: myId }), 2000);
      }
    })
    .catch(() => {
      setConn("No relay server there. Use manual codes below.");
      $("manualBox").classList.remove("hidden");
    });
}

$("hostBtn").addEventListener("click", () => {
  sfx.ensure();
  connect(`ws://${location.hostname}:${WS_PORT}/`, "host");
});
$("soloBtn").addEventListener("click", () => {
  sfx.ensure();
  setupHost("solo");
});
$("mpBtn").addEventListener("click", () => {
  $("connectBox").classList.remove("hidden");
});
$("joinBtn").addEventListener("click", () => {
  sfx.ensure();
  $("joinRow").classList.remove("hidden");
});
$("goJoin").addEventListener("click", () => {
  const addr = $("addrInput").value.trim() || location.hostname;
  connect(`ws://${addr}:${WS_PORT}/`, "guest");
});
$("addrInput").value = location.hostname;
$("manualLink").addEventListener("click", () => {
  $("manualBox").classList.toggle("hidden");
});

function flapNow() {
  sfx.ensure();
  if (role === "host") sim.handleInput(myId, "flap");
  else sendGame({ t: "input", from: myId, kind: "flap" });
}
$("game").addEventListener("pointerdown", flapNow);
window.addEventListener("keydown", (e) => {
  if (e.code === "Space" || e.code === "ArrowUp") {
    e.preventDefault();
    if (!$("connectBox").classList.contains("hidden")) return;
    flapNow();
  }
});

$("startBtn").addEventListener("click", () => {
  if (role === "host") sim.start();
  $("headMenu").classList.add("hidden");
});
$("backBtn").addEventListener("click", () => {
  $("headMenu").classList.add("hidden");
});
$("headsBtn").addEventListener("click", () => {
  $("headMenu").classList.remove("hidden");
});

for (const [id, up] of [["buyW", "w"], ["buyL", "l"], ["buyS", "s"]]) {
  $(id).addEventListener("click", () => {
    sfx.ensure();
    if (role === "host") sim.handleInput(myId, "buy", up);
    else sendGame({ t: "input", from: myId, kind: "buy", up });
  });
}

function myPlayer() {
  if (mySlot < 0 || mySlot > 2) return null;
  if (role === "host") return sim.players[mySlot];
  if (!latest) return null;
  return latest.players[mySlot] || null;
}

function syncShop() {
  const p = myPlayer();
  if (!p) return;
  $("coins").textContent = String(p.coins);
  const w = p.upg.w;
  $("buyW").textContent = w >= 3 ? "Wings MAX" : `Wings → ${w + 1} (${COSTS.w[w]}c)`;
  $("buyW").disabled = w >= 3 || p.coins < COSTS.w[w];
  $("buyL").textContent = p.upg.l ? "Light body ✓" : `Light body (${COSTS.l[0]}c)`;
  $("buyL").disabled = p.upg.l || p.coins < COSTS.l[0];
  $("buyS").textContent = p.shield
    ? "Shield ready"
    : p.upg.s
      ? `Shield recharging (${Math.max(0, 8 - (p.psh || 0))})`
      : `Shield (${COSTS.s[0]}c)`;
  $("buyS").disabled = p.upg.s || p.coins < COSTS.s[0];
  $("headHint").textContent =
    mySlot >= 0 && mySlot <= 2 && !renderer.playerSprites[mySlot]
      ? "No head yet: press Heads, then upload, phone cam or webcam."
      : "";
}

// ---- manual signaling codes ----
$("manHostAdd").addEventListener("click", () => {
  const sdp = $("manHostIn").value.trim();
  if (!sdp) return;
  setupHost("manual");
  queueOffer("m" + Math.random().toString(36).slice(2, 8), sdp, "manual");
});
$("manHostCopy").addEventListener("click", () => {
  navigator.clipboard.writeText($("manHostOut").value);
});
$("manGuestMake").addEventListener("click", async () => {
  role = "guest";
  net.role = "guest";
  $("startBtn").classList.add("hidden");
  try {
    $("manGuestOut").value = await net.guestMakeOffer();
    setConn("Join code ready. Send it to the host.");
  } catch (err) {
    setConn("Could not create code: " + err.message);
  }
});
$("manGuestCopy").addEventListener("click", () => {
  navigator.clipboard.writeText($("manGuestOut").value);
});
$("manGuestGo").addEventListener("click", async () => {
  try {
    await net.guestAcceptAnswer($("manGuestIn").value.trim());
    setConn("Connected.");
    $("connectBox").classList.add("hidden");
    $("headMenu").classList.remove("hidden");
  } catch (err) {
    setConn("Bad answer code.");
  }
});

// ---- head upload ----
function fitView(src, cw, ch, margin = 14) {
  const s = Math.min((cw - margin) / src.width, (ch - margin) / src.height);
  return { s, ox: (cw - src.width * s) / 2, oy: (ch - src.height * s) / 2 };
}

function drawChecker(ctx, w, h) {
  const n = 12;
  for (let y = 0; y < h / n; y++) {
    for (let x = 0; x < w / n; x++) {
      ctx.fillStyle = (x + y) % 2 ? "#e6e6e6" : "#f7f7f7";
      ctx.fillRect(x * n, y * n, n, n);
    }
  }
}

function downscale(src, maxSide) {
  const m = Math.max(src.width, src.height);
  if (m <= maxSide) return src;
  const k = maxSide / m;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(src.width * k));
  c.height = Math.max(1, Math.round(src.height * k));
  const x = c.getContext("2d");
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = "high";
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function makeSlot(prefix, statusDefault, onCut, onEdit) {
  const root = $(prefix + "-card");
  const inputs = root.querySelectorAll("input[type=file]");
  const canvas = root.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const status = root.querySelector(".status");
  const eraseBtn = root.querySelector('[data-act=erase]');
  const boxBtn = root.querySelector('[data-act=box]');
  const clearBtn = root.querySelector('[data-act=clear]');

  let bitmap = null;
  let cut = null;
  let erasing = false;
  let boxMode = false;
  let view = null;
  let selStart = null;
  let selRect = null;

  function setStatus(msg) {
    status.textContent = msg;
  }

  function redraw() {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    drawChecker(ctx, w, h);
    const src = cut || bitmap;
    if (src) {
      view = fitView(src, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(src, view.ox, view.oy, src.width * view.s, src.height * view.s);
    } else {
      view = null;
    }
    if (selRect) {
      ctx.strokeStyle = "#e33";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(selRect.x, selRect.y, selRect.w, selRect.h);
      ctx.setLineDash([]);
    }
    eraseBtn.disabled = !cut || boxMode;
    boxBtn.disabled = !bitmap || root.classList.contains("locked");
    clearBtn.disabled = !bitmap && !cut;
    eraseBtn.classList.toggle("on", erasing);
    boxBtn.classList.toggle("on", boxMode);
  }

  async function useBitmap(bmp) {
    bitmap = downscale(bmp, 768);
    cut = null;
    boxMode = false;
    erasing = false;
    selRect = null;
    redraw();
    setStatus("Cutting out the head… (the model downloads on first use)");
    try {
      cut = await cutoutHead(bitmap);
      setStatus("Done. Drag to erase stray pixels, or re-mark with a box.");
      if (onCut) onCut(cut);
    } catch (err) {
      boxMode = true;
      setStatus(
        err && err.message === "no head found in the photo"
          ? "No head found. Draw a box around the head."
          : "Cut-out model not available. Draw a box around the head.",
      );
    }
    redraw();
  }

  async function useFile(file) {
    let bmp;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      bmp = await createImageBitmap(file);
    }
    await useBitmap(bmp);
  }

  for (const inp of inputs) {
    inp.addEventListener("change", () => {
      if (root.classList.contains("locked")) return;
      if (inp.files && inp.files[0]) useFile(inp.files[0]);
      inp.value = "";
    });
  }

  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!bitmap && !cut) return;
    canvas.setPointerCapture(e.pointerId);
    const p = canvasPoint(e);
    if (boxMode) {
      selStart = p;
      selRect = { x: p.x, y: p.y, w: 0, h: 0 };
    } else if (erasing && cut) {
      eraseAt(p);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const p = canvasPoint(e);
    if (boxMode && selStart) {
      selRect = {
        x: Math.min(selStart.x, p.x),
        y: Math.min(selStart.y, p.y),
        w: Math.abs(p.x - selStart.x),
        h: Math.abs(p.y - selStart.y),
      };
      redraw();
    } else if (erasing && cut) {
      eraseAt(p);
    }
  });

  canvas.addEventListener("pointerup", () => {
    if (boxMode && selStart && selRect && selRect.w > 8 && selRect.h > 8 && view) {
      const rect = {
        x: (selRect.x - view.ox) / view.s,
        y: (selRect.y - view.oy) / view.s,
        w: selRect.w / view.s,
        h: selRect.h / view.s,
      };
      cut = cutoutEllipse(bitmap, rect);
      boxMode = false;
      selRect = null;
      selStart = null;
      setStatus("Done. Drag to erase stray pixels.");
      if (onCut) onCut(cut);
      redraw();
    } else if (erasing && cut && onEdit) {
      onEdit(cut);
    }
    selStart = null;
  });

  function eraseAt(p) {
    if (!view || !cut) return;
    const cctx = cut.getContext("2d");
    cctx.save();
    cctx.globalCompositeOperation = "destination-out";
    const r = 16 / view.s;
    const x = (p.x - view.ox) / view.s;
    const y = (p.y - view.oy) / view.s;
    cctx.beginPath();
    cctx.arc(x, y, r, 0, Math.PI * 2);
    cctx.fill();
    cctx.restore();
    redraw();
  }

  eraseBtn.addEventListener("click", () => {
    erasing = !erasing;
    boxMode = false;
    selRect = null;
    redraw();
  });
  boxBtn.addEventListener("click", () => {
    boxMode = !boxMode;
    erasing = false;
    selRect = null;
    setStatus(boxMode ? "Draw a box around the head." : statusDefault);
    redraw();
  });
  clearBtn.addEventListener("click", () => {
    bitmap = null;
    cut = null;
    boxMode = false;
    erasing = false;
    selRect = null;
    setStatus(statusDefault);
    if (onEdit) onEdit(null);
    redraw();
  });

  redraw();
  return { useBitmap };
}

function applySprite(slot, png) {
  if (!png) {
    renderer.setPlayerSprite(slot, null);
    return;
  }
  const img = new Image();
  img.onload = () => renderer.setPlayerSprite(slot, img);
  img.src = png;
}

const birdSlot = makeSlot(
  "bird",
  "Optional. We cut the head out and add wings.",
  (cut) => {
    const png = cut.toDataURL("image/png");
    applySprite(mySlot, png);
    if (role === "host" && sim) sim.players[mySlot].spriteSet = true;
    sendGame({ t: "sprite", from: myId, slot: role === "host" ? 0 : mySlot, png });
  },
  (cut) => {
    if (role === "host" && sim) sim.players[mySlot].spriteSet = !!cut;
    sendGame({ t: "sprite", from: myId, slot: role === "host" ? 0 : mySlot, png: cut ? cut.toDataURL("image/png") : null });
  },
);
makeSlot(
  "wall",
  "Host only. The pipes will carry this head.",
  (cut) => {
    currentWallPng = cut.toDataURL("image/png");
    renderer.setWallFromData(currentWallPng);
    sendGame({ t: "wall", png: currentWallPng });
  },
);

// ---- webcam capture ----
let camStream = null;

function stopCam() {
  if (camStream) for (const tr of camStream.getTracks()) tr.stop();
  camStream = null;
  $("camVideo").srcObject = null;
  $("camBox").classList.add("hidden");
}

$("camBtn").addEventListener("click", async () => {
  sfx.ensure();
  $("camHint").textContent = "Starting camera…";
  $("camBox").classList.remove("hidden");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $("camHint").textContent =
      "This browser blocks the webcam on a plain http page. Use localhost, https, Upload photo or Phone cam.";
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    $("camVideo").srcObject = camStream;
    $("camVideo").play().catch(() => {});
    $("camHint").textContent = "Sit close to the camera, face the light.";
  } catch (err) {
    const name = err && err.name ? err.name : "Error";
    $("camHint").textContent =
      name === "NotAllowedError"
        ? "Camera permission denied. Android: tap the padlock or tune icon in the address bar, Permissions, Camera, Allow. iPhone: aA, Website Settings, Camera, Allow. Then retry."
        : `Webcam blocked (${name}). Use Upload photo or Phone cam.`;
  }
});

$("camClose").addEventListener("click", stopCam);

$("camShot").addEventListener("click", async () => {
  const v = $("camVideo");
  for (let i = 0; i < 50 && !v.videoWidth; i++) {
    v.play().catch(() => {});
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!v.videoWidth) {
    $("camHint").textContent = "Camera produced no frames. Close and retry, or use Upload photo.";
    return;
  }
  const c = document.createElement("canvas");
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  const x = c.getContext("2d");
  x.translate(c.width, 0);
  x.scale(-1, 1);
  x.drawImage(v, 0, 0);
  stopCam();
  await birdSlot.useBitmap(c);
});

// ---- join hints and QR ----
function drawQr(cv, url, scale) {
  const qr = window.qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  const pad = 2;
  cv.width = cv.height = (n + pad * 2) * scale;
  const x = cv.getContext("2d");
  x.fillStyle = "#fff";
  x.fillRect(0, 0, cv.width, cv.height);
  x.fillStyle = "#000";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) x.fillRect((c + pad) * scale, (r + pad) * scale, scale, scale);
    }
  }
}

let joinUrl = null;

const buildVersion = window.__HF_VERSION__ || "unknown";
$("verLine").textContent = "Build " + buildVersion;
$("verMenu").textContent = "Build " + buildVersion;

function setupJoinHints() {
  const lan = window.__HF_LAN__;
  if (!lan) {
    // static hosting: no LAN server to advertise, no relay to join
    $("joinCard").style.display = "none";
    $("mpRow").style.display = "none";
    return;
  }
  const port = lan.port || location.port || "80";
  joinUrl = `http://${lan.ip}:${port}/`;
  $("joinIp").textContent = joinUrl;
  $("joinLocal").textContent = lan.local && lan.local !== lan.ip ? `http://${lan.local}:${port}/` : "";
  if (window.qrcode) {
    try {
      drawQr($("qr"), joinUrl, 4);
    } catch {
      $("joinIp").textContent = joinUrl + " (QR failed)";
    }
  }
}

$("qrFullBtn").addEventListener("click", () => {
  if (!joinUrl) return;
  openQr(joinUrl);
});
$("qrClose").addEventListener("click", () => {
  $("qrBox").classList.add("hidden");
});

function openQr(url, label) {
  joinUrl = url;
  $("qrBigUrl").textContent = label || url;
  if (window.qrcode) drawQr($("qrBig"), url, 12);
  $("qrBox").classList.remove("hidden");
}

$("roomBtn").addEventListener("click", async () => {
  sfx.ensure();
  const code = makeRoomCode();
  try {
    role = "host";
    net.role = "host";
    setupHost("room");
    await net.cloudHost(code);
    openQr(location.href.split("#")[0] + "#join=" + code, `Room code: ${code}`);
    setConn(`Room ${code} is open.`);
  } catch (err) {
    setConn("Room failed: " + (err && err.message ? err.message : err));
  }
});

$("roomJoinBtn").addEventListener("click", () => {
  sfx.ensure();
  const code = $("roomCodeIn").value.trim().toUpperCase();
  if (!code) return;
  role = "guest";
  net.role = "guest";
  setConn(`Connecting to room ${code}…`);
  net
    .cloudJoin(code)
    .then(() => setConn("Room connected. Waiting for approval…"))
    .catch((err) => setConn("Room join failed: " + (err && err.message ? err.message : err)));
});

const roomFromHash = location.hash.match(/#join=([A-Za-z0-9]+)/);
if (roomFromHash) {
  $("roomCodeIn").value = roomFromHash[1].toUpperCase();
  $("roomJoinBtn").click();
}
setupJoinHints();

let last = performance.now();
let lastSend = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  renderer.bannerText = null;
  if (role === "host" && sim && sim.running && sim.players[mySlot] && !sim.players[mySlot].spriteSet) {
    renderer.bannerText = "Choose your head first: press Heads";
  } else if (role === "guest" && latest && latest.running && latest.players[mySlot] && !latest.players[mySlot].spriteSet) {
    renderer.bannerText = "Choose your head first: press Heads";
  }
  if (role === "host" && sim) {
    sim.tick(dt);
    renderer.frame(dt, sim.view(), true);
    if (now - lastSend > 33) {
      const view = sim.view();
      view.events = sim.drainEvents();
      playEvents(view.events);
      net.broadcastGame(view);
      lastSend = now;
    }
  } else if (latest) {
    renderer.frame(dt, latest, false);
  } else {
    renderer.frame(dt, null, true);
  }
  if (now - lastShopSync > 250) {
    lastShopSync = now;
    syncShop();
  }
}
requestAnimationFrame(loop);

window.__hf = {
  get role() {
    return role;
  },
  get mySlot() {
    return mySlot;
  },
  get myId() {
    return myId;
  },
  get rx() {
    return rxCount;
  },
  get sim() {
    return sim;
  },
  get latest() {
    return latest;
  },
  get net() {
    return net;
  },
  handleRelay,
  handleGame,
  renderer,
  send: relaySend,
};