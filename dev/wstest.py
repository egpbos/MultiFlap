import base64, hashlib, json, os, socket, struct, sys, threading, time

HOST, PORT = "127.0.0.1", 8891

def connect():
    s = socket.create_connection((HOST, PORT))
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall((
        "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    ).encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += s.recv(4096)
    assert b"101" in buf.split(b"\r\n")[0], buf[:200]
    return s

def read_exact(s, n):
    out = b""
    while len(out) < n:
        c = s.recv(n - len(out))
        if not c:
            raise EOFError
        out += c
    return out

def read_frame(s):
    b1, b2 = read_exact(s, 2)
    op = b1 & 0x0F
    n = b2 & 0x7F
    if n == 126:
        n = struct.unpack(">H", read_exact(s, 2))[0]
    elif n == 127:
        n = struct.unpack(">Q", read_exact(s, 8))[0]
    return op, read_exact(s, n)

def send_text(s, payload):
    data = payload.encode()
    n = len(data)
    head = bytearray([0x81])
    if n < 126:
        head.append(0x80 | n)
    elif n < 65536:
        head.append(0x80 | 126); head += struct.pack(">H", n)
    else:
        head.append(0x80 | 127); head += struct.pack(">Q", n)
    mask = os.urandom(4)
    head += mask
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
    s.sendall(bytes(head) + masked)

s = connect()
big = json.dumps({"t": "probe", "pad": "x" * 200000})
send_text(s, big)
for k in range(4):
    op, payload = read_frame(s)
    head = payload[:40]
    print(f"frame {k}: op={op} len={len(payload)} head={head!r}")
    if b'"probe"' in payload[:80]:
        got = payload.decode()
        print("probe equal:", got == big)
        break
s.close()