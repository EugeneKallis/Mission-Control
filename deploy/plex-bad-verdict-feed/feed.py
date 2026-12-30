#!/usr/bin/env python3
"""On-demand, read-only Zurg verdict feed."""
import datetime as dt
import hashlib
import http.server
import json
import os
import re
import socket
import ssl
import sys
import xml.etree.ElementTree as ET
import stat
import time
import urllib.error
import urllib.request

ROOT = "/docker/zurg/data"
MOUNT = "/mnt/zurg/special/"
HOST = "192.168.1.199"
PORT = 19443
SOURCE = "192.168.1.110"
MAX_BODY = 110 * 1024
MAX_LOCAL_REPLY = 384 * 1024
MAX_FILE = 32 * 1024 * 1024
MIN_COUNT = 19000
MAX_DIGESTS = 1500
READER_SOCKET = "/run/mission-control-verdict/reader.sock"
MAX_HEADER = 8192
MAX_DAV_BODY = 256 * 1024
TIMEOUT = 8
READER_TIMEOUT = 14
CERT = "/etc/mission-control/plex-bad-verdict-feed/server.crt"
KEY = "/etc/mission-control/plex-bad-verdict-feed/server.key"
CA = "/etc/mission-control/plex-bad-verdict-feed/client-ca.crt"
MAGIC_URL = "http://127.0.0.1:9999/dav/__magic__/"

class FeedError(Exception):
    pass

def _diagnostic(stage):
    try: sys.stderr.write("verdict-reader: " + stage + "\n")
    except Exception: pass

def _component(s):
    return isinstance(s, str) and s not in ("", ".", "..") and "/" not in s and "\\" not in s and "\x00" not in s

def _path_parts(path):
    if not isinstance(path, str) or not path.startswith(MOUNT):
        return None
    parts = path[len(MOUNT):].split("/")
    return parts if len(parts) == 2 and all(_component(x) for x in parts) else None

def _rfc3339_old(value, now):
    if not isinstance(value, str): return False
    try:
        stamp = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        return stamp.tzinfo is not None and stamp.timestamp() <= now - 900
    except (ValueError, OverflowError): return False

def _epoch_old(value, now):
    try: return float(value) > 0 and float(value) <= now - 900
    except (TypeError, ValueError, OverflowError): return False

def classify(manifest, file_record, now=None):
    now = time.time() if now is None else now
    if not isinstance(manifest, dict) or not isinstance(file_record, dict): return "unknown"
    pending = manifest.get("VerifyPendingAt") not in (None, "", 0, False)
    repair_markers = any(manifest.get(k) not in (None, "", 0, False) for k in ("VerifyPendingAt", "RepairPendingAt", "RepairStartedAt", "RepairingAt"))
    unfixable = manifest.get("Unfixable")
    if (manifest.get("State") == "broken_torrent" and (unfixable is True or isinstance(unfixable, str) and bool(unfixable.strip()))
        and not pending and _epoch_old(manifest.get("UnfixableSince"), now)
        and file_record.get("State") == "broken_file" and _rfc3339_old(file_record.get("BrokenSince"), now)
        and not any(manifest.get(k) not in (None, "", 0, False) for k in ("RepairPendingAt", "RepairStartedAt", "RepairingAt"))):
        return "broken"
    if manifest.get("State") == "ok_torrent" and file_record.get("State") == "ok_file" and not repair_markers and not manifest.get("Unfixable"):
        return "ok"
    if manifest.get("State") == "broken_torrent" or file_record.get("State") == "broken_file": return "recoverable"
    return "unknown"

def _fingerprint(filename, path, manifest, raw, record):
    evidence = [filename, path, manifest.get("State"), manifest.get("Unfixable"), manifest.get("UnfixableSince"),
                manifest.get("VerifyPendingAt"), raw, record.get("State"), record.get("BrokenSince"),
                manifest.get("RepairPendingAt"), manifest.get("RepairStartedAt"), manifest.get("RepairingAt")]
    data = json.dumps(evidence, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(data).hexdigest()

def _ready():
    try:
        opener = urllib.request.build_opener(_NoRedirect())
        with opener.open("http://127.0.0.1:9999/ready", timeout=TIMEOUT) as r:
            if r.status != 200: return False
        req = urllib.request.Request(MAGIC_URL, method="PROPFIND", headers={"Depth": "0", "Content-Length": "0"})
        with opener.open(req, timeout=TIMEOUT) as r:
            if r.status != 207:
                return False
            body = r.read(MAX_DAV_BODY + 1)
            if len(body) > MAX_DAV_BODY:
                return False
            try:
                root = ET.fromstring(body)
            except (ET.ParseError, ValueError):
                return False
            return root.tag.rsplit("}", 1)[-1] == "multistatus"
    except Exception: return False

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl): return None

