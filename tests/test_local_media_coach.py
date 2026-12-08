"""Real local FFmpeg export checks plus SAM correction-input validation."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from tools.local_media.coach import file_sha256, probe_video, render_lesson
from tools.local_media.sam_track import validate_prompts


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg/FFprobe required")
class CoachExportTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="jq-coach-test-")
        self.root = Path(self.temporary.name)
        self.source = self.root / "coach ' clip.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i", "testsrc2=size=160x120:rate=10:duration=1",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac", str(self.source),
        ], check=True, capture_output=True)

    def tearDown(self):
        self.temporary.cleanup()

    def test_captioned_export_keeps_frames_timing_and_narration(self):
        output = self.root / "lesson ' final.mp4"
        evidence = render_lesson(self.source, output, {"captions": [{"start": 0.0, "end": .9, "text": "Keep posture; coach reviews grips."}]})
        self.assertTrue(output.is_file())
        self.assertEqual(evidence["output"]["frame_count"], 10)
        self.assertAlmostEqual(evidence["output"]["duration_seconds"], 1, places=2)
        self.assertTrue(evidence["output"]["has_audio"])
        self.assertEqual(evidence["sha256"], file_sha256(output))
        self.assertEqual(evidence["motion_source"], "original_coach_footage")
        self.assertTrue(evidence["coach_review_required"])
        self.assertFalse(evidence["sam_overlay"])

    def test_music_mix_is_bounded_and_keeps_source_frames(self):
        music = self.root / "music.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=0.4", str(music)], check=True, capture_output=True)
        evidence = render_lesson(self.source, self.root / "mixed.mp4", {"music_path": str(music), "music_volume": .1})
        self.assertTrue(evidence["music_mixed"])
        self.assertEqual(evidence["output"]["frame_count"], 10)
        self.assertTrue(evidence["output"]["has_audio"])

    def test_phone_rotation_is_applied_without_changing_motion(self):
        rotated = self.root / "rotated.mp4"
        result = subprocess.run(["ffmpeg", "-v", "error", "-display_rotation:v:0", "90", "-i", str(self.source), "-c", "copy", str(rotated)], capture_output=True)
        if result.returncode:
            self.skipTest("FFmpeg cannot prepare a rotation-matrix fixture")
        evidence = render_lesson(rotated, self.root / "portrait.mp4")
        self.assertEqual((evidence["output"]["width"], evidence["output"]["height"]), (120, 160))
        self.assertEqual(evidence["output"]["frame_count"], 10)

    def test_rejects_invalid_caption_and_does_not_create_output(self):
        output = self.root / "bad.mp4"
        with self.assertRaises(ValueError):
            render_lesson(self.source, output, {"captions": [{"start": 0, "end": 4, "text": "outside source"}]})
        self.assertFalse(output.exists())

    def test_rejects_source_overwrite_and_unknown_options(self):
        with self.assertRaises(ValueError):
            render_lesson(self.source, self.source)
        with self.assertRaises(ValueError):
            render_lesson(self.source, self.root / "bad.mp4", {"speed": 2})

    def test_rejects_incomplete_or_unrelated_masks(self):
        masks = self.root / "masks"
        masks.mkdir()
        info = probe_video(self.source)
        manifest = {**info, "source_sha256": file_sha256(self.source), "athlete_ids": [1, 2]}
        (masks / "manifest.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "Missing mask frame"):
            render_lesson(self.source, self.root / "incomplete.mp4", {"masks_dir": str(masks)})
        manifest["source_sha256"] = "not-the-source"
        (masks / "manifest.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "different source"):
            render_lesson(self.source, self.root / "unrelated.mp4", {"masks_dir": str(masks)})

    def test_two_athlete_overlay_real_export(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow required to prepare synthetic mask evidence")
        masks = self.root / "masks"
        masks.mkdir()
        info = probe_video(self.source)
        for index in range(info["frame_count"]):
            image = Image.new("RGBA", (info["width"], info["height"]), (0, 0, 0, 0))
            draw = ImageDraw.Draw(image)
            draw.rectangle((5, 5, 35, 75), fill=(41, 121, 255, 55), outline=(41, 121, 255, 255), width=3)
            draw.rectangle((75, 5, 115, 75), fill=(255, 145, 0, 55), outline=(255, 145, 0, 255), width=3)
            image.save(masks / f"{index:08d}.png")
        (masks / "manifest.json").write_text(json.dumps({**info, "source_sha256": file_sha256(self.source), "athlete_ids": [1, 2]}))
        evidence = render_lesson(self.source, self.root / "masked.mp4", {"masks_dir": str(masks)})
        self.assertTrue(evidence["sam_overlay"])
        self.assertEqual(evidence["output"]["frame_count"], 10)


class SamPromptTests(unittest.TestCase):
    def setUp(self):
        self.info = {"frame_count": 10, "width": 160, "height": 120}
        self.prompts = [
            {"frame_index": 0, "athlete_id": 1, "points": [[15, 15]], "labels": [1]},
            {"frame_index": 0, "athlete_id": 2, "points": [[80, 15]], "labels": [1]},
        ]

    def test_accepts_two_seeds_and_later_occlusion_correction(self):
        validate_prompts(self.prompts + [{"frame_index": 5, "athlete_id": 1, "points": [[20, 20], [100, 50]], "labels": [1, 0]}], self.info)

    def test_requires_both_initial_athletes(self):
        self.prompts[1]["frame_index"] = 1
        with self.assertRaisesRegex(ValueError, "Frame zero"):
            validate_prompts(self.prompts, self.info)

    def test_rejects_nan_outside_or_unknown_athlete(self):
        for field, value in [("points", [[float("nan"), 1]]), ("points", [[160, 1]]), ("athlete_id", 3), ("labels", [True])]:
            prompts = json.loads(json.dumps(self.prompts))
            prompts[0][field] = value
            with self.assertRaises(ValueError):
                validate_prompts(prompts, self.info)


if __name__ == "__main__":
    unittest.main()
