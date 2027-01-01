"""Exercise the study tools in disposable projects without starting Unreal."""

from importlib.util import find_spec
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import render_studies as films
import render_storage as storage

SPEC = dict(slug="sweep", frames=2, width=16, height=16, fps=24)
# Two solid markers for a miniature mask and a valid FFmpeg input.
RAW = (bytes([0, 0, 255, 255]) * 8 + bytes([0, 255, 0, 255]) * 8) * 32


class RenderPipelineTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="JQ-pipeline-test-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.project = root / "unreal/ArmbarWeb"
        self.local = self.project / "Local"
        self.frames = self.local / "Films"
        self.frames.mkdir(parents=True)
        self.raw = self.frames / "sweep-fighter.bgra"
        self.raw.write_bytes(RAW)
        self.dest = root / "public/assets/unreal-studies"
        self.enterContext(patch.multiple(storage, ROOT=root, PROJECT=self.project))
        self.enterContext(patch.multiple(films, project=self.project, local=self.local,
                                         frames=self.frames, dest=self.dest))
        self.enterContext(patch.object(films, "capture_specs", return_value=[SPEC]))
        self.github = self.enterContext(patch.object(storage, "github_main", return_value=None))
        self.enterContext(patch.object(sys, "argv", ["render_studies.py", "--resume"]))

    def test_resume_blocks_incomplete_or_changed_captures_before_editor_launch(self):
        take = self.project / "Content/Playback/sweep.take"
        take.parent.mkdir(parents=True)
        take.write_bytes(struct.pack("<4sII", b"JQAB", 2, 3))
        with patch.object(films.subprocess, "Popen") as editor:
            for raw in (RAW[:-1], RAW):
                with self.subTest(length=len(raw)):
                    self.raw.write_bytes(raw)
                    with self.assertRaises(FileExistsError):
                        films.main()
                    self.assertEqual(self.raw.read_bytes(), raw)
            editor.assert_not_called()
        self.github.assert_not_called()

    def test_editor_and_encoder_failures_preserve_files_without_cleanup(self):
        self.raw.rename(self.local / "draft.bgra")
        self.dest.mkdir(parents=True)
        draft = self.dest / "sweep-fighter.mp4"
        draft.write_bytes(b"work in progress")
        with patch.object(storage, "_compress"), patch.object(films.subprocess, "Popen") as editor:
            editor.return_value.wait.return_value = 1
            with self.assertRaises(RuntimeError):
                films.main()
        self.raw.write_bytes(RAW)
        (self.frames / "sweep-opponent.bgra").write_bytes(RAW)
        with patch.object(films, "encode", side_effect=subprocess.CalledProcessError(1, "ffmpeg")):
            with self.assertRaises(subprocess.CalledProcessError):
                films.main()
        self.assertEqual(self.raw.read_bytes(), RAW)
        self.assertEqual(draft.read_bytes(), b"work in progress")
        self.assertEqual((self.local / "draft.bgra").read_bytes(), RAW)
        self.github.assert_not_called()

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg required")
    def test_full_resume_encodes_without_editor_and_keeps_raw_frames(self):
        (self.frames / "sweep-opponent.bgra").write_bytes(RAW)
        films.main()
        for side in ("fighter", "opponent"):
            self.assertEqual((self.frames / f"sweep-{side}.bgra").read_bytes(), RAW)
            for ext in ("mp4", "webp"):
                self.assertGreater((self.dest / f"sweep-{side}.{ext}").stat().st_size, 0)
        self.github.assert_called_once_with()

    @unittest.skipUnless(find_spec("numpy") and find_spec("PIL"), "NumPy and Pillow required")
    def test_mask_bake_never_replaces_an_existing_sheet(self):
        import build_study_skin_masks as masks

        job = storage.create_job()
        captures = job / "Local/Films"
        captures.mkdir(parents=True)
        dest = self.dest.parent / "clip-face-tracks"
        for side in ("fighter", "opponent"):
            (captures / f"sweep-{side}.bgra").write_bytes(RAW)
        with patch.object(masks, "capture_specs", return_value=[SPEC]), patch.object(masks, "OUTPUT", dest):
            masks.build(job)
        mask = dest / "skin-study-sweep-fighter.png"
        self.assertTrue(mask.read_bytes().startswith(b"\x89PNG"))
        mask.write_bytes(b"private edit")
        with self.assertRaises(FileExistsError):
            masks.bake(self.raw, SPEC, mask)
        self.assertEqual(mask.read_bytes(), b"private edit")
        self.assertEqual((captures / "sweep-fighter.bgra").read_bytes(), RAW)


if __name__ == "__main__":
    unittest.main()
