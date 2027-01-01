"""Exercise real Windows storage inheritance in a disposable project, never a user checkout."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == "nt", "NTFS output inheritance")
class BuildStorageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="JiuQuest output ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.helper = self.root / "tools/prepare_output_storage.ps1"
        self.helper.parent.mkdir()
        shutil.copyfile(REPO / "tools" / self.helper.name, self.helper)
        self.project = self.root / "unreal/ArmbarWeb"
        self.project.mkdir(parents=True)
        (self.project / "ArmbarWeb.uproject").touch()
        self.shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"

    def prepare(self, mode, *args):
        subprocess.run([self.shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned",
                        "-File", self.helper, "-Mode", mode, *args], check=True, timeout=30,
                       capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)

    def compressed(self, path):
        return bool(path.stat().st_file_attributes & 0x800)

    def test_future_builds_inherit_without_changing_existing_work(self):
        generated = self.project / "Intermediate/Build/existing"
        generated.mkdir(parents=True)
        source = self.project / "Source"
        source.mkdir()
        draft = generated / "private.obj"
        draft.write_bytes(b"private")
        before = draft.stat()
        self.prepare("Armbar")
        self.assertEqual(draft.read_bytes(), b"private")
        self.assertEqual(before.st_file_attributes, draft.stat().st_file_attributes)
        self.assertEqual(before.st_mtime_ns, draft.stat().st_mtime_ns)
        self.assertEqual(self.compressed(source), self.compressed(self.project))
        payload = b"render data" * 100000
        for folder in (generated, self.project / "Content/Playback", self.project / "Saved",
                       self.project / "Local/Films", self.project / "Binaries"):
            self.assertTrue(self.compressed(folder), folder)
            (folder / "new").mkdir()
            output = folder / "new/frame.bin"
            output.write_bytes(payload)
            self.assertTrue(self.compressed(output))
            self.assertEqual(hashlib.sha256(output.read_bytes()).digest(), hashlib.sha256(payload).digest())

    def test_workspace_protects_source_and_unrestored_unity_player(self):
        unity = self.root / "unity/JiuQuestCombat"
        assets = unity / "Assets"
        assets.mkdir(parents=True)
        before = self.compressed(assets)
        self.prepare("Workspace")
        self.assertEqual(before, self.compressed(assets))
        for path in (unity / "Temp", unity / "Library", self.root / "tmp/unity", self.root / "dist"):
            self.assertTrue(self.compressed(path))
        self.assertFalse((self.root / "public/unity").exists())

    def test_no_traversal_into_links_or_sources(self):
        outside = self.root / "unrelated"
        outside.mkdir()
        output = self.root / "dist"
        output.mkdir()
        child = output / "Source"
        child.mkdir()
        before = [self.compressed(p) for p in (outside, child)]
        link = output / "alias"
        subprocess.run([self.shell, "-NoProfile", "-NonInteractive", "-Command",
                        "New-Item -ItemType Junction -Path alias -Target ../unrelated | Out-Null"],
                       cwd=output, check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertTrue(link.is_dir())
        self.prepare("Output", "-Directory", output)
        self.prepare("Output", "-Directory", link / "job")
        self.assertFalse((outside / "job").exists())
        self.assertEqual(before, [self.compressed(p) for p in (outside, child)])
        self.assertTrue(self.compressed(output))