def _inventory():
    try:
        names = sorted(n for n in os.listdir(ROOT) if _manifest_name(n))
        if len(names) < MIN_COUNT:
            _diagnostic("count")
            raise FeedError()
        def records():
            for name in names:
                path = os.path.join(ROOT, name)
                flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
                fd = os.open(path, flags)
                try:
                    before = os.fstat(fd)
                    if not stat.S_ISREG(before.st_mode) or before.st_size > MAX_FILE:
                        _diagnostic("bounds")
                        raise FeedError()
                    chunks, size = [], 0
                    while True:
                        chunk = os.read(fd, min(65536, MAX_FILE + 1 - size))
                        if not chunk: break
                        chunks.append(chunk); size += len(chunk)
                        if size > MAX_FILE:
                            _diagnostic("bounds")
                            raise FeedError()
                    after = os.fstat(fd)
                    ident = lambda x: (x.st_dev, x.st_ino, x.st_size, x.st_mtime_ns, x.st_ctime_ns)
                    if ident(before) != ident(after) or size != before.st_size:
                        _diagnostic("bounds")
                        raise FeedError()
                    obj = json.loads(b"".join(chunks).decode("utf-8"))
                    if not isinstance(obj, dict): raise FeedError()
                    yield name, obj
                finally: os.close(fd)
        return names, records()
    except FeedError: raise
    except Exception: raise FeedError() from None

def _manifest_name(name):
    # readdir names cannot contain slash or NUL; permit all other basename chars.
    return isinstance(name, str) and name not in ("", ".", "..") and "/" not in name and "\x00" not in name and name.endswith(".zurgtorrent")

def _reader_verdicts(digests):
    if not isinstance(digests, list) or len(digests) > MAX_DIGESTS or any(not isinstance(d, str) or not re.fullmatch(r"[0-9a-f]{64}", d) for d in digests) or len(set(digests)) != len(digests):
        raise FeedError()
    request = json.dumps({"digests": digests}, separators=(",", ":")).encode() + b"\n"
    if len(request) > 110 * 1024: raise FeedError()
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(READER_TIMEOUT)
            client.connect(READER_SOCKET)
            client.sendall(request)
            data = bytearray()
            while len(data) <= MAX_LOCAL_REPLY:
                chunk = client.recv(min(8192, MAX_LOCAL_REPLY + 1 - len(data)))
                if not chunk: break
                data.extend(chunk)
                if b"\n" in chunk: break
        if not data.endswith(b"\n") or data.count(b"\n") != 1: raise ValueError()
        result = json.loads(data[:-1].decode("utf-8"))
        if not isinstance(result, dict) or set(result) != {"manifest_count", "rows"} or type(result["manifest_count"]) is not int or result["manifest_count"] < MIN_COUNT or not isinstance(result["rows"], dict) or set(result["rows"]) != set(digests): raise ValueError()
        for digest, row in result["rows"].items():
            if not isinstance(row, dict) or set(row) != {"class", "fingerprint"} or row["class"] not in ("broken", "recoverable", "ok", "unknown") or not isinstance(row["fingerprint"], str) or not re.fullmatch(r"[0-9a-f]{64}", row["fingerprint"]): raise ValueError()
        return result
    except Exception: raise FeedError() from None

def verdicts(nonce, digests, now=None):
    if not _ready(): raise FeedError()
    result = _reader_verdicts(digests)
    if not _ready(): raise FeedError()
    return {"schema": 1, "nonce": nonce, "snapshot_at": dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z"),
            "manifest_count": result["manifest_count"], "complete": True, "rows": result["rows"]}

def _compute_verdicts(digests, now=None):
    if not isinstance(digests, list) or len(digests) > MAX_DIGESTS or any(not isinstance(d, str) or not re.fullmatch(r"[0-9a-f]{64}", d) for d in digests) or len(set(digests)) != len(digests):
        raise FeedError()
    wanted = set(digests)
    matches = {digest: [] for digest in digests}
    manifest_count = 0
    before, records = _inventory()
    for filename, manifest in records:
        manifest_count += 1
        original = manifest.get("OriginalName")
        if not _component(original): continue
        selected = manifest.get("SelectedFiles", {})
        if not isinstance(selected, dict): continue
        for raw, rec in selected.items():
            if not _component(raw): continue
            path = MOUNT + original + "/" + raw
            digest = hashlib.sha256(path.encode("utf-8")).hexdigest()
            if digest not in wanted: continue
            meta_path = rec.get("path") if isinstance(rec, dict) else None
            if not isinstance(meta_path, str) or "\\" in meta_path or meta_path.rsplit("/", 1)[-1] != raw:
                matches[digest].append(None)
            else:
                matches[digest].append((filename, path, manifest, raw, rec))
    try: after = sorted(n for n in os.listdir(ROOT) if _manifest_name(n))
    except Exception: raise FeedError() from None
    if before != after or manifest_count != len(before):
        _diagnostic("change")
        raise FeedError()
    now = time.time() if now is None else now
    rows = {}
    for digest in digests:
        found = matches[digest]
        if len(found) != 1 or found[0] is None:
            rows[digest] = {"class": "unknown", "fingerprint": hashlib.sha256(b"unknown").hexdigest()}
        else:
            filename, path, manifest, raw, rec = found[0]
            rows[digest] = {"class": classify(manifest, rec, now), "fingerprint": _fingerprint(filename, path, manifest, raw, rec)}
    return {"manifest_count": manifest_count, "rows": rows}

