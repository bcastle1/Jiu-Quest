"""Disposable build outputs with a simulated GitHub main."""
import hashlib
import json
import os
from pathlib import Path
import string
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import cleanup_web as web


def write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)
    return path


def tree_entry(name, data):
    blob = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
    return f"100644 blob {blob}\tpublic/{name}\0".encode()


class WebCleanupTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory(prefix="jq-web-"))
        self.root = Path(folder).resolve()
        self.enterContext(patch.object(web.storage, "ROOT", self.root))
        self.main = self.enterContext(patch.object(web.storage, "github_main", return_value="a"*40))
        self.blobs = {}
        self.tree = bytearray()
        self.git = self.enterContext(patch.object(web.storage, "_git", return_value=self.tree))
        self.enterContext(patch.object(web.storage, "published_blob",
                                       side_effect=lambda commit, path: self.blobs.get(path)))
        self.retire = self.enterContext(patch.object(web.storage, "_retire_verified_copy",
                                                     wraps=web.storage._retire_verified_copy))
        release_dir = self.root / "releases/unity"
        self.bundle = write(release_dir / "player.bundle.gz", b"approved player")
        self.blobs[self.bundle] = self.bundle.read_bytes()
        descriptor = dict(format=1, player=self.bundle.name, bytes=self.bundle.stat().st_size,
                          sha256=web.storage.digest(self.bundle).hex(), files=[], clips=[])
        self.player = self.root / "public/unity"
        self.site = self.root / "dist"
        write(self.site / "index.html", b"site")
        self.files = []
        for field, prefix, names in (
            ("files", "", ["Build/a.loader.js", "Build/b.data.unityweb", "Build/c.framework.js.unityweb",
                            "Build/d.wasm.unityweb", "build-manifest.json", "build-privacy-check.json", "build-source.json"]),
            ("clips", "StreamingAssets/Bjj/", [f"{c}.glb" for c in string.ascii_lowercase[:16]] + ["manifest.json"]),
        ):
            for name in names:
                data = name.encode()
                if field == "clips":
                    write(self.root / "public/animations/bjj" / name, data)
                    self.tree.extend(tree_entry("animations/bjj/" + name, data))
                sha = hashlib.sha256(data).hexdigest()
                descriptor[field].append(dict(path=name, bytes=len(data), sha256=sha))
                path = prefix + name
                info = write(self.player / path, data).lstat()
                write(self.site / "unity" / path, data)
                self.files.append(dict(path=path, size=len(data), sha256=sha, ino=str(info.st_ino),
                                       dev=str(info.st_dev & 0xffffffff), mtimeNs=str(info.st_mtime_ns)))
        manifest = write(release_dir / "release.json", json.dumps(descriptor).encode())
        self.blobs[manifest] = manifest.read_bytes()

    def test_retire_only_restored_files_after_verification(self):
        draft = write(self.player / "notes.txt", b"mine")
        freed = web.cleanup([], dict(files=self.files))
        candidates = {self.player / f["path"] for f in self.files}
        self.assertEqual({c.args[0] for c in self.retire.call_args_list}, candidates)
        if os.name == "nt":
            self.assertEqual(freed, sum(f["size"] for f in self.files))
            self.assertFalse(any(path.exists() for path in candidates))
        self.assertEqual(draft.read_bytes(), b"mine")
        self.assertTrue(all((self.site / "unity" / f["path"]).exists() for f in self.files))

    def test_no_partial_cleanup_on_unverified_receipt_or_site(self):
        for files in (self.files[:-1], self.files[:-1] + self.files[:1],
                      self.files[:-1] + [dict(self.files[-1], mtimeNs="0")]):
            with self.assertRaises(ValueError):
                web.cleanup([], dict(files=files))
        write(self.site / "unity" / self.files[-1]["path"], b"edited")
        with self.assertRaises(ValueError):
            web.cleanup([], dict(files=self.files))
        self.retire.assert_not_called()

    def test_offline_or_changed_release(self):
        self.main.return_value = None
        with self.assertRaises(ValueError):
            web.cleanup([], dict(files=self.files))
        self.main.return_value = "b"*40
        with patch.object(web.storage, "_git", return_value=b""):
            with self.assertRaises(ValueError):
                web.cleanup([], dict(files=self.files))
        self.bundle.write_bytes(b"local player")
        with self.assertRaises(ValueError):
            web.cleanup([], dict(files=self.files))
        self.retire.assert_not_called()

    def test_previous_site_removes_only_verified_github_duplicates(self):
        backup = "tmp/previous-vite-Abc123/dist"
        old = self.root / backup
        for name in ("approved", "edited", "different", "missing", "link", "draft"):
            path = "assets/" + name
            if name != "draft":
                self.tree.extend(tree_entry(path, b"original"))
            if name != "missing":
                write(self.site / path, b"new" if name == "different" else b"original")
            write(old / path, b"modified" if name == "edited" else b"original")
        os.link(old / "assets/link", old / "another")
        unity = write(old / "unity/Build/a.loader.js", b"Build/a.loader.js")
        web.cleanup(["previous"], dict(backup=backup))
        self.git.assert_called_once_with("ls-tree", "-r", "-z", self.main.return_value, "--", "public")
        candidates = {old / "assets/approved", unity}
        self.assertEqual({c.args[0] for c in self.retire.call_args_list}, candidates)
        if os.name == "nt":
            self.assertFalse(any(p.exists() for p in candidates))
        for name in ("edited", "different", "missing", "link", "draft"):
            self.assertTrue((old / "assets" / name).exists())
        self.assertEqual((self.site / "assets/approved").read_bytes(), b"original")

    def test_previous_cannot_target_an_arbitrary_folder(self):
        for backup in ("dist", "tmp/previous-vite-xyz/dist", "tmp/previous-vite-Abc123/../../dist"):
            with self.assertRaises(ValueError):
                web.cleanup(["previous"], dict(backup=backup))
        self.retire.assert_not_called()
