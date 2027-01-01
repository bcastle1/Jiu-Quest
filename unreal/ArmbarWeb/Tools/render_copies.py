"""Only retire disposable inputs captured before a successful one-shot render."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import zlib

if __name__ == "__main__":  # The Node launcher uses isolated Python.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_storage as storage

PLAYBACK = Path("Content/Playback")
MAX_BYTES = 16 * 1024 * 1024
SOURCE = {
    Path("Config"): r"Default(?:Game|Engine|Input)\.ini",
    Path("Source"): r"ArmbarWeb(?:Editor)?\.Target\.cs",
    Path("Source/ArmbarWeb"): r"[a-zA-Z0-9.]+\.(?:h|cpp|inl|Build\.cs)",
    PLAYBACK: r"[a-z0-9-]+\.take",
    PLAYBACK / "Wardrobe": r"[a-z0-9-]+\.part",
}


def _candidates(project):
    yield Path("ArmbarWeb.uproject")
    for folder, pattern in SOURCE.items():
        path = project / folder
        if path.exists():
            for item in storage.checked_dir(path).iterdir():
                if re.fullmatch(pattern, item.name):
                    yield folder / item.name


def mask_snapshot(project):
    if project.parent != storage.PROJECT / "Local" or not re.fullmatch(r"Render-[a-z0-9_]+", project.name):
        return {}
    return _snapshot(project)


def _snapshot(project):
    """In-memory snapshot of copies only. Never register a reusable editor or past job."""
    try:
        storage.checked_dir(project)
        if project == storage.PROJECT or (project / "Tools").exists() or (project / ".git").exists():
            return {}
        copies = {}
        for relative in _candidates(project):
            path = project / relative
            if not path.exists():
                continue
            info = storage.regular(path)
            if 0 < info.st_size <= MAX_BYTES:
                copies[path] = (relative, info, storage.digest(path))
        return copies
    except (OSError, ValueError):
        return {}


def _published(commit, relative, manifest, size):
    if not relative.is_relative_to(PLAYBACK):
        original = storage.PROJECT / relative
        storage.checked_dir(original.parent)
        expected = storage.published_digest(commit, original)
        return expected if expected and storage.digest(original) == expected else None

    # Match the exact compressed blob, including its pinned name, before unpacking.
    key = ("take-" if relative.suffix == ".take" else "") + relative.stem
    name = manifest.get(key)
    if not isinstance(name, str) or not re.fullmatch(re.escape(key) + r"-[0-9a-f]{12}\.gz\.bin", name):
        return None
    original = storage.ROOT / "public/assets/study-cast" / name
    storage.checked_dir(original.parent)
    if storage.regular(original).st_size > MAX_BYTES:
        return None
    packed = storage.published_blob(commit, original)
    if not packed or len(packed) > MAX_BYTES:
        return None
    packed_hash = hashlib.sha256(packed).digest()
    if storage.digest(original) != packed_hash or name != f"{key}-{packed_hash.hex()[:12]}.gz.bin":
        return None
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    data = decoder.decompress(packed, size + 1)
    if len(data) != size or not decoder.eof or decoder.unused_data:
        return None
    return hashlib.sha256(data).digest()


def finish(copies):
    """Called after successful capture, encode and install, never from a finally block."""
    if not copies:
        return
    count = reclaimed = 0
    try:
        commit = storage.github_main()
        if not commit:
            return
        blob = storage.published_blob(commit, storage.ROOT / "src/unreal/studyAssets.json")
        if not blob or len(blob) > 512 * 1024:
            return
        manifest = json.loads(blob)
        if not isinstance(manifest, dict):
            return
        for path, (relative, info, original_hash) in copies.items():
            try:
                storage.checked_dir(path.parent)
                expected = _published(commit, relative, manifest, info.st_size)
                if original_hash == expected and storage._retire_verified_copy(path, expected, info):
                    count += 1
                    reclaimed += info.st_size
            except (OSError, ValueError, zlib.error):
                continue
    except (OSError, ValueError, RecursionError):
        return
    print(f"Retired {count} verified render input copies ({reclaimed:,} logical bytes).", flush=True)


def _shaved(output, commands):
    # A single pipe spans the render. EOF, failure or a pre-existing project keeps everything.
    project = storage.checked_dir(output) / "ArmbarWeb"
    if os.path.lexists(project):
        return
    print("ready", flush=True)
    if commands.readline() != "snapshot\n":
        return
    copies = _snapshot(project)
    print("captured", flush=True)
    if commands.readline() == "success\n":
        finish(copies)


if __name__ == "__main__" and len(sys.argv) == 1 and not sys.stdin.isatty():
    _shaved(Path.cwd(), sys.stdin)