def reader_main():
    if True:
        raw = sys.stdin.buffer.readline(110 * 1024 + 1)
        try:
            if len(raw) > 110 * 1024 or not raw.endswith(b"\n") or raw.count(b"\n") != 1: raise ValueError()
            obj = json.loads(raw[:-1].decode("utf-8"))
            if not isinstance(obj, dict) or set(obj) != {"digests"}: raise ValueError()
            result = _compute_verdicts(obj["digests"])
            output = json.dumps(result, separators=(",", ":")).encode() + b"\n"
            if len(output) > MAX_LOCAL_REPLY: raise ValueError()
            sys.stdout.buffer.write(output); sys.stdout.buffer.flush()
        except BrokenPipeError:
            raise SystemExit(1)
        except Exception:
            try:
                sys.stderr.write("verdict-reader: unavailable\n")
                sys.stdout.buffer.write(b'{"error":"unavailable"}\n'); sys.stdout.buffer.flush()
            except BrokenPipeError:
                pass
            raise SystemExit(1)

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "VerdictFeed"
    sys_version = ""
    def setup(self):
        self.request.settimeout(TIMEOUT)
        super().setup()
    def parse_request(self):
        ok = super().parse_request()
        if ok and sum(len(k) + len(v) for k, v in self.headers.items()) > MAX_HEADER:
            self.reply(431, {"error": "headers"}); return False
        return ok
    def log_message(self, fmt, *args): pass
    def reply(self, status, obj):
        data = json.dumps(obj, separators=(",", ":")).encode()
        self.send_response(status); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data))); self.send_header("Connection", "close"); self.end_headers()
        self.wfile.write(data); self.close_connection = True
    def do_POST(self):
        if self.path != "/v1/verdicts" or "?" in self.path: return self.reply(404, {"error": "not_found"})
        if self.client_address[0] != SOURCE: return self.reply(403, {"error": "forbidden"})
        if not self.connection.getpeercert(): return self.reply(403, {"error": "forbidden"})
        if sum(len(k) + len(v) for k, v in self.headers.items()) > MAX_HEADER: return self.reply(431, {"error": "headers"})
        if self.headers.get("Transfer-Encoding") or not re.fullmatch(r"[0-9]{1,6}", self.headers.get("Content-Length", "")): return self.reply(400, {"error": "request"})
        length = int(self.headers["Content-Length"])
        if length > MAX_BODY: return self.reply(413, {"error": "too_large"})
        try:
            body = self.rfile.read(length)
            if len(body) != length: raise ValueError()
            obj = json.loads(body.decode("utf-8"))
            if not isinstance(obj, dict) or set(obj) != {"nonce", "digests"}: raise ValueError()
            nonce, digests = obj["nonce"], obj["digests"]
            if not isinstance(nonce, str) or not re.fullmatch(r"[0-9a-fA-F]{32}", nonce): raise ValueError()
            if not isinstance(digests, list) or len(digests) > MAX_DIGESTS or any(not isinstance(d, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", d) for d in digests) or len(set(digests)) != len(digests): raise ValueError()
            self.reply(200, verdicts(nonce, digests))
        except FeedError: self.reply(503, {"error": "snapshot_unavailable"})
        except Exception: self.reply(400, {"error": "request"})
    def do_GET(self):
        if self.path == "/ready" and self.client_address[0] in ("127.0.0.1", "::1"):
            self.reply(200, {"ready": True}); return
        self.reply(404, {"error": "not_found"})
    def do_HEAD(self): self.reply(405, {"error": "method"})
    def do_PUT(self): self.reply(405, {"error": "method"})
    def do_DELETE(self): self.reply(405, {"error": "method"})
    def do_OPTIONS(self): self.reply(405, {"error": "method"})

def main():
    if os.environ.get("MC_VERDICT_READER") == "1": return reader_main()
    httpd = http.server.HTTPServer((HOST, PORT), Handler)
    httpd.request_queue_size = 8
    httpd.timeout = TIMEOUT
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(CERT, KEY); ctx.load_verify_locations(CA); ctx.verify_mode = ssl.CERT_REQUIRED
    original_get_request = httpd.get_request
    def get_request():
        sock, addr = original_get_request()
        sock.settimeout(TIMEOUT)
        try:
            return ctx.wrap_socket(sock, server_side=True), addr
        except Exception:
            sock.close()
            raise
    httpd.get_request = get_request
    httpd.serve_forever(poll_interval=0.5)

if __name__ == "__main__": main()
