import hashlib
import os
import socket
import tempfile
import unittest
from io import BytesIO
from unittest.mock import patch

import feed

class VerdictTests(unittest.TestCase):
    def test_handler_setup_uses_socketpair_without_listener(self):
        server_sock, peer_sock = socket.socketpair()
        self.addCleanup(server_sock.close); self.addCleanup(peer_sock.close)
        handler = feed.Handler.__new__(feed.Handler)
        handler.request = server_sock
        handler.setup()
        self.assertEqual(handler.connection.gettimeout(), feed.TIMEOUT)
        handler.rfile.close(); handler.wfile.close()

    def test_local_reader_protocol_validates_complete_exact_reply(self):
        digest = 'a' * 64
        row = {'class':'broken','fingerprint':'b'*64}
        with patch.object(feed, '_ready', return_value=True), patch.object(feed, '_reader_verdicts', return_value={'manifest_count':19000,'rows':{digest:row}}):
            self.assertEqual(feed.verdicts('c'*32, [digest])['rows'], {digest:row})
    def test_reader_socket_refusal_partial_and_extra_line_fail_closed(self):
        class Client:
            def __init__(self, payload): self.payload = payload
            def settimeout(self, _): pass
            def connect(self, _):
                if self.payload is None: raise OSError()
            def sendall(self, _): pass
            def recv(self, _):
                value, self.payload = self.payload, b''
                return value
            def __enter__(self): return self
            def __exit__(self, *_): pass
        digest='a'*64; valid=(('{"manifest_count":19000,"rows":{"'+digest+'":{"class":"ok","fingerprint":"'+'b'*64+'"}}}\n').encode())
        for payload in (None, valid[:-1], valid+b'{}\n'):
            with patch.object(feed.socket, 'socket', return_value=Client(payload)):
                with self.assertRaises(feed.FeedError): feed._reader_verdicts([digest])
        for payload in (valid.replace(b'19000', b'18999'), valid.replace(b'"class":"ok"', b'"class":"ok","extra":1')):
            with patch.object(feed.socket, 'socket', return_value=Client(payload)):
                with self.assertRaises(feed.FeedError): feed._reader_verdicts([digest])

    def test_reader_accepts_reply_over_110kib(self):
        digests = [f'{i:064x}' for i in range(1062)]
        rows = {d: {'class':'unknown','fingerprint':'b'*64} for d in digests}
        payload = __import__('json').dumps({'manifest_count':19000,'rows':rows}, separators=(',', ':')).encode() + b'\n'
        self.assertGreater(len(payload), 110 * 1024)
        class Client:
            def __init__(self): self.payload = payload
            def settimeout(self, _): pass
            def connect(self, _): pass
            def sendall(self, _): pass
            def recv(self, size):
                value, self.payload = self.payload[:size], self.payload[size:]
                return value
            def __enter__(self): return self
            def __exit__(self, *_): pass
        with patch.object(feed.socket, 'socket', return_value=Client()):
            self.assertEqual(len(feed._reader_verdicts(digests)['rows']), 1062)

    def test_path_scope_and_metadata(self):
        self.assertEqual(feed._path_parts('/mnt/zurg/special/Film/a.mkv'), ['Film', 'a.mkv'])
        for path in ('/mnt/zurg/special/Film/sub/a.mkv', '/mnt/zurg/special/../a', '/mnt/zurg/special/Film/a\\b'):
            self.assertIsNone(feed._path_parts(path))

    def test_terminal_healthy_pending_and_stale(self):
        now = 2_000_000_000
        broken = {'State':'broken_torrent','Unfixable':'provider cannot re-add torrents','UnfixableSince':now-1000}
        file = {'State':'broken_file','BrokenSince':'2033-05-18T02:00:00Z'}
        self.assertEqual(feed.classify(broken, file, now), 'broken')
        healthy = {'State':'ok_torrent'}
        self.assertEqual(feed.classify(healthy, {'State':'ok_file'}, now), 'ok')
        self.assertNotEqual(feed.classify({**broken, 'VerifyPendingAt':1}, file, now), 'broken')
        self.assertNotEqual(feed.classify({**broken, 'Unfixable':'   '}, file, now), 'broken')
        self.assertNotEqual(feed.classify(broken, {'State':'broken_file','BrokenSince':'2033-05-18T04:00:00Z'}, now), 'broken')

    def test_exact_file_nested_metadata_collision_and_no_raw_data(self):
        path = '/mnt/zurg/special/Film/movie.mkv'
        digest = hashlib.sha256(path.encode()).hexdigest()
        m = {'OriginalName':'Film','State':'ok_torrent','SelectedFiles':{'movie.mkv':{'path':'folder/movie.mkv','State':'ok_file'}}}
        with patch.object(feed, '_inventory', return_value=(['x.zurgtorrent'], iter([('x.zurgtorrent',m)]))), patch.object(feed.os, 'listdir', return_value=['x.zurgtorrent']):
            result = feed._compute_verdicts([digest], now=2_000_000_000)
        self.assertEqual(result['rows'][digest]['class'], 'ok')
        self.assertNotIn('Film', str(result))
        collision = {'OriginalName':'Film','State':'ok_torrent','SelectedFiles':{'movie.mkv':{'path':'movie.mkv','State':'ok_file'}}}
        with patch.object(feed, '_inventory', return_value=(['a.zurgtorrent','b.zurgtorrent'], iter([('a.zurgtorrent',collision),('b.zurgtorrent',collision)]))), patch.object(feed.os, 'listdir', return_value=['a.zurgtorrent','b.zurgtorrent']):
            result = feed._compute_verdicts([digest], now=2_000_000_000)
        self.assertEqual(result['rows'][digest]['class'], 'unknown')


    def test_ready_requires_bounded_multistatus_webdav_xml(self):
        class Response(BytesIO):
            status = 207
            def __enter__(self): return self
            def __exit__(self, *args): self.close()
        class Opener:
            def __init__(self, body): self.body = body; self.calls = 0
            def open(self, request, timeout):
                self.calls += 1
                if self.calls == 1:
                    return type("Ready", (), {"status": 200, "__enter__": lambda self: self, "__exit__": lambda self, *args: None})()
                return Response(self.body)
        for body, expected in ((b'<d:multistatus xmlns:d="DAV:"/>', True),
                               (b'<html>still 207</html>', False),
                               (b'<multistatus' + b' ' * feed.MAX_DAV_BODY, False)):
            with patch.object(feed.urllib.request, 'build_opener', return_value=Opener(body)):
                self.assertEqual(feed._ready(), expected)

    def test_count_and_stale_gates(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(feed, 'ROOT', root):
                with self.assertRaises(feed.FeedError): feed._inventory()
        with patch.object(feed, '_ready', return_value=False):
            with self.assertRaises(feed.FeedError): feed.verdicts('a'*32, [])

    def test_manifest_name_predicate_accepts_safe_non_ascii_on_both_snapshots(self):
        name = 'film-ñ.zurgtorrent'
        self.assertTrue(feed._manifest_name(name))
        self.assertFalse(feed._manifest_name('../film.zurgtorrent'))
        self.assertTrue(feed._manifest_name('.hidden.zurgtorrent'))
        self.assertFalse(feed._manifest_name('film.zurgtorrent.tmp'))

if __name__ == '__main__': unittest.main()
