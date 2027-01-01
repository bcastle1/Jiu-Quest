"""Real Media Studio edit rendering, private staging and typed-boundary tests."""
from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from tools.local_media.artifact import fetch_artifact
from tools.local_media.assets import AssetStore
from tools.local_media.config import validate_request
from tools.local_media.edit_contract import ASSET_CHUNK_BYTES, MAX_EDIT_DURATION_SECONDS
from tools.local_media.mcp import MediaClient, call_tool
from tools.local_media.server import create_server
from tools.local_media.store import Store
from tools.local_media.worker import work


TOKEN = "media-edit-test-" + "x" * 32


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class MediaEditBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="jq-edit-boundary-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        self.cfg = {"local_only": True, "input_root": str(self.inputs),
                    "data_root": str(self.root / "state"),
                    "admission_file": str(self.root / "capacity.json")}

    @staticmethod
    def body(**changes):
        body = {"idempotency_key": "edit-1", "kind": "media_edit", "options": {
            "clips": [{"source_id": "clip-a", "sha256": "a" * 64,
                       "start_seconds": 0, "end_seconds": 1}],
            "captions": [{"start_seconds": 0, "end_seconds": 0.8, "text": "Caption"}],
            "titles": [{"start_seconds": 0, "end_seconds": 0.5, "text": "Title"}],
            "preserve_source_audio": True,
        }}
        body["options"].update(changes)
        return body

    def test_typed_contract_rejects_paths_nan_bad_ranges_and_overlong_jobs(self):
        invalid = [
            {**self.body(), "source": "caller/path.mp4"},
            self.body(clips=[{"source_id": "../escape", "sha256": "a" * 64,
                              "start_seconds": 0, "end_seconds": 1}]),
            self.body(clips=[{"source_id": "clip", "sha256": "A" * 64,
                              "start_seconds": 0, "end_seconds": 1}]),
            self.body(clips=[{"source_id": "clip", "sha256": "a" * 64,
                              "start_seconds": float("nan"), "end_seconds": 1}]),
            self.body(clips=[{"source_id": "clip", "sha256": "a" * 64,
                              "start_seconds": 1, "end_seconds": 1}]),
            self.body(music_id="music-only"),
            self.body(music_volume=.2),
            self.body(clips=[{"source_id": "clip", "sha256": "a" * 64,
                              "start_seconds": 0, "end_seconds": MAX_EDIT_DURATION_SECONDS + 1}]),
        ]
        for body in invalid:
            with self.subTest(body=body), self.assertRaises(ValueError):
                validate_request(body, self.cfg)

    def test_ordered_text_and_exact_music_pair_are_accepted(self):
        body = self.body(music_id="music-v1", music_sha256="b" * 64, music_volume=.15)
        key, spec = validate_request(body, self.cfg)
        self.assertEqual(key, "edit-1")
        self.assertEqual(spec["kind"], "media_edit")
        self.assertNotIn("source", spec)

    def test_asset_staging_is_authenticated_verified_atomic_and_retryable(self):
        store = Store(self.cfg["data_root"])
        server = create_server(store, self.cfg, port=0, token=TOKEN)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = "http://127.0.0.1:" + str(server.server_port)
        client = MediaClient(base, TOKEN)
        data = b"private-version" * 5000
        digest = hashlib.sha256(data).hexdigest()

        with self.assertRaises(HTTPError) as denied:
            urlopen(Request(base + "/v1/assets/asset-v1/" + digest), timeout=5)
        self.assertEqual(denied.exception.code, 401)

        begun = call_tool(client, "jiuquest_media_asset_stage", {
            "operation": "begin", "asset_id": "asset-v1", "sha256": digest,
            "size_bytes": len(data), "media_type": "video/mp4"})
        self.assertEqual(begun["state"], "staging")
        offset = 0
        while offset < len(data):
            chunk = data[offset:offset + ASSET_CHUNK_BYTES]
            args = {"operation": "chunk", "asset_id": "asset-v1", "sha256": digest,
                    "offset": offset, "content_base64": base64.b64encode(chunk).decode(),
                    "chunk_sha256": hashlib.sha256(chunk).hexdigest()}
            result = call_tool(client, "jiuquest_media_asset_stage", args)
            # Delivery retry is idempotent and cannot replace the chunk.
            self.assertEqual(call_tool(client, "jiuquest_media_asset_stage", args), result)
            offset += len(chunk)
        self.assertEqual(result["state"], "ready")
        self.assertEqual(result["next_offset"], len(data))
        self.assertEqual(call_tool(client, "jiuquest_media_asset_stage", {
            "operation": "status", "asset_id": "asset-v1", "sha256": digest}), result)
        path, manifest = AssetStore(store.root).resolve("asset-v1", digest, media_kind="video")
        self.assertEqual(path.read_bytes(), data)
        self.assertEqual(manifest["size_bytes"], len(data))

        with self.assertRaisesRegex(Exception, "conflict"):
            call_tool(client, "jiuquest_media_asset_stage", {
                "operation": "begin", "asset_id": "asset-v1", "sha256": digest,
                "size_bytes": len(data) + 1, "media_type": "video/mp4"})

    def test_exact_asset_id_hash_pair_and_tamper_are_enforced(self):
        assets = AssetStore(self.cfg["data_root"])
        data = b"not-real-video-but-staging-is-content-bound"
        digest = hashlib.sha256(data).hexdigest()
        assets.begin("owned-version", digest, len(data), "video/mp4")
        assets.put_chunk("owned-version", digest, 0, base64.b64encode(data).decode(),
                         hashlib.sha256(data).hexdigest())
        with self.assertRaisesRegex(ValueError, "not_staged"):
            assets.resolve("different-owner-version", digest, media_kind="video")
        path, _ = assets.resolve("owned-version", digest, media_kind="video")
        path.chmod(0o600)
        path.write_bytes(b"x" * len(data))
        with self.assertRaisesRegex(ValueError, "sha256_mismatch"):
            assets.resolve("owned-version", digest, media_kind="video")


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg/FFprobe required")
class MediaEditIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="jq-media-edit-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        self.cfg = {"local_only": True, "input_root": str(self.inputs),
                    "data_root": str(self.root / "state"),
                    "admission_file": str(self.root / "capacity.json")}
        self.store = Store(self.cfg["data_root"])
        self.assets = AssetStore(self.store.root)
        self.red = self.root / "red.mp4"
        self.blue = self.root / "blue.mp4"
        self.music = self.root / "music.wav"
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
            "color=c=red:s=320x240:r=24:d=2", "-f", "lavfi", "-i",
            "sine=frequency=660:duration=2", "-shortest", "-c:v", "libx264",
            "-pix_fmt", "yuv420p", "-c:a", "aac", str(self.red),
        ], check=True, capture_output=True)
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
            "color=c=blue:s=640x360:r=15:d=2", "-c:v", "libx264",
            "-pix_fmt", "yuv420p", str(self.blue),
        ], check=True, capture_output=True)
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
            "sine=frequency=220:duration=0.35", str(self.music),
        ], check=True, capture_output=True)
        self.red_hash = self.stage("red-v1", self.red, "video/mp4")
        self.blue_hash = self.stage("blue-v1", self.blue, "video/mp4")
        self.music_hash = self.stage("music-v1", self.music, "audio/wav")

    def stage(self, asset_id, path, media_type):
        data = Path(path).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        self.assets.begin(asset_id, digest, len(data), media_type)
        for offset in range(0, len(data), ASSET_CHUNK_BYTES):
            chunk = data[offset:offset + ASSET_CHUNK_BYTES]
            self.assets.put_chunk(asset_id, digest, offset, base64.b64encode(chunk).decode(),
                                  hashlib.sha256(chunk).hexdigest())
        return digest

    def permit(self):
        Path(self.cfg["admission_file"]).write_text(json.dumps({
            "resource": "jiuquest-media", "reserved": True,
            "expires_at": time.time() + 60}))

    def edit_body(self):
        return {"idempotency_key": "studio-edit-1", "kind": "media_edit", "options": {
            # Ordered rows provide trim, split, reorder and join without an
            # untyped operation language.
            "clips": [
                {"source_id": "blue-v1", "sha256": self.blue_hash,
                 "start_seconds": .2, "end_seconds": .7},
                {"source_id": "red-v1", "sha256": self.red_hash,
                 "start_seconds": .4, "end_seconds": .9},
                {"source_id": "blue-v1", "sha256": self.blue_hash,
                 "start_seconds": 1.0, "end_seconds": 1.5},
            ],
            "captions": [{"start_seconds": 0, "end_seconds": .45,
                          "text": "Verified caption"}],
            "titles": [{"start_seconds": 0, "end_seconds": .45,
                        "text": "Media Studio"}],
            "music_id": "music-v1", "music_sha256": self.music_hash,
            "music_volume": .15, "preserve_source_audio": True,
        }}

    @staticmethod
    def pixel(path, seconds):
        result = subprocess.run([
            "ffmpeg", "-v", "error", "-ss", str(seconds), "-i", str(path),
            "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo",
            "-pix_fmt", "rgb24", "pipe:1",
        ], check=True, capture_output=True)
        return tuple(result.stdout[:3])

    @staticmethod
    def frame(path, seconds):
        result = subprocess.run([
            "ffmpeg", "-v", "error", "-ss", str(seconds), "-i", str(path),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ], check=True, capture_output=True)
        return result.stdout

    def test_real_trim_split_reorder_join_title_caption_audio_hash_and_retrieval(self):
        key, spec = validate_request(self.edit_body(), self.cfg)
        first = self.store.start(key, spec)
        self.assertEqual(self.store.start(key, spec)["id"], first["id"])
        self.permit()
        result = work(self.store, self.cfg, once=True)
        self.assertEqual(result["state"], "succeeded", result.get("error"))
        # Retrying the original durable request returns the same completed job;
        # it does not schedule a second render.
        self.assertEqual(self.store.start(key, spec)["id"], first["id"])
        artifact = self.store.root / "outputs" / first["id"] / "lesson.mp4"
        if getattr(artifact.parent.stat(), "st_file_attributes", 0) & 0x800:
            self.assertTrue(artifact.stat().st_file_attributes & 0x800)
        self.assertTrue(artifact.is_file())
        receipt = result["result"]
        self.assertEqual(receipt["sha256"], sha256(artifact))
        self.assertEqual(receipt["artifact_state"], "draft")
        self.assertEqual(receipt["review_state"], "review_required")
        self.assertFalse(receipt["coach_review_required"])
        self.assertEqual([row["source_id"] for row in receipt["source_lineage"]["clips"]],
                         ["blue-v1", "red-v1", "blue-v1"])
        probe = receipt["evidence"]["probe"]
        video = next(stream for stream in probe["streams"] if stream["codec_type"] == "video")
        self.assertEqual((video["width"], video["height"]), (1280, 720))
        self.assertAlmostEqual(float(probe["format"]["duration"]), 1.5, delta=.12)

        first_pixel, middle_pixel, last_pixel = (self.pixel(artifact, value) for value in (.2, .75, 1.25))
        self.assertGreater(first_pixel[2], first_pixel[0] + 60, first_pixel)
        self.assertGreater(middle_pixel[0], middle_pixel[2] + 60, middle_pixel)
        self.assertGreater(last_pixel[2], last_pixel[0] + 60, last_pixel)

        frame = self.frame(artifact, .2)
        width, height = 1280, 720
        bright_top = bright_bottom = 0
        for row in range(height):
            for column in range(width):
                start = (row * width + column) * 3
                r, g, b = frame[start:start + 3]
                if r > 220 and g > 220 and b > 220:
                    if row < height // 3:
                        bright_top += 1
                    if row > height * 2 // 3:
                        bright_bottom += 1
        self.assertGreater(bright_top, 50, "title was not visibly rendered")
        self.assertGreater(bright_bottom, 50, "caption was not visibly rendered")

        audio = subprocess.run([
            "ffmpeg", "-v", "error", "-ss", "0.1", "-i", str(artifact), "-t", "0.2",
            "-map", "0:a:0", "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1",
        ], check=True, capture_output=True).stdout
        self.assertTrue(audio and any(audio), "music/source audio unexpectedly rendered as silence")

        api = create_server(self.store, self.cfg, port=0, token=TOKEN)
        thread = threading.Thread(target=api.serve_forever, daemon=True)
        thread.start()
        try:
            client = MediaClient("http://127.0.0.1:" + str(api.server_port), TOKEN)
            metadata = client.call("/v1/jobs/" + first["id"] + "/result")
            self.assertEqual(metadata["sha256"], receipt["sha256"])
            fetched = fetch_artifact(client, first["id"], self.root / "retrieved")
            self.assertEqual(fetched["sha256"], receipt["sha256"])
            self.assertEqual(Path(fetched["local_path"]).read_bytes(), artifact.read_bytes())
            self.assertEqual(fetched["artifact_state"], "draft")
        finally:
            api.shutdown()
            api.server_close()
            thread.join(2)

    def test_missing_or_tampered_source_fails_without_output(self):
        body = self.edit_body()
        body["idempotency_key"] = "wrong-owner"
        body["options"]["clips"][0]["source_id"] = "not-owned-version"
        key, spec = validate_request(body, self.cfg)
        job = self.store.start(key, spec)
        self.permit()
        failed = work(self.store, self.cfg, once=True)
        self.assertEqual(failed["state"], "failed")
        self.assertIn("asset_not_staged", failed["error"])
        self.assertFalse((self.store.root / "outputs" / job["id"] / "lesson.mp4").exists())


if __name__ == "__main__":
    unittest.main()
