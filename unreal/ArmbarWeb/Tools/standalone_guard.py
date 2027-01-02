"""Safety checks for standalone JiuQuest capture, encode and publication scripts."""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess

import render_storage as storage


def tools():
    return Path(__file__).resolve().parent


def editor_copy(folder=None):
    """Build each old standalone pass from the maintained editor, never a reused Studio."""
    source = storage.checked_dir(tools().parent)
    storage.regular(source / "Binaries/Win64/UnrealEditor-ArmbarWeb.dll")
    dest = Path(folder).absolute() if folder is not None else storage.create_job() / "Studio"
    _directory(dest.parent)
    dest.mkdir()
    storage.prepare_output(dest, dedicated=True)
    for part in ("Binaries/Win64", "Config", "Source"):
        shutil.copytree(source / part, dest / part, ignore=shutil.ignore_patterns("*.pdb"))
    shutil.copy2(source / "ArmbarWeb.uproject", dest)
    print(f"Private capture project: {dest}", flush=True)
    return dest


def _load(name):
    # Historical jobs may already have imported their own module with the same name.
    spec = importlib.util.spec_from_file_location("_current_" + name, tools() / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# A legacy launcher may already have imported its own older render_storage.
if Path(storage.__file__).resolve() != tools() / "render_storage.py":
    storage = _load("render_storage")


def _directory(folder):
    folder = Path(folder).absolute()
    if ".." in folder.parts:
        raise ValueError("Unexpected parent traversal")
    if not os.path.lexists(folder):
        _directory(folder.parent)
        folder.mkdir(exist_ok=True)
    return storage.checked_dir(folder)


def _bytes(value):
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    path = Path(value).absolute()
    storage.checked_dir(path.parent)
    storage.regular(path)
    return path.read_bytes()


def write(path, data):
    """Create a private file once. A matching retry needs no write."""
    path = Path(path).absolute()
    _directory(path.parent)
    payload = data.encode("utf-8") if isinstance(data, str) else bytes(data)
    if os.path.lexists(path):
        if _bytes(path) != payload:
            raise FileExistsError(f"Kept existing {path}. Choose a new job directory.")
        return
    with path.open("x+b") as stream:
        storage.compress_new(stream)
        stream.write(payload)


def _capture_name(raw):
    if not re.fullmatch(r"[a-z0-9-]+-(fighter|opponent)\.bgra", raw.name):
        raise ValueError(f"Unexpected capture: {raw.name}")
    return raw.stem.rsplit("-", 1)[0]


def prepare_frames(folder):
    """Older editors truncate a partial capture. Check against the actual packed take."""
    folder = storage.checked_dir(Path(folder).absolute())
    for raw in folder.glob("*.bgra"):
        slug = _capture_name(raw)
        take = folder.parents[1] / "Content/Playback" / (slug + ".take")
        storage.checked_dir(take.parent)
        storage.regular(take)
        with take.open("rb") as stream:
            header = stream.read(12)
        if len(header) != 12:
            raise ValueError(f"Incomplete take: {take}")
        magic, version, count = struct.unpack("<4sII", header)
        if (magic != b"JQAB" or version not in (1, 2) or not 2 <= count <= 4096
                or storage.regular(raw).st_size != 1280 * 720 * 4 * count):
            raise FileExistsError(f"Preserving incomplete capture: {raw}")
    storage.prepare_frames(folder)


def retain(raw):
    """Raw frames remain private even when the encoded movie has been published."""
    raw = Path(raw).absolute()
    _capture_name(raw)
    storage.checked_dir(raw.parent)
    info = storage.regular(raw)
    if info.st_size and not getattr(info, "st_file_attributes", 0) & 0x800:
        storage._compress(raw)


def _check_capture(name, spec, source):
    source = Path(source).absolute()
    _capture_name(source)
    storage.checked_dir(source.parent)
    size = spec["width"] * spec["height"] * 4 * spec["frames"]
    if source.stem != name or size <= 0 or storage.regular(source).st_size != size:
        raise ValueError(f"Capture mismatch: {source}")
    return source


def encode(name, spec, source, output_dir):
    raw = _check_capture(name, spec, source)
    folder = Path(output_dir).absolute()
    storage.prepare_output(folder)
    for extension in (".mp4", ".webp"):
        if os.path.lexists(folder / (name + extension)):
            raise FileExistsError(f"Kept previous {name + extension}")
    _load("render_studies").encode(name, spec, raw, folder)
    retain(raw)


def bake(source, spec, output):
    raw = _check_capture(Path(source).stem, spec, source)
    output = Path(output).absolute()
    storage.prepare_output(output.parent)
    if os.path.lexists(output):
        raise FileExistsError(f"Kept existing {output}")
    _load("build_study_skin_masks").bake(raw, spec, output)
    retain(raw)


def _checkout(path):
    for folder in path.parents:
        if (folder / ".git").exists():
            storage.checked_dir(folder)
            remote = subprocess.run(["git", "remote", "get-url", "origin"], cwd=folder,
                                    check=True, capture_output=True, text=True, timeout=10).stdout.strip()
            if remote.removesuffix(".git").lower() != storage.GITHUB.removesuffix(".git").lower():
                raise ValueError("Expected the JiuQuest origin")
            return folder
    raise ValueError("Expected a JiuQuest checkout")


def install(pairs):
    """Verify all replacements against GitHub before changing a single destination."""
    pairs = [(source, Path(target).absolute()) for source, target in pairs]
    if not pairs:
        return
    checkout = _checkout(pairs[0][1])
    pin_path = checkout / "src/unreal/mountedStudy.json"
    mounted = checkout / "public/assets/unreal-studies"
    if (any(p.parent == mounted and p.name.startswith("straight-armlock-mount-") for _, p in pairs)
            and not any(p == pin_path for _, p in pairs)):
        pairs.append((pins(checkout, pairs), pin_path))
    job = storage.create_job()
    stage = job / "Staged"
    stage.mkdir()
    staged = []
    print(f"Private install folder: {job}", flush=True)
    for source, target in pairs:
        relative = target.relative_to(checkout)
        if (not relative.parts or relative.parts[0] not in {"public", "src", "unreal"}
                or any(p.startswith(".") or ":" in p for p in relative.parts)
                or target.suffix.lower() in {".take", ".bgra", ".f32", ".mkv"}):
            raise ValueError(f"Unexpected publication target: {target}")
        _directory(target.parent)
        candidate = stage / relative
        data = _bytes(source)
        # Preserve the checkout's existing line endings if its pin already matches.
        if target == pin_path and os.path.lexists(target):
            current = _bytes(target)
            if current.replace(b"\r\n", b"\n") == data:
                data = current
        write(candidate, data)
        staged.append((candidate, target))
    storage.install_staged(job, checkout, staged)
    for source, target in pairs:
        if isinstance(source, _VerifiedPin) and target == pin_path:
            source.finish(checkout)


class _VerifiedPin(bytes):
    """Carry temporary verification copies through install, even for separate legacy pin calls."""

    def finish(self, checkout):
        if not self.copies:
            return
        commit = storage.github_main()
        if not commit:
            return
        for path, relative, info, expected in self.copies:
            try:
                storage.checked_dir(path.parent)
                target = checkout / relative
                storage.checked_dir(target.parent)
                if (storage.published_digest(commit, storage.ROOT / relative) == expected
                        and storage.digest(target) == expected):
                    storage._retire_verified_copy(path, expected, info)
            except (OSError, ValueError):
                continue


def pins(repo, pairs):
    """Validate staged films with the same FFprobe checks as the normal pin command."""
    repo = Path(repo).absolute()
    pending = {Path(target).absolute(): data for data, target in pairs}
    view = repo
    copies = []
    media = Path("public/assets/unreal-studies")
    mounted = [media / f"straight-armlock-mount-{side}.{ext}"
               for side in ("fighter", "opponent") for ext in ("mp4", "webp")]
    if any(repo / name in pending for name in mounted):
        view = storage.create_job()
        for name in mounted:
            path = view / name
            write(path, _bytes(pending.get(repo / name, repo / name)))
            copies.append((path, name, storage.regular(path), storage.digest(path)))
    script = ("import { mountedStudyRows } from './tools/publish_straight_arm_lock_film.mjs';"
              "process.stdout.write(JSON.stringify(mountedStudyRows(process.argv[1]), null, 2) + '\\n')")
    result = subprocess.run(["node", "--input-type=module", "-e", script, str(view)],
                            cwd=storage.ROOT, check=True, stdout=subprocess.PIPE, timeout=120)
    pin_data = _VerifiedPin(result.stdout)
    pin_data.copies = copies
    return pin_data


def pin(repo):
    install([(pins(repo, []), Path(repo) / "src/unreal/mountedStudy.json")])
