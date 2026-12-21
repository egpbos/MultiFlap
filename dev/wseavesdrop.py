import base64, os, socket, struct, sys, time

HOST, PORT = "127.0.0.1", 8891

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
s.settimeout(1.0)
buf = b""
end = time.time() + (float(sys.argv[1]) if len(sys.argv) > 1 else 30)

while time.time() < end:
    try:
        chunk = s.recv(65536)
    except socket.timeout:
        continue
    except OSError:
        print("recv error", flush=True)
        break
    if not chunk:
        print("eof", flush=True)
        break
    buf += chunk
    while len(buf) >= 2:
        b1, b2 = buf[0], buf[1]
        op = b1 & 0x0F
        n = b2 & 0x7F
        off = 2
        if n == 126:
            if len(buf) < off + 2:
                break
            n = struct.unpack(">H", buf[off : off + 2])[0]
            off += 2
        elif n == 127:
            if len(buf) < off + 8:
                break
            n = struct.unpack(">Q", buf[off : off + 8])[0]
            off += 8
        if len(buf) < off + n:
            break
        payload = buf[off : off + n]
        buf = buf[off + n :]
        valid = True
        try:
            payload.decode("utf-8")
        except UnicodeDecodeError:
            valid = False
        print(f"op={op} len={n} utf8={valid} head={payload[:70]!r}", flush=True)
        if not valid:
            print("  raw head:", payload[:70], flush=True)
s.close()