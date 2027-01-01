"""Retire verified Windows web build duplicates. Never remove the active site."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import render_storage as storage


def git_hash(data):
    blob = hashlib.sha1(b"blob %d\0" % len(data))
    blob.update(data)
    return blob.hexdigest()


def unity_release(commit, blobs):
    """The tracked descriptor and actual tracked player must agree with this checkout."""
    folder = storage.checked_dir(storage.ROOT / "releases/unity")
    descriptor = folder / "release.json"
    archive = folder / "player.bundle.gz"
    storage.regular(descriptor)
    approved = storage.published_blob(commit, descriptor)
    if not approved or descriptor.read_bytes().replace(b"\r\n", b"\n") != approved.replace(b"\r\n", b"\n"):
        raise ValueError("Unverified Unity descriptor")
    release = json.loads(approved)
    bundle = storage.published_blob(commit, archive)
    if (release["format"] != 1 or release["player"] != archive.name or not bundle
            or len(bundle) != release["bytes"] or hashlib.sha256(bundle).hexdigest() != release["sha256"]
            or storage.digest(archive).hex() != release["sha256"]):
        raise ValueError("Unverified Unity bundle")
    approved_files = {}
    for field, prefix, pattern in (
        ("files", "", r"Build/[a-zA-Z0-9_.-]+\.(?:loader\.js|unityweb)|build-(?:manifest|privacy-check|source)\.json"),
        ("clips", "StreamingAssets/Bjj/", r"[a-z_]+\.glb|manifest\.json"),
    ):
        for row in release[field]:
            name = prefix + row["path"]
            if (not re.fullmatch(pattern, row["path"]) or name in approved_files
                    or not re.fullmatch(r"[a-f0-9]{64}", row["sha256"]) or row["bytes"] <= 0):
                raise ValueError("Invalid Unity inventory")
            if field == "clips":
                # Clips are restored from public assets, not the compressed player.
                source = "animations/bjj/" + row["path"]
                clip = storage.ROOT / "public" / source
                storage.checked_dir(clip.parent)
                storage.regular(clip)
                data = clip.read_bytes()
                if row["path"] == "manifest.json":
                    data = data.replace(b"\r\n", b"\n")
                if git_hash(data) != blobs.get(source) or hashlib.sha256(data).hexdigest() != row["sha256"]:
                    raise ValueError("Unverified Unity clip")
            approved_files[name] = (row["bytes"], bytes.fromhex(row["sha256"]))
    if len(release["files"]) != 7 or len(release["clips"]) != 17:
        raise ValueError("Incomplete Unity inventory")
    return approved_files


def matching(path, expected):
    storage.checked_dir(path.parent)
    identity = storage.regular(path)
    if identity.st_size != expected[0] or storage.digest(path) != expected[1]:
        raise ValueError("Build output changed")
    return identity


def retire(path, digest, identity):
    try:
        if storage._retire_verified_copy(path, digest, identity=identity):
            return identity.st_size
    except (OSError, ValueError):
        pass  # In-use or changed files stay put.
    return 0


def restored(files, approved):
    """Only a full receipt for a freshly restored player can authorize retirement."""
    if len(files) != len(approved) or {row["path"] for row in files} != set(approved):
        raise ValueError("Incomplete restore receipt")
    plan = []
    for row in files:
        name = row["path"]
        path = storage.ROOT / "public/unity" / name
        expected = approved[name]
        identity = matching(path, expected)
        # Node exposes the low 32 bits of the Windows volume serial number.
        if (row["dev"] != str(identity.st_dev & 0xffffffff) or row["ino"] != str(identity.st_ino)
                or row["mtimeNs"] != str(identity.st_mtime_ns) or row["size"] != identity.st_size
                or row["sha256"] != expected[1].hex()):
            raise ValueError("Restored file replaced")
        matching(storage.ROOT / "dist/unity" / name, expected)
        plan.append((path, expected[1], identity))
    return sum(retire(*item) for item in plan)


def public_blobs(commit):
    # Use one Git tree read for all 12,000+ public assets. Exclude links, submodules and unsafe paths.
    tree = storage._git("ls-tree", "-r", "-z", commit, "--", "public")
    for entry in tree.split(b"\0"):
        match = re.fullmatch(rb"100(?:644|755) blob ([a-f0-9]{40})\tpublic/([a-zA-Z0-9./_-]+)", entry)
        if not match:
            continue
        name = match[2].decode()
        if any(not part or part.startswith(".") or part.endswith(".") for part in name.split("/")):
            continue
        yield name, match[1].decode()


def previous(backup, blobs, approved):
    if not re.fullmatch(r"tmp/previous-vite-[a-zA-Z0-9]{6}/dist", backup):
        raise ValueError("Unexpected backup path")
    old = storage.checked_dir(storage.ROOT / backup)
    site = storage.checked_dir(storage.ROOT / "dist")
    storage.regular(site / "index.html")
    freed = 0
    # Only visit paths from the pinned release and GitHub tree. Extra files remain untouched.
    for name, expected in approved.items():
        try:
            src = old / "unity" / name
            info = matching(src, expected)
            matching(site / "unity" / name, expected)
            freed += retire(src, expected[1], info)
        except (OSError, ValueError):
            continue
    for name, blob_id in blobs.items():
        try:
            src = old / name
            storage.checked_dir(src.parent)
            info = storage.regular(src)
            if not 0 < info.st_size <= 100 * 1024 * 1024:
                continue
            data = src.read_bytes()
            if data.startswith(b"version https://git-lfs.github.com/spec/"):
                continue
            if git_hash(data) != blob_id:
                continue
            digest = hashlib.sha256(data).digest()
            matching(site / name, (len(data), digest))
            freed += retire(src, digest, info)
        except (OSError, ValueError):
            continue
    return freed


def cleanup(args, receipt):
    commit = storage.github_main()
    if not commit:
        raise ValueError("GitHub unavailable")
    blobs = dict(public_blobs(commit))
    approved = unity_release(commit, blobs)
    if args == ["previous"]:
        return previous(receipt["backup"], blobs, approved)
    if not args:
        return restored(receipt["files"], approved)
    raise ValueError("Unknown web cleanup mode")


if __name__ == "__main__":
    if os.name == "nt":
        try:
            reclaimed = cleanup(sys.argv[1:], json.load(sys.stdin))
            print(f"Removed {reclaimed:,} bytes of GitHub-backed web copies.")
        except (OSError, TypeError, ValueError, KeyError, subprocess.SubprocessError):
            sys.exit("Web cleanup could not verify its inputs. Unverified files retained.")
