#!/usr/bin/env python3
"""Serve headflap2 and relay WebSocket messages on the LAN.

Usage: python3 server.py [http_port]   (default 8890, websocket on +1)
No dependencies outside the Python standard library.
"""
import base64
import hashlib
import http.server
import os
import socket
import struct
import subprocess
import sys
import threading
from functools import partial

ROOT = os.path.dirname(os.path.abspath(__file__))
HTTP_PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8890
WS_PORT = HTTP_PORT + 1
GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

MAX_FRAME = 4 * 1024 * 1024

lock = threading.Lock()
clients = set()


def read_exact(conn, n):
    buf = b""
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return buf


def frame(payload, opcode=0x1):
    n = len(payload)
    if n < 126:
        head = bytes([0x80 | opcode, n])
    elif n < 65536:
        head = bytes([0x80 | opcode, 126]) + struct.pack(">H", n)
    else:
        head = bytes([0x80 | opcode, 127]) + struct.pack(">Q", n)
    return head + payload


def attach_addr(payload, addr):
    """Stamp hello messages with the sender address so the host can judge who joins."""
    try:
        if b'"hello"' in payload[:64]:
            import json

            obj = json.loads(payload)
            obj["_addr"] = f"{addr[0]}:{addr[1]}"
            return json.dumps(obj).encode()
    except Exception:
        pass
    return payload


def broadcast(data):
    msg = frame(data)
    with lock:
        for c in list(clients):
            try:
                c.sendall(msg)
            except OSError:
                clients.discard(c)


def handle_ws(conn, addr):
    with lock:
        clients.add(conn)
    print(f"[ws] connected: {addr}", flush=True)
    try:
        while True:
            head = read_exact(conn, 2)
            if head is None:
                break
            b1, b2 = head
            opcode = b1 & 0x0F
            masked = b2 & 0x80
            length = b2 & 0x7F
            if length == 126:
                ext = read_exact(conn, 2)
                if ext is None:
                    break
                length = struct.unpack(">H", ext)[0]
            elif length == 127:
                ext = read_exact(conn, 8)
                if ext is None:
                    break
                length = struct.unpack(">Q", ext)[0]
            mask = read_exact(conn, 4) if masked else None
            payload = read_exact(conn, length) if length else b""
            if payload is None:
                break
            if mask:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            if opcode == 0x8:
                break
            if opcode == 0x9:
                with lock:
                    conn.sendall(frame(payload, 0xA))
            elif opcode == 0x1:
                if length > MAX_FRAME:
                    print(f"[ws] too large from {addr}: {length}, dropped", flush=True)
                    continue
                try:
                    payload.decode("utf-8")
                except UnicodeDecodeError:
                    print(f"[ws] invalid utf-8 from {addr}, dropped", flush=True)
                    continue
                broadcast(attach_addr(payload, addr))
    finally:
        with lock:
            clients.discard(conn)
        print(f"[ws] disconnected: {addr}", flush=True)


def ws_server():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("", WS_PORT))
    srv.listen(8)
    while True:
        conn, addr = srv.accept()
        threading.Thread(target=ws_handshake, args=(conn, addr), daemon=True).start()


def ws_handshake(conn, addr):
    try:
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = conn.recv(4096)
            if not chunk:
                conn.close()
                return
            data += chunk
        headers = {}
        for line in data.split(b"\r\n")[1:]:
            if b":" in line:
                k, v = line.split(b":", 1)
                headers[k.strip().lower()] = v.strip()
        if headers.get(b"upgrade", b"").lower() != b"websocket" or b"sec-websocket-key" not in headers:
            body = b"Head Flap co-op websocket port. Open the game page to play.\n"
            conn.sendall(
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Type: text/plain\r\n"
                b"Content-Length: " + str(len(body)).encode() + b"\r\n"
                b"Connection: close\r\n\r\n" + body
            )
            conn.close()
            return
        key = headers[b"sec-websocket-key"]
        accept = base64.b64encode(hashlib.sha1(key + GUID).digest()).decode()
        conn.sendall(
            (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode()
        )
        handle_ws(conn, addr)
    except OSError:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def local_hostname():
    host = socket.gethostname()
    return host if host.endswith(".local") else host + ".local"


def git_version():
    try:
        h = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=ROOT, capture_output=True, text=True,
        ).stdout.strip()
        if not h:
            return "dev"
        dirty = subprocess.run(
            ["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True,
        ).stdout.strip()
        return h + "-dirty" if dirty else h
    except OSError:
        return "dev"


if __name__ == "__main__":
    ip = lan_ip()
    print(f"Head Flap co-op server")
    print(f"  page:    http://{ip}:{HTTP_PORT}  (also http://127.0.0.1:{HTTP_PORT})")
    print(f"  websocket: port {WS_PORT}")
    print(f"  Let others on your LAN open the page and press Join.")
    threading.Thread(target=ws_server, daemon=True).start()

    class Handler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def do_GET(self):
            if self.path.split("?")[0] in ("/", "/index.html"):
                import json

                lan = {"ip": lan_ip(), "local": local_hostname(), "port": HTTP_PORT}
                inject = (
                    "<script>window.__HF_LAN__="
                    + json.dumps(lan)
                    + ";window.__HF_VERSION__="
                    + json.dumps(git_version())
                    + ";</script>"
                ).encode()
                with open(os.path.join(ROOT, "index.html"), "rb") as f:
                    body = f.read()
                body = body.replace(b"<!--HF_LAN-->", inject)
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

    handler = partial(Handler, directory=ROOT)
    http.server.ThreadingHTTPServer(("", HTTP_PORT), handler).serve_forever()