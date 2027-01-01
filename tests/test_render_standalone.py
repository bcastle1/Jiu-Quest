"""Exercise standalone renderers against temporary copies, never the user library."""
import hashlib
import os
from pathlib import Path
import struct
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import standalone_guard as guard

storage = guard.storage


class StandaloneTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="jq-standalone-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.project = self.root / "unreal/ArmbarWeb"
        self.frames = self.project / "Local/Films"
        self.frames.mkdir(parents=True)
        self.raw = self.frames / "test-fighter.bgra"
        self.out = self.root / "public/assets/unreal-studies/test-fighter.mp4"
        self.mask = self.root / "public/assets/clip-face-tracks/skin-study-test-fighter.png"
        self.enterContext(patch.multiple(storage, ROOT=self.root, PROJECT=self.project))
        self.enterContext(patch.object(guard, "_checkout", return_value=self.root))
        self.head = self.enterContext(patch.object(storage, "github_main", return_value="a"*40))
        self.proof = self.enterContext(patch.object(storage, "published_digest",
                                                   return_value=hashlib.sha256(b"saved").digest()))

    def test_older_storage_module_does_not_shadow_the_maintained_guard(self):
        legacy = ModuleType("render_storage")
        legacy.__file__ = str(self.root / "old.py")
        with patch.dict(sys.modules, {"render_storage": legacy}):
            current = guard._load("standalone_guard")
            self.assertEqual(Path(current.storage.__file__), guard.tools() / "render_storage.py")
            current.write(self.raw, b"private")
            self.assertEqual(self.raw.read_bytes(), b"private")

    @unittest.skipUnless(os.name == "nt", "Windows NTFS compression")
    def test_compress_new_private_file_only_and_leave_shared_folder_alone(self):
        if not storage.create_job().stat().st_file_attributes & 0x800:
            self.skipTest("Volume does not provide NTFS compression")
        original = self.root.stat().st_file_attributes & 0x800
        path = self.root / "test.part"
        data = b"unpublished geometry" * 32768
        guard.write(path, data)
        self.assertTrue(path.stat().st_file_attributes & 0x800)
        self.assertEqual(self.root.stat().st_file_attributes & 0x800, original)
        self.assertEqual(path.read_bytes(), data)
        with patch.object(storage, "compress_new") as compact:
            guard.write(path, data)
            with self.assertRaises(FileExistsError):
                guard.write(path, b"replacement")
            compact.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows handle semantics")
    def test_new_output_shared_before_first_write_is_skipped(self):
        path = self.root / "work.take"
        alias = self.root / "alias.take"
        with path.open("x+b") as stream:
            alias.hardlink_to(path)
            with patch("ctypes.WinDLL") as kernel:
                storage.compress_new(stream)
                kernel.assert_not_called()
            stream.write(b"private")
        self.assertEqual(alias.read_bytes(), b"private")

    def test_never_truncate_existing_private_output_or_partial_frame(self):
        self.raw.write_bytes(b"work")
        guard.write(self.raw, b"work")
        with self.assertRaises(FileExistsError):
            guard.write(self.raw, b"new")
        guard.write(self.project / "Content/Playback/test.take", struct.pack("<4sII", b"JQAB", 2, 120))
        with self.assertRaises(FileExistsError):
            guard.prepare_frames(self.frames)
        guard.retain(self.raw)
        self.assertEqual(self.raw.read_bytes(), b"work")
        self.head.assert_not_called()

    def test_one_edit_stops_the_entire_mixed_batch(self):
        guard.write(self.out, b"saved")
        guard.write(self.mask, b"private")
        with self.assertRaises(FileExistsError):
            guard.install([(b"new film", self.out), (b"new mask", self.mask)])
        self.assertEqual(self.out.read_bytes(), b"saved")
        self.assertEqual(self.mask.read_bytes(), b"private")
        self.assertEqual(self.head.call_count, 1)
        self.assertEqual(len(list(self.project.glob("Local/Render-*/Staged/**/*.mp4"))), 1)

    def test_install_retires_only_backed_media_and_keeps_inputs_and_other_backups(self):
        self.raw.write_bytes(b"draft")
        candidate = self.root / "new.mp4"
        candidate.write_bytes(b"new")
        meta = self.root / "unreal/ArmbarWeb/pages.json"
        for f in [self.out, self.mask, meta]:
            guard.write(f, b"saved")
        guard.install([(candidate, self.out), (b"saved", self.mask), (b"manifest", meta)])
        job, = self.project.glob("Local/Render-*")
        self.assertEqual((job / "Previous/unreal/ArmbarWeb/pages.json").read_bytes(), b"saved")
        self.assertEqual(self.out.read_bytes(), candidate.read_bytes())
        self.assertEqual(self.mask.read_bytes(), b"saved")
        self.assertEqual(self.raw.read_bytes(), b"draft")
        if os.name == "nt":
            self.assertEqual(list(job.rglob("*.mp4")) + list(job.rglob("*.png")), [])

    def test_offline_and_invalid_targets_keep_everything(self):
        guard.write(self.out, b"draft")
        self.head.return_value = None
        with self.assertRaises(FileExistsError):
            guard.install([(b"replacement", self.out)])
        self.proof.assert_not_called()
        for invalid in [self.raw, self.root / ".git/config", self.project / "Local/shape.f32",
                        self.root.parent / "outside", self.root / "public/../outside"]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                guard.install([(b"no", invalid)])
        self.assertEqual(self.out.read_bytes(), b"draft")

    def test_mounted_pins_are_checked_before_any_movie_change(self):
        film = self.out.with_name("straight-armlock-mount-fighter.mp4")
        pin = self.root / "src/unreal/mountedStudy.json"
        guard.write(film, b"saved")
        guard.write(pin, b"draft")
        with patch.object(guard, "pins", return_value=b"pin"), self.assertRaises(FileExistsError):
            guard.install([(b"render", film)])
        self.assertEqual(film.read_bytes(), b"saved")
        self.assertEqual(pin.read_bytes(), b"draft")

    def test_existing_encode_or_sheet_is_never_overwritten(self):
        spec = dict(frames=1, width=1, height=1)
        self.raw.write_bytes(b"raw!")
        guard.write(self.out, b"draft")
        guard.write(self.mask, b"private")
        with self.assertRaises(FileExistsError):
            guard.encode(self.raw.stem, spec, self.raw, self.out.parent)
        with self.assertRaises(FileExistsError):
            guard.bake(self.raw, spec, self.mask)
        self.assertEqual(self.out.read_bytes(), b"draft")
        self.assertEqual(self.mask.read_bytes(), b"private")
        self.assertEqual(self.raw.read_bytes(), b"raw!")


if __name__ == "__main__":
    unittest.main()
