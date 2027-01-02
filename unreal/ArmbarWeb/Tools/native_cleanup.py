"""Reclaim newly built ArmbarWeb compiler scratch only after a successful build."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import compiler_outputs as compiler
import render_storage as storage

EDITOR = ("ArmbarWebEditor", "Win64", "Development")
WEB = ("ArmbarWeb", "Wasm", "Shipping")


def _inputs(project):
    """Fixed project sources only. Reject extra, missing, linked or edited inputs."""
    yield project / "ArmbarWeb.uproject"
    folders = [project / "Source", project / "Config"]
    while folders:
        for entry in storage.checked_dir(folders.pop()).iterdir():
            if entry.is_dir():
                folders.append(entry)
            else:
                yield entry


def verified_source(project):
    commit = storage.github_main()
    if not commit or storage._git("rev-parse", "--show-toplevel").strip().decode().replace("\\", "/").casefold() != storage.ROOT.as_posix().casefold():
        return None
    prefix = project.relative_to(storage.ROOT).as_posix() + "/"
    records = storage._git("ls-tree", "-rz", commit, "--", prefix + "Source", prefix + "Config",
                           prefix + "ArmbarWeb.uproject")
    expected = {}
    for line in records.split(b"\0"):
        if not line:
            continue
        meta, name = line.split(b"\t", 1)
        mode, kind, oid = meta.split()
        if mode != b"100644" or kind != b"blob":
            return None
        expected[name.decode()] = oid
    for path in _inputs(project):
        storage.checked_dir(path.parent)
        if not 0 < storage.regular(path).st_size < 16 * 1024**2:
            return None
        data = path.read_bytes()
        # Git for Windows can check out LF blobs with CRLF line endings.
        def blob(raw):
            return hashlib.sha1(b"blob %d\0" % len(raw) + raw).hexdigest().encode()
        oid = expected.pop(path.relative_to(storage.ROOT).as_posix(), None)
        if oid not in (blob(data), blob(data.replace(b"\r\n", b"\n"))):
            return None
    return commit if not expected else None


def same_build_inputs(before, after):
    """Permit unrelated fast-forwards only after both GitHub tips have been verified."""
    if not before or not after:
        return False
    if before == after:
        return True
    try:
        storage._git("merge-base", "--is-ancestor", before, after)
        # Compare the entire project tree (including the packaging and cleanup
        # scripts) and its separate prebuild hook. Missing objects stop cleanup.
        def inputs(commit):
            return storage._git("ls-tree", "-z", commit, "--", "unreal/ArmbarWeb",
                                "tools/prepare_output_storage.ps1")
        baseline = inputs(before)
        return baseline.count(b"\0") == 2 and baseline == inputs(after)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def _receipt(path):
    if not os.path.lexists(path):
        return None
    storage.checked_dir(path.parent)
    st = storage.regular(path)
    return st.st_ino, st.st_mtime_ns, st.st_size


class Build:
    """Keep the baseline in memory. Never consume a path list from an old run."""

    def __init__(self, project, targets):
        self.project = storage.checked_dir(project)
        self.commit = verified_source(project)
        if not self.commit:
            raise ValueError("Unverified project")
        self.receipts = {}
        self.existing = set()
        for key in targets:
            receipt = compiler.receipt(project, *key)
            if not receipt:
                raise ValueError("Unsupported target")
            self.receipts[key] = _receipt(receipt)
            self.existing.update(compiler.candidates(project, *key))
        self.start = time.time_ns()

    def finish(self, canceled=lambda: False):
        end = time.time_ns()
        if canceled() or not same_build_inputs(self.commit, verified_source(self.project)):
            return 0, 0
        plan = []
        for key, previous in self.receipts.items():
            receipt = compiler.receipt(self.project, *key)
            done = _receipt(receipt)
            if (not done or done == previous or not self.start <= done[1] <= end
                    or not compiler.successful_target(self.project, *key)):
                continue
            for path in compiler.candidates(self.project, *key):
                if path in self.existing or not compiler.is_compiler_output(self.project, path, *key):
                    continue
                info = storage.regular(path)
                created = getattr(info, "st_birthtime_ns", info.st_ctime_ns)
                if self.start <= created <= info.st_mtime_ns <= done[1]:
                    plan.append((path, info, storage.digest(path), receipt, done))
        count = size = 0
        for path, info, digest, receipt, done in plan:
            if canceled() or _receipt(receipt) != done:
                break
            try:
                if storage._retire_verified_copy(path, digest, identity=info):
                    count += 1
                    size += info.st_size
            except (OSError, ValueError):
                continue
        return count, size


def _run(targets, owner=None):
    import _winapi
    import ctypes
    from ctypes import wintypes as wt

    # If another build starts in this checkout, both observers leave scratch intact.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    event = kernel.CreateEventW
    event.argtypes = [wt.LPVOID, wt.BOOL, wt.BOOL, wt.LPCWSTR]
    event.restype = wt.HANDLE
    name = hashlib.sha256(str(storage.PROJECT).casefold().encode()).hexdigest()
    ctypes.set_last_error(0)
    cancel = event(None, True, False, "Local\\JQ-Build-" + name)
    if not cancel:
        return
    try:
        if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
            kernel.SetEvent(wt.HANDLE(cancel))
            return
        build = Build(storage.PROJECT, targets)
        local = storage.checked_dir(storage.PROJECT / "Local")
        with tempfile.NamedTemporaryFile("w", prefix="BuildCleanup-", suffix=".log",
                                         dir=local, delete=False) as log:
            print("Ready " + str(log.name), flush=True)
            if owner is not None:
                success = (_winapi.WaitForSingleObject(owner, 7200000) == 0
                           and _winapi.GetExitCodeProcess(owner) == 0)
            else:
                # The packaging wrapper signals only after its last validation.
                success = sys.stdin.readline() == "success\n"
            if not success:
                print("Build failed or stopped. Preserved all files.", file=log)
                return
            try:
                count, size = build.finish(lambda: _winapi.WaitForSingleObject(cancel, 0) != 258)
            except (OSError, ValueError, subprocess.SubprocessError):
                print("Could not verify build outputs. Unverified files retained.", file=log)
                return
            print(f"GitHub {build.commit}. Removed {count} compiler files ({size:,} logical bytes).", file=log)
    finally:
        _winapi.CloseHandle(cancel)


def _observe(pid, target):
    """Pass an OS process handle, never a reusable PID or a saved deletion plan."""
    import _winapi
    handle = _winapi.OpenProcess(0x101000, True, pid)  # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
    try:
        startup = subprocess.STARTUPINFO()
        startup.lpAttributeList = {"handle_list": [handle]}
        child = subprocess.Popen([sys.executable, "-I", "-B", __file__, "wait", str(handle), *target],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 startupinfo=startup, creationflags=subprocess.CREATE_NO_WINDOW, text=True)
        # Hold the prebuild step only until the baseline is captured.
        with child.stdout:
            print(child.stdout.readline().strip() or "Cleanup unavailable. Keeping build files.")
    finally:
        _winapi.CloseHandle(handle)


if __name__ == "__main__" and os.name == "nt":
    try:
        if sys.argv[1:] == ["package"]:
            _run((EDITOR, WEB))
        elif len(sys.argv) == 6 and tuple(sys.argv[3:]) in (EDITOR, WEB):
            if sys.argv[1] == "observe":
                _observe(int(sys.argv[2]), tuple(sys.argv[3:]))
            elif sys.argv[1] == "wait":
                _run((tuple(sys.argv[3:]),), int(sys.argv[2]))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Cleanup skipped ({type(error).__name__}). Keeping build files.", file=sys.stderr)
