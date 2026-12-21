const RTC_CONFIG = { iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }] };

function scrubSdp(sdp) {
  const lines = sdp
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith("a=max-message-size"));
  return lines.join("\r\n") + "\r\n";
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

  async hostAcceptOffer(peerId, sdp) {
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
    return scrubSdp(pc.localDescription.sdp);
  }

  async guestMakeOffer() {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.guestPc = pc;
    this.wire(pc.createDataChannel("game"), "host");
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceComplete(pc);
    return scrubSdp(pc.localDescription.sdp);
  }

  async guestAcceptAnswer(sdp) {
    if (!this.guestPc) throw new Error("no offer made yet");
    await this.guestPc.setRemoteDescription({ type: "answer", sdp: scrubSdp(sdp) });
  }

  sendToPeer(peerId, obj) {
    const entry = this.peers.get(peerId);
    if (entry && entry.dc && entry.dc.readyState === "open") {
      entry.dc.send(JSON.stringify(obj));
      return true;
    }
    if (this.fallback) {
      this.relaySend({ _to: peerId, ...obj });
      return true;
    }
    return false;
  }

  broadcastGame(obj) {
    const data = JSON.stringify(obj);
    let usedRelay = false;
    for (const [id, entry] of this.peers) {
      if (entry.dc && entry.dc.readyState === "open") entry.dc.send(data);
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
}