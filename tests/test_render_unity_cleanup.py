"""The Unity preview only reclaims verified copies of this build's inputs."""

import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import cleanup_unity as guard


class UnityCleanupTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(guard.storage, "ROOT", self.root))
        self.assets = self.root / "unity/JiuQuestCombat/Assets"
        self.stage = self.assets / "StreamingAssets/Bjj"
        self.stage.mkdir(parents=True)
        self.protocol = self.assets / "JiuQuest/Runtime/CombatProtocol.cs"
        self.protocol.parent.mkdir(parents=True)
        self.protocol.write_text('public static readonly string[] MoveIds = { "armbar", "tap_out" };')
        self.source = self.root / "public/animations/bjj"
        self.source.mkdir(parents=True)
        self.files = ["manifest.json", "armbar.glb", "tap_out.glb"]
        for name in self.files:
            (self.source / name).write_bytes(name.encode())
        self.commit = "b" * 40
        self.github = self.enterContext(patch.object(guard.storage, "github_main", return_value=self.commit))
        self.published = {(self.commit, path): guard.storage.digest(path) for path in self.source.iterdir()}
        self.enterContext(patch.object(guard.storage, "published_digest",
                                      side_effect=lambda commit, path: self.published.get((commit, path))))
        self.git = self.enterContext(patch.object(guard.storage, "_git",
            side_effect=lambda command, flag, *paths: "\n".join(paths).encode()))

    def stage_files(self):
        for name in self.files:
            (self.stage / name).write_bytes((self.source / name).read_bytes())

    def test_fresh_copies_only(self):
        prior = self.stage / "tap_out.glb"
        prior.write_bytes((self.source / prior.name).read_bytes())
        snapshot = guard.preflight()
        self.stage_files()
        for path in (self.stage / "armbar.glb.meta", self.stage / "draft.glb",
                     self.root / "public/unity/StreamingAssets/Bjj/armbar.glb",
                     self.assets.parent / "Temp/PreviousWebBuild-123/StreamingAssets/Bjj/armbar.glb"):
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(b"armbar.glb")
        with patch.object(guard.storage, "_retire_verified_copy", return_value=True) as retire:
            self.assertEqual(guard.finish(snapshot), len(b"manifest.jsonarmbar.glb"))
        self.assertEqual([call.args[0] for call in retire.call_args_list],
                         [self.stage / "manifest.json", self.stage / "armbar.glb"])
        for call in retire.call_args_list:
            path, digest = call.args
            self.assertEqual(digest, self.published[self.commit, self.source / path.name])
            self.assertTrue(os.path.samestat(call.kwargs["identity"], path.stat()))

    def test_never_replace_previous_drafts_or_accept_traversal(self):
        draft = self.stage / "armbar.glb"
        draft.write_bytes(b"draft")
        with self.assertRaises(FileExistsError):
            guard.preflight()
        self.assertEqual(draft.read_bytes(), b"draft")
        self.protocol.write_text('MoveIds = { "../outside" };')
        with self.assertRaises(ValueError):
            guard.preflight()

    def test_skip_changed_staging_source_or_unpublished_input(self):
        snapshot = guard.preflight()
        self.stage_files()
        (self.stage / "armbar.glb").write_bytes(b"edited")
        (self.source / "manifest.json").write_bytes(b"edited")
        self.published.pop((self.commit, self.source / "tap_out.glb"))
        with patch.object(guard.storage, "_retire_verified_copy") as retire:
            self.assertEqual(guard.finish(snapshot), 0)
            retire.assert_not_called()

    def test_no_success_no_github_or_no_ignored_files(self):
        with patch.object(sys, "stdin", io.StringIO("")), patch.object(sys, "stdout", io.StringIO()):
            guard.main()
        self.github.assert_not_called()
        snapshot = guard.preflight()
        self.stage_files()
        with patch.object(guard.storage, "_retire_verified_copy") as retire:
            self.github.return_value = None
            self.assertEqual(guard.finish(snapshot), 0)
            self.git.assert_not_called()
            self.github.return_value = self.commit
            self.git.side_effect = None
            self.git.return_value = b""
            self.assertEqual(guard.finish(snapshot), 0)
            retire.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows exclusive file verification")
    def test_locked_and_hardlinked_files_survive(self):
        snapshot = guard.preflight()
        self.stage_files()
        os.link(self.stage / "tap_out.glb", self.root / "draft.glb")
        with (self.stage / "armbar.glb").open("rb"):
            self.assertEqual(guard.finish(snapshot), len(b"manifest.json"))
        self.assertFalse((self.stage / "manifest.json").exists())
        for name in self.files[1:]:
            self.assertEqual((self.stage / name).read_bytes(), name.encode())
        self.assertEqual(len(list(self.source.iterdir())), 3)
