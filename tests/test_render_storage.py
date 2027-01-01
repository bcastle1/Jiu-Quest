"""Use private fixtures and simulated GitHub responses for every storage test."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from unreal.ArmbarWeb.Tools import render_storage as storage


MAIN = "a" * 40
FILM = "sweep-fighter.mp4"
POSTER = "sweep-fighter.webp"


def sha(data):
    return hashlib.sha256(data).digest()


class RenderStorageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="JQ-render-test-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        project = root / "unreal/ArmbarWeb"
        project.mkdir(parents=True)
        self.enterContext(patch.multiple(storage, ROOT=root, PROJECT=project))
        self.main = self.enterContext(patch.object(storage, "github_main", return_value=MAIN))
        self.published = self.enterContext(patch.object(storage, "published_digest", return_value=None))
        self.job = storage.create_job()
        self.stage = self.job / "Staged"
        self.stage.mkdir()
        self.dest = root / "public/assets/unreal-studies"
        self.dest.mkdir(parents=True)

    def test_output_compression_is_limited_to_new_or_dedicated_folders(self):
        shared = storage.ROOT / "scratch"
        shared.mkdir()
        prior = shared / "work-in-progress.take"
        prior.write_bytes(b"ongoing")
        playback = storage.PROJECT / "Content/Playback"
        playback.mkdir(parents=True)
        with patch.object(storage, "_compress") as compact:
            storage.prepare_output(shared)
            storage.prepare_output(self.dest, dedicated=True)
            storage.prepare_output(storage.ROOT / "src/new", dedicated=True)
            storage.prepare_output(storage.PROJECT, dedicated=True)
            compact.assert_not_called()
            for path, private in [(playback, True), (shared / "new-job", False)]:
                storage.prepare_output(path, dedicated=private)
                if not getattr(path.stat(), "st_file_attributes", 0) & 0x800:
                    compact.assert_called_once_with(path)
                compact.reset_mock()
            with self.assertRaises(ValueError):
                storage.prepare_output(shared / "../outside")
        self.assertEqual(prior.read_bytes(), b"ongoing")

    def test_linked_output_ancestor_is_rejected_before_creation(self):
        link = storage.ROOT / "alias"
        link.mkdir()
        # Simulate a Windows junction even where creating actual links requires elevation.
        lstat = Path.lstat
        def inspect(path):
            info = lstat(path)
            if path == link:
                return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=0x400)
            return info

        with patch.object(Path, "lstat", inspect), patch.object(storage, "_compress") as compact:
            with self.assertRaises(ValueError):
                storage.prepare_output(link / "new")
            compact.assert_not_called()
        self.assertFalse((link / "new").exists())

    @unittest.skipUnless(os.name == "nt", "Windows NTFS compression")
    def test_staging_and_private_playback_inherit_compression_without_rewriting_data(self):
        if not self.job.stat().st_file_attributes & 0x800:
            self.skipTest("Volume does not provide directory compression")
        data = b"private frames" * 65536
        playback = storage.PROJECT / "Content/Playback"
        storage.prepare_output(playback, dedicated=True)
        for path in [self.stage / "film.mp4", playback / "sample.take"]:
            path.write_bytes(data)
            self.assertTrue(path.stat().st_file_attributes & 0x800)
            self.assertEqual(sha(path.read_bytes()), sha(data))

    def test_only_verified_copies_in_this_batch_can_be_retired(self):
        old_job = storage.create_job()
        private = [
            old_job / FILM, self.stage / "other-fighter.mp4", self.job / "geometry.f32",
            self.job / "Local/Films/sweep-fighter.bgra",
        ]
        for path in private:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"saved")
        for name in (FILM, POSTER):
            (self.dest / name).write_bytes(b"saved")
        (self.stage / FILM).write_bytes(b"new film")
        (self.stage / POSTER).write_bytes(b"saved")
        self.published.return_value = sha(b"saved")
        storage.finish_render(self.job, self.dest, [FILM, POSTER])
        self.main.assert_called_once_with()
        self.published.assert_any_call(MAIN, self.dest / FILM)
        self.published.assert_any_call(MAIN, self.dest / POSTER)
        self.assertEqual((self.dest / FILM).read_bytes(), b"new film")
        self.assertEqual((self.dest / POSTER).read_bytes(), b"saved")
        for path in (self.job / "Previous" / FILM, self.stage / POSTER):
            if os.name == "nt":
                self.assertFalse(path.exists())
            else:
                self.assertEqual(path.read_bytes(), b"saved")
        for path in private:
            self.assertEqual(path.read_bytes(), b"saved")

    def test_only_recognized_github_publication_duplicates_can_be_retired(self):
        self.published.return_value = sha(b"published")
        pairs = []
        for relative in ("src/unreal/mountedStudy.json", "public/assets/study-cast/part-012345abcdef.gz.bin",
                         "src/unreal/positionStills.data.js", "public/assets/unreal-positions/standing/lead-belt.webp",
                         "src/unreal/private.json", "public/assets/study-cast/private.gz.bin",
                         "public/assets/unreal-positions/standing/draft.webp"):
            copy, original = self.stage / relative, storage.ROOT / relative
            for path in (copy, original):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"published")
            pairs.append((copy, original))
        with patch.object(storage, "_retire_verified_copy", return_value=False) as remove:
            storage.install_staged(self.job, storage.ROOT, pairs)
        self.assertEqual([call.args[0] for call in remove.call_args_list], [p[0] for p in pairs[:4]])
        self.assertTrue(all(original.read_bytes() == b"published" for _, original in pairs))

    def test_offline_identical_copies_stay_and_new_mask_is_installed(self):
        dest = self.dest.parent / "clip-face-tracks"
        dest.mkdir()
        names = ["skin-study-sweep-fighter.png", "skin-study-sweep-opponent.png"]
        for name in names:
            (self.stage / name).write_bytes(b"private")
        (dest / names[0]).write_bytes(b"private")
        self.main.return_value = None
        storage.finish_render(self.job, dest, names)
        self.published.assert_not_called()
        self.assertEqual((self.stage / names[0]).read_bytes(), b"private")
        for name in names:
            self.assertEqual((dest / name).read_bytes(), b"private")

    def test_unpublished_edit_or_unavailable_blob_blocks_entire_install(self):
        for name in (FILM, POSTER):
            (self.stage / name).write_bytes(b"new")
            (self.dest / name).write_bytes(b"old")
        (self.dest / POSTER).write_bytes(b"private edit")
        for saved in (sha(b"old"), None):
            with self.subTest(saved=saved):
                self.published.return_value = saved
                with self.assertRaises(FileExistsError):
                    storage.finish_render(self.job, self.dest, [FILM, POSTER])
                self.assertEqual((self.dest / FILM).read_bytes(), b"old")
                self.assertEqual((self.dest / POSTER).read_bytes(), b"private edit")
                for name in (FILM, POSTER):
                    self.assertEqual((self.stage / name).read_bytes(), b"new")

    def test_missing_empty_linked_or_unexpected_outputs_are_not_installed(self):
        (self.stage / FILM).write_bytes(b"new")
        for names in ([], [FILM, FILM], [FILM, "../draft.mp4"], ["sweep-fighter.bgra"], [FILM, POSTER]):
            with self.subTest(names=names), self.assertRaises((ValueError, FileNotFoundError)):
                storage.finish_render(self.job, self.dest, names)
        (self.stage / POSTER).touch()
        with self.assertRaises(ValueError):
            storage.finish_render(self.job, self.dest, [FILM, POSTER])
        alias = self.job / "private"
        alias.hardlink_to(self.stage / FILM)
        with self.assertRaises(ValueError):
            storage.finish_render(self.job, self.dest, [FILM])
        self.assertEqual(alias.read_bytes(), b"new")
        self.assertEqual((self.stage / FILM).read_bytes(), b"new")
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_failed_rename_restores_original_and_keeps_candidate(self):
        asset, staged = self.dest / FILM, self.stage / FILM
        asset.write_bytes(b"old")
        staged.write_bytes(b"new")
        self.published.return_value = sha(b"old")
        rename = Path.rename

        def fail_install(source, target):
            if source == staged:
                raise PermissionError("simulated install failure")
            return rename(source, target)

        with patch.object(Path, "rename", fail_install), self.assertRaises(PermissionError):
            storage.finish_render(self.job, self.dest, [FILM])
        self.assertEqual(asset.read_bytes(), b"old")
        self.assertEqual(staged.read_bytes(), b"new")

    @unittest.skipUnless(os.name == "nt", "Windows handle semantics")
    def test_verified_file_cannot_be_swapped_during_hashing(self):
        path = self.stage / FILM
        path.write_bytes(b"saved")
        file_digest = hashlib.file_digest

        def verify_lock(stream, algorithm):
            result = file_digest(stream, algorithm)
            with self.assertRaises(PermissionError):
                path.rename(self.job / "moved")
            return result

        with patch.object(hashlib, "file_digest", side_effect=verify_lock) as check:
            self.assertTrue(storage._retire_verified_copy(path, sha(b"saved")))
        check.assert_called_once()
        self.assertFalse(path.exists())

    @unittest.skipUnless(os.name == "nt", "Windows handle semantics")
    def test_locked_and_edited_copies_survive(self):
        path = self.stage / FILM
        path.write_bytes(b"saved")
        with path.open("rb"):
            self.assertFalse(storage._retire_verified_copy(path, sha(b"saved")))
        path.write_bytes(b"edits")
        self.assertFalse(storage._retire_verified_copy(path, sha(b"saved")))
        self.assertEqual(path.read_bytes(), b"edits")

    @unittest.skipUnless(os.name == "nt", "NTFS streams")
    def test_private_alternate_stream_survives(self):
        path = self.stage / FILM
        path.write_bytes(b"saved")
        notes = Path(str(path) + ":draft")
        notes.write_bytes(b"unpublished")
        self.assertFalse(storage._retire_verified_copy(path, sha(b"saved")))
        self.assertEqual(notes.read_bytes(), b"unpublished")


class GitHubEvidenceTests(unittest.TestCase):
    def test_only_the_configured_github_main_is_accepted(self):
        url = storage.GITHUB.encode() + b"\n"
        main = MAIN.encode() + b"\trefs/heads/main\n"
        for response, expected in (([url, main], MAIN), ([b"file:///other"], None),
                                   ([url, main.replace(b"main", b"draft")], None),
                                   ([subprocess.TimeoutExpired("git", 30)], None)):
            with self.subTest(response=response), patch.object(storage, "_git", side_effect=response):
                self.assertEqual(storage.github_main(), expected)

    def test_missing_blobs_and_lfs_pointers_never_prove_publication(self):
        relative = "public/assets/unreal-studies/" + FILM
        asset = storage.ROOT / relative
        entry = f"100644 blob {'b'*40}\t{relative}\0".encode()
        for invalid in (b"", entry.replace(b"100644", b"120000"), entry + entry):
            with patch.object(storage, "_git", return_value=invalid):
                self.assertIsNone(storage.published_digest(MAIN, asset))
        for blob, expected in ((b"saved", sha(b"saved")), (b"", None),
                               (b"version https://git-lfs.github.com/spec/v1\n", None)):
            with self.subTest(blob=blob), patch.object(storage, "_git", side_effect=[entry, blob]) as git:
                self.assertEqual(storage.published_digest(MAIN, asset), expected)
                git.assert_any_call("ls-tree", "-z", MAIN, "--", relative)
                git.assert_called_with("cat-file", "blob", "b"*40)


if __name__ == "__main__":
    unittest.main()
