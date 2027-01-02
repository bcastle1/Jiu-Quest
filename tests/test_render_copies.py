"""Real disposable file trees with simulated GitHub publication."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import render_copies as copies
import render_storage as storage
import standalone_guard as guard


def write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)
    return path


class RenderCopyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="JQ-disposable-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.project = self.root / "unreal/ArmbarWeb"
        self.project.mkdir(parents=True)
        self.enterContext(patch.multiple(storage, ROOT=self.root, PROJECT=self.project))
        self.enterContext(patch.object(storage, "_compress"))
        self.main = self.enterContext(patch.object(storage, "github_main", return_value="a"*40))
        self.job = storage.create_job()
        self.manifest = {}
        self.blobs = {}
        self.enterContext(patch.object(storage, "published_blob", side_effect=self.lookup))

    def lookup(self, commit, path):
        if path == self.root / "src/unreal/studyAssets.json":
            return json.dumps(self.manifest).encode()
        return self.blobs.get(path)

    def asset(self, key, data):
        packed = gzip.compress(data)
        name = f"{key}-{hashlib.sha256(packed).hexdigest()[:12]}.gz.bin"
        self.manifest[key] = name
        path = write(self.root / "public/assets/study-cast" / name, packed)
        self.blobs[path] = packed
        return path

    def test_only_registered_exact_copies_with_retained_originals(self):
        original = self.asset("take-sweep", b"take")
        self.asset("shirt", b"shirt")
        self.asset("face-tuya", b"unshaved")
        source = write(self.project / "Source/ArmbarWeb/StudyCapture.cpp", b"code")
        self.blobs[source] = b"code"
        playback = self.job / copies.PLAYBACK
        eligible = [
            write(playback / "sweep.take", b"take"),
            write(playback / "Wardrobe/shirt.part", b"shirt"),
            write(self.job / "Source/ArmbarWeb/StudyCapture.cpp", b"code"),
        ]
        protected = [
            write(self.job / "Local/Films/sweep-fighter.bgra", b"frames"),
            write(playback / "Wardrobe/face-tuya.part", b"shaved"),
            write(self.job / "Binaries/Win64/editor.dll", b"build"),
            write(playback / "unknown.take", b"custom"),
            write(self.job / "notes.txt", b"draft"),
        ]
        before = copies.mask_snapshot(self.job)
        self.asset("cap", b"new")
        protected.append(write(playback / "Wardrobe/cap.part", b"new"))
        with patch.object(storage, "_retire_verified_copy", wraps=storage._retire_verified_copy) as retire:
            copies.finish(before)
        self.assertEqual({c.args[0] for c in retire.call_args_list}, set(eligible))
        self.assertTrue(all(p.exists() for p in protected + [source, original]))
        if os.name == "nt":
            self.assertTrue(all(not p.exists() for p in eligible))

    def test_offline_stale_manifest_corruption_and_bounded_expansion(self):
        target = write(self.job / copies.PLAYBACK / "sweep.take", b"old")
        before = copies.mask_snapshot(self.job)
        self.assertFalse(copies.mask_snapshot(self.project))
        with patch.object(storage, "_retire_verified_copy") as retire:
            self.asset("take-sweep", b"old")
            self.main.return_value = None
            copies.finish(before)
            self.main.return_value = "b"*40
            self.manifest["take-sweep"] = "../other.gz.bin"
            copies.finish(before)
            self.asset("take-sweep", b"old" * 100000)
            copies.finish(before)
            original = self.asset("take-sweep", b"old")
            original.write_bytes(b"local change")
            copies.finish(before)
            retire.assert_not_called()
        self.assertEqual(target.read_bytes(), b"old")

    @unittest.skipUnless(os.name == "nt", "Windows handle check")
    def test_replaced_and_locked_inputs_survive(self):
        target = write(self.job / copies.PLAYBACK / "sweep.take", b"old")
        self.asset("take-sweep", b"old")
        before = copies.mask_snapshot(self.job)
        with target.open("rb"):
            copies.finish(before)
        target.rename(target.with_suffix(".moved"))
        target.write_bytes(b"old")
        copies.finish(before)
        self.assertEqual(target.read_bytes(), b"old")

    def test_shaved_rejects_existing_project_or_missing_success(self):
        output = self.root / "fresh"
        output.mkdir()
        project = output / "ArmbarWeb"
        def snapshot():
            project.mkdir()
            write(project / "ArmbarWeb.uproject", b"new")
            return "snapshot\n"
        with patch.object(copies, "finish") as finish:
            commands = SimpleNamespace(readline=lambda: snapshot() if not project.exists() else "")
            copies._shaved(output, commands)
            copies._shaved(output, io.StringIO("snapshot\nsuccess\n"))
            finish.assert_not_called()

    def test_shaved_success_sends_captured_identities_to_finish(self):
        output = self.root / "private"
        output.mkdir()
        path = output / "ArmbarWeb/ArmbarWeb.uproject"

        def phase():
            if path.exists():
                return "success\n"
            write(path, b"new")
            return "snapshot\n"

        with patch.object(copies, "finish", autospec=True) as finish:
            copies._shaved(output, SimpleNamespace(readline=phase))
            finish.assert_called_once()
            recorded = finish.call_args.args[0][path]
            self.assertTrue(os.path.samestat(path.stat(), recorded[1]))
            self.assertEqual(storage.digest(path), recorded[2])

    def test_mounted_view_retired_only_after_successful_install(self):
        media = self.root / "public/assets/unreal-studies"
        films = [write(media / f"straight-armlock-mount-{s}.{ext}", b"saved")
                 for s in ("fighter", "opponent") for ext in ("mp4", "webp")]
        self.blobs.update({film: b"saved" for film in films})
        pin = self.root / "src/unreal/mountedStudy.json"
        with patch.object(guard, "_checkout", return_value=self.root), \
                patch.object(guard.subprocess, "run", return_value=SimpleNamespace(stdout=b"pin")):
            data = guard.pins(self.root, [(b"saved", films[0])])
            self.assertEqual(len(data.copies), 4)
            write(pin, b"draft")
            with self.assertRaises(FileExistsError):
                guard.install([(data, pin)])
            self.assertTrue(all(p.exists() for p, *_ in data.copies))
            self.blobs[pin] = b"draft"
            self.blobs[films[0]] = b"different"
            guard.install([(data, pin)])
            self.assertEqual(pin.read_bytes(), b"pin")
            self.assertTrue(data.copies[0][0].exists())
            self.assertTrue(all(p.exists() for p in films))
            if os.name == "nt":
                self.assertFalse(any(p.exists() for p, *_ in data.copies[1:]))
