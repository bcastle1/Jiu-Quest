"""Guard Unity's fixed, ignored Bjj staging area for one successful preview build."""

import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import render_storage as storage


def _clips(assets):
    # Match the actual File.Copy inputs in CombatPreviewBuild.StageAuthoredAssets.
    protocol = assets / "JiuQuest/Runtime/CombatProtocol.cs"
    storage.checked_dir(protocol.parent)
    storage.regular(protocol)
    match = re.search(r'\bMoveIds\s*=\s*\{([^{}]+)\}\s*;', protocol.read_text(encoding="utf-8-sig"))
    if not match or not re.fullmatch(r'\s*"[a-z0-9_]+"(?:\s*,\s*"[a-z0-9_]+")*\s*,?\s*', match[1]):
        raise ValueError("Unrecognized Unity move inventory")
    return ["manifest.json", *(move + ".glb" for move in re.findall(r'"([a-z0-9_]+)"', match[1]))]


def preflight():
    assets = storage.checked_dir(storage.ROOT / "unity/JiuQuestCombat/Assets")
    source = storage.checked_dir(storage.ROOT / "public/animations/bjj")
    staging = assets / "StreamingAssets/Bjj"
    for folder in (staging.parent, staging):
        folder.mkdir(exist_ok=True)
        storage.checked_dir(folder)
    fresh = {}
    for name in _clips(assets):
        original = storage.digest(source / name)
        copy = staging / name
        try:
            storage.regular(copy)
        except FileNotFoundError:
            fresh[name] = original
            continue
        # Unity uses overwrite=true. Never let it replace a different staged draft.
        if storage.digest(copy) != original:
            raise FileExistsError(f"Preserving changed Unity staging file {name}. Review it before rebuilding.")
    return staging.stat(), fresh


def finish(snapshot):
    directory, fresh = snapshot
    staging = storage.ROOT / "unity/JiuQuestCombat/Assets/StreamingAssets/Bjj"
    source = storage.ROOT / "public/animations/bjj"
    if not fresh or not os.path.samestat(directory, storage.checked_dir(staging).stat()):
        return 0
    commit = storage.github_main()
    if not commit:
        return 0
    paths = [(staging / name).relative_to(storage.ROOT).as_posix() for name in fresh]
    ignored = set(storage._git("check-ignore", "--", *paths).decode().splitlines())
    removed = 0
    for name, relative in zip(fresh, paths):
        if relative not in ignored:
            continue
        try:
            storage.checked_dir(staging)
            copy = staging / name
            identity = storage.regular(copy)
            original = source / name
            digest = fresh[name]
            if storage.published_digest(commit, original) != digest:
                continue
            storage.checked_dir(source)
            if (os.path.samestat(directory, storage.checked_dir(staging).stat())
                    and storage.digest(original) == digest and storage.digest(copy) == digest
                    and storage._retire_verified_copy(copy, digest, identity=identity)):
                removed += identity.st_size
        except (OSError, ValueError):
            continue
    return removed


def main():
    # Keep the baseline in this process. A failed build closes stdin without committing.
    snapshot = preflight()
    print("ready", flush=True)
    if sys.stdin.readline().strip() != "verified":
        return
    try:
        print(f"Removed {finish(snapshot):,} bytes of GitHub-backed Unity staging copies.")
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Skipped Unity staging cleanup. Verification unavailable.")


if __name__ == "__main__":
    main()
