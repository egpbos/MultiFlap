const RTC_CONFIG = { iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }] };

function scrubSdp(sdp) {
  const lines = sdp
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith("a=max-message-size"));
  return lines.join("\r\n") + "\r\n";
}

let PeerCtor = null;

async function loadPeerJs() {
  if (!PeerCtor) {
    const mod = await import("https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm");
    PeerCtor = mod.Peer;
  }
  return PeerCtor;
}

export function makeRoomCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
}

async function packCode(sdp) {
  const text = scrubSdp(sdp);
  if (typeof CompressionStream === "undefined") return "MF0:" + text;
  try {
    const cs = new CompressionStream("deflate-raw");
    const compressed = await new Response(
      new Blob([text]).stream().pipeThrough(cs),
    ).arrayBuffer();
    const bytes = new Uint8Array(compressed);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const packed = "MF1:" + btoa(bin);
    return packed.length < "MF0:".length + text.length ? packed : "MF0:" + text;
  } catch {
    return "MF0:" + text;
  }
}

async function unpackCode(code) {
  code = code.trim();
  if (code.startsWith("MF1:")) {
    const bin = atob(code.slice(4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ds = new DecompressionStream("deflate-raw");
    return await new Response(new Blob([bytes]).stream().pipeThrough(ds)).text();
  }
  return code.startsWith("MF0:") ? code.slice(4) : code;
}

function waitIceComplete(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const done = () => {
      if (pc.iceGatheringState === "complete") {
        pc.removeEventListener("icegatheringstatechange", done);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", done);
    setTimeout(resolve, 2500);
  });
}

export class Net {
  constructor(myId, role, hooks) {
    this.myId = myId;
    this.role = role;
    this.hooks = hooks;
    this.ws = null;
    this.useRelay = false;
    this.peers = new Map();
    this.guestPc = null;
    this.pendingOffers = new Map();
    this.fallback = false;
  }

  relayConnect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => {
        this.useRelay = true;
        resolve();
      };
      ws.onerror = () => reject(new Error("relay unreachable"));
      ws.onclose = () => {
        this.useRelay = false;
      };
      ws.onmessage = (e) => {
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg.t === "sig") {
          const forMe = msg.to === this.myId || (msg.to === "host" && this.role === "host");
          if (!forMe) return;
          if (msg.data.kind === "answer") this.hooks.onSigAnswer(msg.data.sdp);
          else {
            this.pendingOffers.set(msg.from, msg.data.sdp);
            this.hooks.onSigOffer(msg.from, msg.data.sdp);
          }
          return;
        }
        if (msg._to) {
          const forMe = msg._to === this.myId || (msg._to === "host" && this.role === "host");
          if (forMe) this.hooks.onGame(msg._from || msg.from || "relay", msg);
          return;
        }
        if (this.hooks.onRelay) this.hooks.onRelay(msg);
      };
    });
  }

  relaySend(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  wire(dc, peerId) {
    dc.onopen = () => this.hooks.onPeerOpen(peerId);
    dc.onclose = () => this.hooks.onPeerClose(peerId);
    dc.onerror = () => this.hooks.onPeerClose(peerId);
    if (this.role === "guest") this.homeId = peerId;
    dc.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      this.hooks.onGame(peerId, msg);
    };
    const entry = this.peers.get(peerId) || {};
    entry.dc = dc;
    this.peers.set(peerId, entry);
  }

  async hostAcceptOffer(peerId, code) {
    const sdp = await unpackCode(code);
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const entry = { pc };
    this.peers.set(peerId, entry);
    pc.ondatachannel = (e) => this.wire(e.channel, peerId);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        this.hooks.onPeerClose(peerId);
      }
    };
    await pc.setRemoteDescription({ type: "offer", sdp: scrubSdp(sdp) });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitIceComplete(pc);
    return await packCode(pc.localDescription.sdp);
  }

  async guestMakeOffer() {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.guestPc = pc;
    this.wire(pc.createDataChannel("game"), "host");
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceComplete(pc);
    return await packCode(pc.localDescription.sdp);
  }

  async guestAcceptAnswer(code) {
    if (!this.guestPc) throw new Error("no offer made yet");
    await this.guestPc.setRemoteDescription({ type: "answer", sdp: scrubSdp(await unpackCode(code)) });
  }

  sendToPeer(peerId, obj) {
    const entry = this.peers.get(peerId);
    if (entry && entry.dc && entry.dc.readyState === "open") {
      entry.dc.send(JSON.stringify(obj));
      return true;
    }
    if (entry && entry.conn && entry.open) {
      entry.conn.send(JSON.stringify(obj));
      return true;
    }
    if (this.fallback) {
      this.relaySend({ _to: peerId, ...obj });
      return true;
    }
    return false;
  }

  sendToHome(obj) {
    if (this.role !== "guest") return false;
    return this.sendToPeer(this.homeId || "room", obj);
  }

  broadcastGame(obj) {
    const data = JSON.stringify(obj);
    let usedRelay = false;
    for (const [id, entry] of this.peers) {
      if (entry.dc && entry.dc.readyState === "open") entry.dc.send(data);
      else if (entry.conn && entry.open) entry.conn.send(data);
      else if (this.fallback) {
        this.relaySend({ _to: id, ...obj });
        usedRelay = true;
      }
    }
    return usedRelay;
  }

  peerIdsWithOpenChannel() {
    const out = [];
    for (const [id, entry] of this.peers) {
      if (entry.dc && entry.dc.readyState === "open") out.push(id);
    }
    return out;
  }

  wireConn(conn, peerId) {
    const entry = this.peers.get(peerId) || {};
    entry.conn = conn;
    entry.open = false;
    this.peers.set(peerId, entry);
    if (this.role === "guest") this.homeId = peerId;
    conn.on("open", () => {
      entry.open = true;
      this.hooks.onPeerOpen(peerId);
    });
    conn.on("close", () => {
      entry.open = false;
      this.hooks.onPeerClose(peerId);
    });
    conn.on("data", (data) => {
      try {
        this.hooks.onGame(peerId, JSON.parse(data));
      } catch {
        /* ignore malformed */
      }
    });
  }

  async cloudHost(code) {
    const Peer = await loadPeerJs();
    const peer = new Peer("mf-" + code);
    this.peer = peer;
    peer.on("error", (err) => {
      if (err && err.type === "unavailable-id") this.hooks.onRoomTaken && this.hooks.onRoomTaken();
    });
    await new Promise((resolve, reject) => {
      peer.on("open", resolve);
      peer.on("error", reject);
    });
    peer.on("connection", (conn) => {
      this.wireConn(conn, conn.peer);
    });
  }

  async cloudJoin(code) {
    const Peer = await loadPeerJs();
    await new Promise((resolve, reject) => {
      const peer = new Peer();
      this.peer = peer;
      peer.on("open", resolve);
      peer.on("error", reject);
    });
    const conn = this.peer.connect("mf-" + code, { reliable: true });
    this.wireConn(conn, "room");
  }
}