import contextlib
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import native_cleanup as cleanup


class NativeCleanupTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.project = self.root / "unreal/ArmbarWeb"
        (self.project / "Local").mkdir(parents=True)
        self.enterContext(patch.object(cleanup.storage, "ROOT", self.root))
        self.enterContext(patch.object(cleanup.storage, "PROJECT", self.project))
        self.receipt = cleanup.compiler.receipt(self.project, *cleanup.EDITOR)
        self.receipt.parent.mkdir(parents=True)
        self.fresh, self.old = list(cleanup.compiler._sources(self.project, cleanup.EDITOR))[:2]
        self.old.parent.mkdir(parents=True)
        self.old.write_bytes(b"prior output")

    def simulate_build(self):
        self.verification = self.enterContext(patch.object(cleanup, "verified_source", return_value="a" * 40))
        self.proof = self.enterContext(patch.object(cleanup.compiler, "successful_target", return_value=True))
        self.output = self.enterContext(patch.object(cleanup.compiler, "is_compiler_output", return_value=True))
        self.receipt.write_bytes(b"previous")
        build = cleanup.Build(self.project, [cleanup.EDITOR])
        time.sleep(.025)
        self.fresh.write_bytes(b"object")
        self.old.write_bytes(b"prior work even if modified during build")
        time.sleep(.025)
        self.receipt.write_bytes(b"success")
        return build

    def test_project_sources_must_match_github_without_extra_or_missing_files(self):
        for folder in ("Source", "Config"):
            (self.project / folder).mkdir()
        descriptor = self.project / "ArmbarWeb.uproject"
        descriptor.write_bytes(b"{}\r\n")
        src = self.project / "Source/test.cpp"
        src.write_bytes(b"source")
        records = []
        for path in (descriptor, src):
            data = path.read_bytes().replace(b"\r\n", b"\n")
            oid = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
            records.append(f"100644 blob {oid}\t{path.relative_to(self.root).as_posix()}\0".encode())
        def git(command, *args):
            return self.root.as_posix().encode() if command == "rev-parse" else b"".join(records)
        with patch.object(cleanup.storage, "github_main", return_value="a" * 40), \
                patch.object(cleanup.storage, "_git", side_effect=git):
            self.assertEqual(cleanup.verified_source(self.project), "a" * 40)
            extra = self.project / "Config/private.ini"
            extra.write_bytes(b"unpublished")
            self.assertIsNone(cleanup.verified_source(self.project))
            extra.unlink()
            src.write_bytes(b"edited")
            self.assertIsNone(cleanup.verified_source(self.project))
            src.unlink()
            self.assertIsNone(cleanup.verified_source(self.project))

    def test_unrelated_fast_forward_requires_both_project_and_hook_to_match(self):
        first, last = "a" * 40, "b" * 40
        hook = b"100644 blob " + b"c" * 40 + b"\ttools/prepare_output_storage.ps1\0"
        project = b"040000 tree " + b"d" * 40 + b"\tunreal/ArmbarWeb\0"
        tree = hook + project
        for new, allowed in [(tree, True), (project, False), (hook, False),
                             (tree.replace(b"c" * 40, b"e" * 40), False),
                             (tree.replace(b"d" * 40, b"e" * 40), False)]:
            with patch.object(cleanup.storage, "_git", side_effect=[b"", tree, new]) as git:
                self.assertEqual(cleanup.same_build_inputs(first, last), allowed)
                self.assertEqual(git.call_args_list[0].args, ("merge-base", "--is-ancestor", first, last))
                self.assertEqual(git.call_args_list[1].args[2], first)
                self.assertEqual(git.call_args_list[2].args[2], last)
        with patch.object(cleanup.storage, "_git", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertFalse(cleanup.same_build_inputs(first, last))
        self.assertFalse(cleanup.same_build_inputs(first, None))

    def test_unavailable_github_disables_observer(self):
        with patch.object(cleanup.storage, "github_main", return_value=None), self.assertRaises(ValueError):
            cleanup.Build(self.project, [cleanup.EDITOR])

    def test_no_retirement_after_cancellation_or_missing_proof(self):
        build = self.simulate_build()
        with patch.object(cleanup.storage, "_retire_verified_copy") as remove:
            self.assertEqual(build.finish(lambda: True), (0, 0))
            self.verification.return_value = None
            self.assertEqual(build.finish(), (0, 0))
            self.verification.return_value = "b" * 40
            self.assertEqual(build.finish(), (0, 0))
            self.verification.return_value = "a" * 40
            self.proof.return_value = False
            self.assertEqual(build.finish(), (0, 0))
            self.proof.return_value = True
            self.output.return_value = False
            self.assertEqual(build.finish(), (0, 0))
            self.output.return_value = True
            self.receipt.unlink()
            self.assertEqual(build.finish(), (0, 0))
            remove.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Native cleanup uses Windows file handles")
    def test_success_removes_only_new_files_and_rejects_a_replacement(self):
        build = self.simulate_build()
        identity = self.fresh.stat()
        digest = cleanup.storage.digest(self.fresh)
        self.assertEqual(build.finish(), (1, 6))
        self.assertFalse(self.fresh.exists())
        self.assertTrue(self.old.exists())
        self.assertTrue(self.receipt.exists())
        self.fresh.write_bytes(b"object")
        self.assertFalse(cleanup.storage._retire_verified_copy(self.fresh, digest, identity))
        self.assertTrue(self.fresh.exists())

    @unittest.skipUnless(os.name == "nt", "Real Windows process and cancellation handles")
    def test_owner_exit_failure_and_two_builds(self):
        with patch.object(cleanup, "Build") as build, contextlib.redirect_stdout(io.StringIO()):
            build.return_value.finish.return_value = (0, 0)
            for code in (1, 0):
                with subprocess.Popen([sys.executable, "-I", "-c", f"raise SystemExit({code})"]) as owner:
                    cleanup._run([cleanup.EDITOR], owner._handle)
                self.assertEqual(build.return_value.finish.call_count, int(not code))
            def overlap(cancel):
                cleanup._run([cleanup.EDITOR])
                self.assertTrue(cancel())
                return 0, 0
            build.return_value.finish.side_effect = overlap
            with patch.object(sys, "stdin", io.StringIO("success\n")):
                cleanup._run([cleanup.EDITOR])
            self.assertEqual(build.call_count, 3)
            self.assertEqual(build.return_value.finish.call_count, 2)
            with patch.object(sys, "stdin", io.StringIO("")):
                cleanup._run([cleanup.EDITOR])
            self.assertEqual(build.return_value.finish.call_count, 2)
