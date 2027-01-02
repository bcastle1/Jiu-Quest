"""Private render storage. Compress new outputs and reclaim only GitHub-backed copies."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT.parents[1]
GITHUB = "https://github.com/bcastle1/Jiu-Quest.git"
OUTPUTS = {
    "unreal-studies": re.compile(r"[a-z0-9-]+-(fighter|opponent)\.(mp4|webp)"),
    "clip-face-tracks": re.compile(r"skin-study-[a-z0-9-]+-(fighter|opponent)\.png"),
}


def checked_dir(path: Path) -> Path:
    """Reject links and Windows junctions anywhere in a render path."""
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Expected an absolute render path: {path}")
    for part in reversed((path, *path.parents)):
        info = part.lstat()
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ValueError(f"Unsafe render directory: {part}")
    return path


def regular(path: Path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & 0x400):
        raise ValueError(f"Not a private regular file: {path}")
    return info


def create_job() -> Path:
    local = checked_dir(PROJECT) / "Local"
    local.mkdir(exist_ok=True)
    job = Path(tempfile.mkdtemp(dir=checked_dir(local), prefix="Render-"))
    prepare_output(job, dedicated=True)
    return job


def _compress(path: Path):
    if os.name != "nt":
        return
    try:
        # No recursion. On a directory this sets inheritance for new files.
        root = os.environ["SystemRoot"]
        if not re.fullmatch(r"[a-z]:\\Windows", root, re.I):
            raise OSError("Unexpected Windows system path")
        tool = Path(root) / "System32" / "compact.exe"
        subprocess.run([str(tool), "/C", "/Q", str(path)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    except (OSError, KeyError, subprocess.SubprocessError) as error:
        print(f"Compression unavailable. Keeping {path} ({type(error).__name__}).", flush=True)


def prepare_output(folder: Path, *, dedicated=False):
    """Compress future writes in a dedicated output directory or a fresh staging folder."""
    folder = folder.absolute()
    if ".." in folder.parts:
        raise ValueError("Unexpected parent traversal")
    # Validate the existing ancestor before creating any missing output directories.
    parent = folder
    while not os.path.lexists(parent) and parent != parent.parent:
        parent = parent.parent
    checked_dir(parent)
    if parent != folder:
        try:
            folder.mkdir(parents=True)
            dedicated = True
        except FileExistsError:
            pass
        checked_dir(folder)
    if not dedicated:  # A custom --output may point to a shared directory.
        return
    if (folder == folder.parent or folder in (Path.home(), ROOT, PROJECT)
            or any(part.lower() in {".git", "src", "public"} for part in folder.parts)
            or (os.name == "nt" and not re.fullmatch(r"[a-z]:", folder.drive, re.I))):
        return
    if not getattr(folder.stat(), "st_file_attributes", 0) & 0x800:
        _compress(folder)


def compress_new(stream):
    """Set NTFS compression on the exact new file before its first write."""
    if os.name != "nt" or "x" not in stream.mode:
        return
    import ctypes
    from ctypes import wintypes
    import msvcrt

    try:
        path = Path(stream.name).absolute()
        checked_dir(path.parent)
        info = regular(path)
        actual = os.fstat(stream.fileno())
        if (not os.path.samestat(info, actual) or actual.st_nlink != 1 or actual.st_size
                or info.st_file_attributes & 0x800):
            return
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        control = kernel.DeviceIoControl
        control.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD,
                            wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        control.restype = wintypes.BOOL
        enable, returned = wintypes.WORD(1), wintypes.DWORD()
        # FSCTL_SET_COMPRESSION, COMPRESSION_FORMAT_DEFAULT. Never reopen by path.
        if not control(msvcrt.get_osfhandle(stream.fileno()), 0x9C040, ctypes.byref(enable),
                       ctypes.sizeof(enable), None, 0, ctypes.byref(returned), None):
            raise ctypes.WinError(ctypes.get_last_error())
    except (OSError, ValueError) as error:
        print(f"Compression unavailable for new output ({type(error).__name__}).", flush=True)


def prepare_frames(folder: Path):
    if folder.name != "Films" or folder.parent.name != "Local":
        raise ValueError("Expected a Local/Films capture folder")
    prepare_output(checked_dir(folder), dedicated=True)


def compact_capture(source: Path, size: int):
    """Also cover standalone callers of encode() and bake() using older editors."""
    if os.name != "nt" or source.parts[-3:-1] != ("Local", "Films"):
        return
    if not re.fullmatch(r"[a-z0-9-]+-(fighter|opponent)\.bgra", source.name):
        return
    try:
        checked_dir(source.parent)
        info = regular(source)
        if info.st_size == size and not info.st_file_attributes & 0x800:
            _compress(source)
    except (OSError, ValueError):
        print(f"Skipped compression of {source.name}", flush=True)


def _git(*args: str) -> bytes:
    return subprocess.run(
        ["git", "--no-replace-objects", *args], cwd=ROOT, check=True,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never",
             "GIT_NO_LAZY_FETCH": "1"},
        capture_output=True, timeout=30,
    ).stdout


def github_main() -> str | None:
    """Only trust a live GitHub main tip with local objects available for verification."""
    try:
        if _git("ls-remote", "--get-url", GITHUB).strip() != GITHUB.encode():
            return None
        line = _git("-c", "http.followRedirects=false", "ls-remote", "--exit-code",
                    "--refs", GITHUB, "refs/heads/main")
        match = re.fullmatch(rb"([0-9a-f]{40})\trefs/heads/main\n?", line)
        if match:
            return match[1].decode("ascii")
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def published_blob(commit: str, asset: Path) -> bytes | None:
    """Read the exact regular Git blob for a path at a verified GitHub commit."""
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        return None
    try:
        relative = asset.relative_to(ROOT).as_posix()
        entry = _git("ls-tree", "-z", commit, "--", relative)
        mode, _, path = entry.partition(b"\t")
        match = re.fullmatch(rb"100(?:644|755) blob ([0-9a-f]{40})", mode)
        if not match or path != relative.encode() + b"\0":
            return None
        blob = _git("cat-file", "blob", match[1].decode("ascii"))
        if blob and not blob.startswith(b"version https://git-lfs.github.com/spec/"):
            return blob
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None


def published_digest(commit: str, asset: Path) -> bytes | None:
    blob = published_blob(commit, asset)
    return hashlib.sha256(blob).digest() if blob else None


def digest(path: Path) -> bytes:
    regular(path)
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def _retire_verified_copy(path: Path, expected: bytes, identity=None) -> bool:
    """On Windows, verify and dispose the same exclusively held file, never a replacement."""
    if os.name != "nt":
        return False
    import ctypes
    from ctypes import wintypes
    import msvcrt

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    dispose = kernel.SetFileInformationByHandle
    dispose.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
    dispose.restype = wintypes.BOOL
    query = kernel.GetFileInformationByHandleEx
    query.argtypes = dispose.argtypes
    query.restype = wintypes.BOOL
    checked_dir(path.parent)
    info = regular(path)
    # Do not touch cloud placeholders, encrypted, sparse, hidden or read-only files.
    if (info.st_file_attributes & 0x445607 or not re.fullmatch(r"[a-z]:", path.drive, re.I)
            or ":" in path.name or (identity is not None and (
                not os.path.samestat(info, identity) or info.st_size != identity.st_size
                or info.st_mtime_ns != identity.st_mtime_ns))):
        return False
    final_name = kernel.GetFinalPathNameByHandleW
    final_name.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    final_name.restype = wintypes.DWORD
    # GENERIC_READ | DELETE, no sharing, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT.
    handle = create(str(path), 0x80010000, 0, None, 3, 0x00200000, None)
    if handle == wintypes.HANDLE(-1).value:
        return False
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        kernel.CloseHandle(wintypes.HANDLE(handle))
        return False
    with os.fdopen(fd, "rb") as stream:
        actual = os.fstat(fd)
        name = ctypes.create_unicode_buffer(32768)
        if (not final_name(handle, name, len(name), 0)
                or name.value.casefold() != ("\\\\?\\" + str(path)).casefold()):
            return False
        # FileStreamInfo. A Git blob cannot vouch for alternate NTFS data streams.
        streams = ctypes.create_string_buffer(128)
        if (not query(handle, 7, streams, len(streams)) or streams.raw[:4] != bytes(4)
                or streams.raw[24:38] != "::$DATA".encode("utf-16-le")):
            return False
        if (not os.path.samestat(info, actual) or actual.st_nlink != 1
                or actual.st_size != info.st_size or actual.st_mtime_ns != info.st_mtime_ns
                or not stat.S_ISREG(actual.st_mode)
                or hashlib.file_digest(stream, "sha256").digest() != expected):
            return False
        if os.fstat(fd).st_nlink != 1:
            return False
        remove = wintypes.BOOLEAN(1)
        return bool(dispose(handle, 4, ctypes.byref(remove), ctypes.sizeof(remove)))  # FileDispositionInfo


def finish_render(job: Path, destination: Path, names: list[str]):
    """Install one complete batch. Never remove raw captures or scan older jobs."""
    if job.parent != PROJECT / "Local" or not re.fullmatch(r"Render-[a-z0-9_]+", job.name):
        raise ValueError("Expected a private render job")
    stage = checked_dir(job / "Staged")
    pattern = OUTPUTS.get(destination.name)
    if not pattern or destination.parent != ROOT / "public/assets":
        raise ValueError("Unexpected render destination")
    if not names or len(set(names)) != len(names) or not all(pattern.fullmatch(n) for n in names):
        raise ValueError("Invalid render asset list")
    checked_dir(destination)
    install_staged(job, ROOT, [(stage / name, destination / name) for name in names])


def install_staged(job: Path, checkout: Path, pairs: list[tuple[Path, Path]]):
    """Check every destination before installing. Only retire current-job publication copies."""
    if job.parent != PROJECT / "Local" or not re.fullmatch(r"Render-[a-z0-9_]+", job.name):
        raise ValueError("Expected a private render job")
    stage = checked_dir(job / "Staged")
    checked_dir(checkout)
    if not pairs or len(set(p for p, _ in pairs)) != len(pairs) or len(set(a for _, a in pairs)) != len(pairs):
        raise ValueError("Missing or repeated render paths")
    commit = github_main()
    # Stop before the first install if even one local edit would be replaced.
    plan = []
    for candidate, asset in pairs:
        checked_dir(candidate.parent)
        checked_dir(asset.parent)
        relative = asset.relative_to(checkout)
        if not candidate.is_relative_to(stage) or candidate.name != asset.name:
            raise ValueError("Unexpected staging path")
        if not regular(candidate).st_size:
            raise ValueError(f"Empty output: {asset.name}")
        pattern = OUTPUTS.get(asset.parent.name)
        media = ((relative.parent.parent == Path("public/assets") and pattern
                  and pattern.fullmatch(asset.name))
                 or relative.as_posix() == "src/unreal/mountedStudy.json"
                 or relative.as_posix() == "src/unreal/positionStills.data.js"
                 or re.fullmatch(r"public/assets/unreal-positions/[a-z0-9-]+/"
                                 r"(?:base|(?:lead|other)-(?:gi|jacket|pants|belt))\.webp", relative.as_posix())
                 or (relative.parent.as_posix() == "public/assets/study-cast"
                     and re.fullmatch(r"[a-z0-9-]+-[0-9a-f]{12}\.gz\.bin", asset.name)))
        if not os.path.lexists(asset):
            plan.append((candidate, asset, None, False, False))
            continue
        old = digest(asset)
        same = digest(candidate) == old
        saved = commit and published_digest(commit, ROOT / relative)
        if not same and old != saved:
            raise FileExistsError(f"Kept existing {asset}. GitHub could not verify it. New render: {stage}")
        plan.append((candidate, asset, old if old == saved else None, same, media))

    previous = job / "Previous"
    previous.mkdir()
    copies = []
    for candidate, asset, saved, same, media in plan:
        if same:
            if media:
                copies.append((candidate, saved, regular(candidate)))
            continue
        backup = previous / candidate.relative_to(stage)
        if saved:
            backup.parent.mkdir(parents=True, exist_ok=True)
            checked_dir(backup.parent)
            if digest(asset) != saved:
                raise FileExistsError(f"Local changes in {asset}")
            asset.rename(backup)
        try:
            # These renderers run on Windows, where rename refuses an existing destination.
            if os.path.lexists(asset):
                raise FileExistsError(asset)
            candidate.rename(asset)
        except OSError:
            if saved and not os.path.lexists(asset):
                backup.rename(asset)
            raise
        if saved and media:
            copies.append((backup, saved, regular(backup)))

    reclaimed = 0
    for path, saved, identity in copies:
        if not saved:
            continue
        try:
            checked_dir(path.parent)
            if _retire_verified_copy(path, saved, identity):
                reclaimed += identity.st_size
        except (OSError, ValueError):
            pass  # A locked or changed file stays in the job folder.
    print(f"Removed {reclaimed:,} bytes of GitHub-backed render copies. Private files: {job}",
          flush=True)
