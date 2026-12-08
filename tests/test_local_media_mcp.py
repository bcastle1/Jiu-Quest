"""The stdio boundary must stay private and preserve asynchronous outcomes."""

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import tempfile
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from tools.local_media.mcp import MediaAPIError, MediaClient, Server, call_tool, serve


TOKEN = "test-private-token-" + "x" * 32
JOB_ID = "92b1c274-759b-4df0-987a-16d5c9409eb8"
ROOT = Path(__file__).resolve().parents[1]


@contextlib.contextmanager
def api_server(responder=None):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            self.handle_call()

        def do_POST(self):
            self.handle_call()

        def handle_call(self):
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            calls.append({"method": self.command, "path": self.path,
                          "auth": self.headers.get("Authorization"),
                          "body": json.loads(raw) if raw else None})
            if responder:
                responder(self)
                return
            result = {"id": JOB_ID, "state": "queued"}
            data = json.dumps(result).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", calls
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def initialize(server):
    result = server.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                            "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                                       "clientInfo": {"name": "test", "version": "1"}}})
    server.handle({"jsonrpc": "2.0", "method": "notifications/initialized"})
    return result


class MCPTests(unittest.TestCase):
    def test_subprocess_handshake_and_queue_acceptance_are_not_render_success(self):
        with api_server() as (url, calls):
            messages = [
                {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                    "protocolVersion": "2025-06-18", "capabilities": {},
                    "clientInfo": {"name": "test", "version": "1"}}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
                    "name": "jiuquest_media_start", "arguments": {
                        "kind": "coach_lesson", "idempotency_key": "clip-001",
                        "source": "coach/pass.mp4", "options": {"captions": [
                            {"start": 0, "end": 1.5, "text": "Preserve this recorded grip"}]}}}},
                {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {
                    "name": "jiuquest_media_status", "arguments": {"job_id": JOB_ID}}},
            ]
            env = {**os.environ, "JIUQUEST_MEDIA_URL": url, "JIUQUEST_MEDIA_TOKEN": TOKEN,
                   "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1"}
            result = subprocess.run([sys.executable, "-m", "tools.local_media.mcp"], cwd=ROOT,
                                    env=env, input="".join(json.dumps(m) + "\n" for m in messages),
                                    capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stderr, "")
            replies = [json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual([r["id"] for r in replies], [1, 2, 3, 4])
            self.assertEqual(replies[0]["result"]["protocolVersion"], "2025-06-18")
            tools = replies[1]["result"]["tools"]
            self.assertEqual(len(tools), 7)
            for tool in tools:
                self.assertEqual(tool["inputSchema"]["type"], "object")
            start = json.loads(replies[2]["result"]["content"][0]["text"])
            self.assertEqual(start["state"], "queued")
            self.assertNotIn("published", start)
            self.assertEqual([c["method"] for c in calls], ["POST", "GET"])
            self.assertTrue(all(c["auth"] == "Bearer " + TOKEN for c in calls))
            self.assertNotIn(TOKEN, result.stdout)

    def test_unconfigured_or_nonlocal_endpoint_is_rejected_without_http(self):
        bad_urls = ["https://moonshot.ai:443", "http://localhost:8190", "http://192.168.1.5:8190",
                    "http://127.0.0.1:8190/secret", "http://user:pass@127.0.0.1:8190",
                    "http://127.0.0.1:8190?url=https://example.com", "http://127.0.0.1"]
        for url in bad_urls:
            with self.subTest(url=url), self.assertRaises(ValueError):
                MediaClient(url, TOKEN)
        for token in ("", "short", "x" * 40 + "\n"):
            with self.assertRaises(ValueError):
                MediaClient("http://127.0.0.1:8190", token)

    def test_redirect_does_not_send_token_to_second_endpoint(self):
        with api_server() as (destination, received):
            def redirect(handler):
                handler.send_response(302)
                handler.send_header("Location", destination + "/token-leak")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
            with api_server(redirect) as (url, calls):
                with self.assertRaisesRegex(MediaAPIError, "HTTP 302"):
                    call_tool(MediaClient(url, TOKEN), "jiuquest_media_status", {"job_id": JOB_ID})
                self.assertEqual(len(calls), 1)
                self.assertEqual(received, [])

    def test_post_timeout_is_unknown_and_is_never_automatically_replayed(self):
        def stalled(handler):
            time.sleep(0.15)
        with api_server(stalled) as (url, calls):
            client = MediaClient(url, TOKEN, timeout=0.03)
            with self.assertRaisesRegex(MediaAPIError, "Submission outcome unknown"):
                call_tool(client, "jiuquest_media_start", {"kind": "quest_intro",
                          "idempotency_key": "intro-001", "options": {"prompt": "A mountain dojo"}})
            self.assertEqual(len(calls), 1)

    def test_server_retains_real_http_error_in_tool_result(self):
        def failed(handler):
            data = b'{"error":"missing_local_model","message":"No local Kimi endpoint configured"}'
            handler.send_response(503)
            handler.send_header("Content-Length", str(len(data)))
            handler.end_headers()
            handler.wfile.write(data)
        with api_server(failed) as (url, calls):
            server = Server(MediaClient(url, TOKEN))
            initialize(server)
            reply = server.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
                "name": "jiuquest_media_brief", "arguments": {"topic": "Quest entrance"}}})
            self.assertTrue(reply["result"]["isError"])
            self.assertIn("missing_local_model", reply["result"]["content"][0]["text"])
            self.assertEqual(calls[0]["path"], "/v1/brief")

    def test_invalid_arguments_never_reach_service(self):
        with api_server() as (url, calls):
            client = MediaClient(url, TOKEN)
            invalid = [
                ("jiuquest_media_status", {"job_id": JOB_ID + "/artifact"}),
                ("jiuquest_media_status", {"job_id": JOB_ID.upper()}),
                ("jiuquest_media_result", {"job_id": JOB_ID, "url": "https://example.com"}),
                ("jiuquest_media_start", {"kind": "coach_lesson", "idempotency_key": "1", "source": "../outside.mp4"}),
                ("jiuquest_media_start", {"kind": "quest_intro", "idempotency_key": "1", "options": {"prompt": "x", "workflow": "arbitrary.json"}}),
                ("jiuquest_media_start", {"kind": "quest_intro", "idempotency_key": "1", "options": {"prompt": "x", "frames": 10000}}),
                ("jiuquest_media_start", {"kind": "coach_lesson", "idempotency_key": "1", "source": "clip.mp4", "options": {"captions": [{"start": 2, "end": 1, "text": "x"}]}}),
                ("jiuquest_media_start", {"kind": "coach_lesson", "idempotency_key": "1", "source": "clip.mp4", "options": {"music_path": "/etc/passwd"}}),
                ("jiuquest_media_start", {"kind": "media_edit", "idempotency_key": "1", "source": "caller.mp4", "options": {"clips": []}}),
                ("jiuquest_media_start", {"kind": "media_edit", "idempotency_key": "1", "options": {"clips": [{"source_id": "clip", "sha256": "a" * 64, "start_seconds": 0, "end_seconds": float("nan")}]} }),
                ("jiuquest_media_asset_stage", {"operation": "chunk", "asset_id": "clip", "sha256": "a" * 64, "offset": 1, "content_base64": "eA==", "chunk_sha256": hashlib.sha256(b"x").hexdigest()}),
                ("jiuquest_media_brief", {"topic": "x", "provider": "cloud"}),
                ([], {}),
            ]
            for name, args in invalid:
                with self.subTest(name=name, args=args), self.assertRaises(ValueError):
                    call_tool(client, name, args)
            self.assertEqual(calls, [])

    def test_real_service_job_status_cancel_and_unavailable_result(self):
        from tools.local_media.server import create_server
        from tools.local_media.store import Store
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            inputs = root / "inputs"
            inputs.mkdir()
            (inputs / "coach.mp4").write_bytes(b"placeholder: queue validation does not decode footage")
            cfg = {"local_only": True, "input_root": str(inputs),
                   "data_root": str(root / "data"), "admission_file": str(root / "capacity.json")}
            store = Store(cfg["data_root"])
            service = create_server(store, cfg, port=0, token=TOKEN)
            thread = threading.Thread(target=service.serve_forever, daemon=True)
            thread.start()
            try:
                client = MediaClient(f"http://127.0.0.1:{service.server_port}", TOKEN)
                arguments = {"kind": "coach_lesson", "idempotency_key": "real-bridge-001",
                             "source": "coach.mp4", "options": {"captions": [
                                 {"start": 0, "end": 1, "text": "Coach-approved wording"}]}}
                job = call_tool(client, "jiuquest_media_start", arguments)
                self.assertEqual(job["state"], "queued")
                duplicate = call_tool(client, "jiuquest_media_start", arguments)
                self.assertEqual(duplicate["id"], job["id"])
                status = call_tool(client, "jiuquest_media_status", {"job_id": job["id"]})
                self.assertEqual(status["state"], "queued")
                with self.assertRaisesRegex(MediaAPIError, "result_not_available"):
                    call_tool(client, "jiuquest_media_result", {"job_id": job["id"]})
                canceled = call_tool(client, "jiuquest_media_cancel", {"job_id": job["id"]})
                self.assertEqual(canceled["state"], "canceled")
                with self.assertRaisesRegex(MediaAPIError, "missing_local_model"):
                    call_tool(client, "jiuquest_media_brief", {"topic": "Entry scene"})
            finally:
                service.shutdown()
                service.server_close()
                thread.join(timeout=2)

    def test_deep_json_is_rejected_and_stdio_remains_usable(self):
        output = io.StringIO()
        nested = '{"jsonrpc":"2.0","id":1,"method":"ping","params":' + '[' * 10000 + '0' + ']' * 10000 + '}\n'
        incoming = io.StringIO(nested + '{"jsonrpc":"2.0","id":2,"method":"ping"}\n')
        serve(object(), incoming, output)
        replies = [json.loads(line) for line in output.getvalue().splitlines()]
        # Decoder depth limits vary across Python builds/import contexts. Either
        # rejecting the JSON depth or its invalid params shape is correct; the
        # regression is that the next request must still receive a response.
        self.assertIn(replies[0]["error"]["code"], {-32700, -32602})
        self.assertEqual(replies[1], {"jsonrpc": "2.0", "id": 2, "result": {}})

    def test_lifecycle_parse_errors_and_notifications_do_not_emit_noise(self):
        client = object()
        server = Server(client)
        early = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(early["error"]["code"], -32002)
        initialized = initialize(server)
        self.assertIn("local", initialized["result"]["instructions"])
        self.assertIsNone(server.handle({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 1}}))
        output = io.StringIO()
        serve(client, io.StringIO('not json\n{"jsonrpc":"2.0","id":9,"method":"ping"}\n'), output)
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertEqual(json.loads(lines[0])["error"]["code"], -32700)
        self.assertEqual(json.loads(lines[1]), {"jsonrpc": "2.0", "id": 9, "result": {}})


if __name__ == "__main__":
    unittest.main()
