"""ComfyUI boundary tests use local HTTP fixtures, never a model provider."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.local_media.comfy import ComfyClient, ComfyError, SubmissionUnknown, load_workflow, validate_workflow


def fixture():
    graph = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "wan.safetensors"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "Quest opening", "clip": ["1", 0]}},
        "3": {"class_type": "EmptyHunyuanLatentVideo", "inputs": {"width": 832, "height": 480, "length": 81}},
        "4": {"class_type": "KSampler", "inputs": {"seed": 1}},
    }
    manifest = {
        "allowed_node_types": [n["class_type"] for n in graph.values()],
        "model_inputs": [{"node": "1", "input": "unet_name", "filename": "wan.safetensors"}],
        "bindings": {
            "prompt": {"node": "2", "input": "text", "type": "string", "max_length": 1000},
            "frames": {"node": "3", "input": "length", "type": "integer", "min": 1, "max": 121},
            "seed": {"node": "4", "input": "seed", "type": "integer", "min": 0, "max": 9999},
        },
    }
    return graph, manifest


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.server.requests.append((self.command, self.path, body))
        route = self.server.route(self.command, self.path, body)
        status, headers, payload, delay = route
        if delay:
            time.sleep(delay)
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass


class FixtureServer:
    def __init__(self, route):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.requests = []
        self.server.route = route
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_port}"


def response(value, status=200):
    return status, {"Content-Type": "application/json"}, json.dumps(value).encode(), 0


class WorkflowTests(unittest.TestCase):
    def test_file_hash_binding_and_original_graph_is_unchanged(self):
        graph, manifest = fixture()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            raw = json.dumps(graph).encode()
            (root / "workflow.json").write_bytes(raw)
            manifest["workflow_sha256"] = hashlib.sha256(raw).hexdigest()
            (root / "manifest.json").write_text(json.dumps(manifest))
            bound = load_workflow(root / "workflow.json", root / "manifest.json", {"prompt": "A five-second quest intro", "frames": 97, "seed": 42})
            self.assertEqual(bound["2"]["inputs"]["text"], "A five-second quest intro")
            self.assertEqual(bound["3"]["inputs"]["length"], 97)
            self.assertEqual(graph["3"]["inputs"]["length"], 81)
            (root / "workflow.json").write_bytes(raw + b" ")
            with self.assertRaisesRegex(ComfyError, "SHA256"):
                load_workflow(root / "workflow.json", root / "manifest.json")

    def test_unbound_parameters_and_oversized_workflow_are_rejected(self):
        graph, manifest = fixture()
        for parameters in ({"url": "https://example.com"}, {"frames": 122}, {"seed": True}, {"prompt": "x" * 1001}):
            with self.subTest(parameters=str(parameters)[:30]):
                with self.assertRaises(ComfyError):
                    validate_workflow(graph, manifest, parameters)
        graph["3"]["inputs"]["height"] = 720
        with self.assertRaisesRegex(ComfyError, "height"):
            validate_workflow(graph, manifest)

    def test_network_nodes_urls_unpinned_models_and_bad_links_are_rejected(self):
        graph, manifest = fixture()
        graph["1"]["class_type"] = "CloudVideoAPI"
        manifest["allowed_node_types"].append("CloudVideoAPI")
        with self.assertRaisesRegex(ComfyError, "not permitted"):
            validate_workflow(graph, manifest)
        graph, manifest = fixture()
        graph["2"]["inputs"]["text"] = "https://example.com/private.mp4"
        with self.assertRaisesRegex(ComfyError, "Network"):
            validate_workflow(graph, manifest)
        graph, manifest = fixture()
        manifest["model_inputs"] = []
        with self.assertRaisesRegex(ComfyError, "pinned"):
            validate_workflow(graph, manifest)
        graph, manifest = fixture()
        graph["2"]["inputs"]["clip"] = ["999", 0]
        with self.assertRaisesRegex(ComfyError, "node link"):
            validate_workflow(graph, manifest)

    def test_model_or_path_cannot_be_dynamic_binding(self):
        graph, manifest = fixture()
        manifest["bindings"]["model"] = {"node": "1", "input": "unet_name", "type": "string"}
        with self.assertRaisesRegex(ComfyError, "cannot be job parameters"):
            validate_workflow(graph, manifest)

    def test_ui_export_and_nonfinite_numbers_fail_locally(self):
        _, manifest = fixture()
        with self.assertRaises(ComfyError):
            validate_workflow({"nodes": []}, manifest)
        graph, manifest = fixture()
        manifest["bindings"]["seed"]["type"] = "number"
        with self.assertRaises(ComfyError):
            validate_workflow(graph, manifest, {"seed": float("nan")})


class ClientTests(unittest.TestCase):
    def test_comfy_origin_is_literal_loopback_only(self):
        for url in ("http://localhost:8188", "http://192.168.1.2:8188", "https://comfy.example", "http://127.0.0.1:8188/path", "http://user@127.0.0.1", "http://127.0.0.1?x=y"):
            with self.subTest(url=url):
                with self.assertRaises(ComfyError):
                    ComfyClient(url)
        ComfyClient("http://[::1]:8188")

    def test_submit_once_and_history_is_scoped_to_prompt(self):
        graph, _ = fixture()
        def route(method, path, body):
            if path == "/object_info":
                return response({n["class_type"]: {} for n in graph.values()})
            if path == "/prompt":
                self.assertEqual(json.loads(body)["client_id"], "job-123")
                return response({"prompt_id": "prompt-123"})
            return response({"other-prompt": {"outputs": {}}, "prompt-123": {"outputs": {"4": {}}}})
        with FixtureServer(route) as server:
            client = ComfyClient(server.url)
            self.assertTrue(client.preflight(graph)["available"])
            self.assertEqual(client.submit(graph, "job-123"), "prompt-123")
            self.assertEqual(client.history("prompt-123"), {"outputs": {"4": {}}})
            self.assertEqual(sum(r[0] == "POST" for r in server.server.requests), 1)

    def test_malformed_success_and_timeout_are_unknown_never_replayed(self):
        graph, _ = fixture()
        for route in (lambda *_: response({"number": 1}), lambda *_: (200, {}, b"not-json", 0), lambda *_: (200, {}, b"{}", 0.15)):
            with self.subTest(route=route):
                with FixtureServer(route) as server:
                    with self.assertRaises(SubmissionUnknown):
                        ComfyClient(server.url, timeout=0.05).submit(graph)
                    self.assertEqual(len(server.server.requests), 1)

    def test_definite_validation_error_retains_original_details(self):
        graph, _ = fixture()
        with FixtureServer(lambda *_: response({"error": "prompt_outputs_failed_validation", "node_errors": {"4": {"errors": ["model missing"]}}}, 400)) as server:
            with self.assertRaises(ComfyError) as caught:
                ComfyClient(server.url).submit(graph)
            self.assertNotIsInstance(caught.exception, SubmissionUnknown)
            self.assertEqual(caught.exception.status, 400)
            self.assertIn("model missing", caught.exception.details)

    def test_server_error_after_submission_is_unknown(self):
        graph, _ = fixture()
        with FixtureServer(lambda *_: response({"error": "internal"}, 500)) as server:
            with self.assertRaises(SubmissionUnknown):
                ComfyClient(server.url).submit(graph)
            self.assertEqual(len(server.server.requests), 1)

    def test_redirects_are_not_followed_and_proxies_are_ignored(self):
        with FixtureServer(lambda *_: (302, {"Location": "https://cloud.example/leak"}, b"", 0)) as server:
            with patch.dict("os.environ", {"http_proxy": "http://127.0.0.1:1", "HTTP_PROXY": "http://127.0.0.1:1"}):
                with self.assertRaises(ComfyError) as caught:
                    ComfyClient(server.url).history("test")
            self.assertEqual(caught.exception.status, 302)
            self.assertEqual(len(server.server.requests), 1)

    def test_missing_nodes_fail_before_submission(self):
        graph, _ = fixture()
        with FixtureServer(lambda *_: response({})) as server:
            with self.assertRaisesRegex(ComfyError, "not installed"):
                ComfyClient(server.url).preflight(graph)
            self.assertEqual([r[0] for r in server.server.requests], ["GET"])

    def test_outputs_require_success_and_reject_traversal(self):
        descriptor = {"filename": "intro.mp4", "subfolder": "jiuquest", "type": "output"}
        good = {"status": {"status_str": "success", "completed": True}, "outputs": {"7": {"gifs": [descriptor]}}}
        self.assertEqual(ComfyClient.output_descriptors(good), [descriptor])
        for change in ({"filename": "../intro.mp4"}, {"subfolder": "../private"}, {"type": "temp"}):
            unsafe = dict(descriptor, **change)
            bad = dict(good, outputs={"7": {"gifs": [unsafe]}})
            with self.assertRaises(ComfyError):
                ComfyClient.output_descriptors(bad)
        with self.assertRaises(ComfyError):
            ComfyClient.output_descriptors(dict(good, status={"status_str": "error", "completed": False}))

    def test_download_is_bounded_and_does_not_overwrite(self):
        descriptor = {"filename": "intro.mp4", "subfolder": "jiuquest", "type": "output"}
        with FixtureServer(lambda *_: (200, {}, b"fake-mp4-content", 0)) as server, tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "result.mp4"
            client = ComfyClient(server.url, max_output_bytes=30)
            self.assertEqual(client.download_output(descriptor, path), path)
            self.assertEqual(path.read_bytes(), b"fake-mp4-content")
            with self.assertRaises(FileExistsError):
                client.download_output(descriptor, path)
            self.assertEqual(path.read_bytes(), b"fake-mp4-content")
            path.unlink()
            with self.assertRaisesRegex(ComfyError, "size limit"):
                ComfyClient(server.url, max_output_bytes=3).download_output(descriptor, path)
            self.assertFalse(path.exists())

    def test_download_publishes_complete_file_atomically(self):
        descriptor = {"filename": "intro.mp4", "subfolder": "", "type": "output"}
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "result.mp4"
            test = self
            class StreamingResponse:
                headers = {"Content-Length": "6"}
                chunks = iter((b"abc", b"def", b""))
                def __enter__(self):
                    return self
                def __exit__(self, *_):
                    pass
                def read(self, size):
                    test.assertFalse(path.exists(), "final artifact was visible during download")
                    test.assertEqual(len(list(Path(temp).glob("result.mp4.partial-*"))), 1)
                    return next(self.chunks)
            client = ComfyClient()
            with patch.object(client, "_open", return_value=StreamingResponse()):
                client.download_output(descriptor, path)
            self.assertEqual(path.read_bytes(), b"abcdef")
            self.assertEqual(list(Path(temp).iterdir()), [path])

    def test_download_cleanup_preserves_existing_destination_on_publish_failure(self):
        descriptor = {"filename": "intro.mp4", "subfolder": "", "type": "output"}
        with FixtureServer(lambda *_: (200, {}, b"new-content", 0)) as server, tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "result.mp4"
            path.write_bytes(b"previous-complete-content")
            with self.assertRaises(FileExistsError):
                ComfyClient(server.url).download_output(descriptor, path)
            self.assertEqual(path.read_bytes(), b"previous-complete-content")
            self.assertEqual(list(Path(temp).iterdir()), [path])

    def test_history_rejects_mismatched_prompt_lineage(self):
        item = {"prompt": [1, "other-prompt", {}, {}, []], "outputs": {}}
        with FixtureServer(lambda *_: response({"prompt-123": item})) as server:
            with self.assertRaisesRegex(ComfyError, "does not belong"):
                ComfyClient(server.url).history("prompt-123")

    def test_download_rejects_truncated_content_length(self):
        descriptor = {"filename": "intro.mp4", "subfolder": "", "type": "output"}
        with FixtureServer(lambda *_: (200, {"Content-Length": "20"}, b"partial", 0)) as server, tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "result.mp4"
            with self.assertRaisesRegex(ComfyError, "truncated"):
                ComfyClient(server.url).download_output(descriptor, path)
            self.assertFalse(path.exists())
            self.assertEqual(list(Path(temp).iterdir()), [])

    def test_invalid_prompt_is_rejected_before_network(self):
        with patch("urllib.request.OpenerDirector.open") as opened:
            with self.assertRaises(ComfyError):
                ComfyClient().submit({"nodes": []})
            with self.assertRaises(ComfyError):
                ComfyClient().history("../other")
            opened.assert_not_called()


if __name__ == "__main__":
    unittest.main()
