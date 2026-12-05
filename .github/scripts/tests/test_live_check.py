"""Candidate and post-switch checks against a local fake FinSim."""
import importlib.util
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import threading
import unittest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('live_check', ROOT / 'scripts/ops/live-check.py')
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)

STATE = {'sha': 'a' * 40, 'ready': True, 'asset': 200, 'script': []}


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def send(self, status, body, kind='text/html'):
        self.send_response(status); self.send_header('Content-Type', kind); self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        if STATE['script']:
            STATE['ready'] = STATE['script'].pop(0)
        if self.path == '/api/health/ready':
            data = {'ready': STATE['ready'], 'app': 'finsim', 'gitSha': STATE['sha']}
            self.send(200 if STATE['ready'] else 503, json.dumps({'success': True, 'data': data}).encode(), 'application/json')
        elif self.path == '/login':
            self.send(200, b'<script src="/_next/static/chunks/main-abc.js"></script>')
        elif self.path.startswith('/_next/static/'):
            self.send(STATE['asset'], b'js')
        else:
            self.send(404, b'')


class LiveCheckTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(('127.0.0.1', 0), Fake)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = 'http://127.0.0.1:%d' % cls.server.server_port

    @classmethod
    def tearDownClass(cls): cls.server.shutdown()

    def setUp(self): STATE.update(sha='a' * 40, ready=True, asset=200, script=[])
    def nosleep(self, _): pass

    def test_candidate_ready_and_rendering_passes(self):
        self.assertIn('ready', live.candidate(self.base, 'a' * 40, sleep=self.nosleep))

    def test_candidate_wrong_revision_or_not_ready_never_switches(self):
        with self.assertRaises(SystemExit): live.candidate(self.base, 'b' * 40, attempts=3, sleep=self.nosleep)
        STATE['ready'] = False
        with self.assertRaises(SystemExit): live.candidate(self.base, 'a' * 40, attempts=3, sleep=self.nosleep)

    def test_candidate_missing_static_assets_fails(self):
        STATE['asset'] = 404
        with self.assertRaises(SystemExit): live.candidate(self.base, 'a' * 40, sleep=self.nosleep)

    def test_watch_rolls_back_only_on_consecutive_failures(self):
        # Two misses then recovery: a blip, not a rollback.
        STATE['script'] = [False, False, True]
        self.assertIn('healthy', live.watch(self.base, 'a' * 40, 60, interval=10, sleep=self.nosleep))
        STATE['ready'] = False
        with self.assertRaises(SystemExit): live.watch(self.base, 'a' * 40, 60, interval=10, sleep=self.nosleep)


if __name__ == '__main__': unittest.main()
