"""Private, content-bound asset staging for local Media Studio renders.

Callers supply opaque IDs, hashes and verified chunks, never filesystem paths or
URLs. Complete assets are published with a same-directory hard link so an
existing version is never replaced, even under retries or concurrent staging.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

from .edit_contract import (
    ASSET_CHUNK_BYTES,
    ASSET_ID_PATTERN,
    MAX_ASSET_BYTES,
    SUPPORTED_ASSET_MEDIA_TYPES,
)


ASSET_ID = re.compile(rf"^{ASSET_ID_PATTERN}$")
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def valid_asset_id(value):
    if not isinstance(value, str) or ASSET_ID.fullmatch(value) is None:
        raise ValueError("invalid_asset_id")
    return value


def valid_sha256(value):
    if not isinstance(value, str) or SHA256.fullmatch(value) is None:
        raise ValueError("invalid_asset_sha256")
    return value


def _integer(value, minimum, maximum, error):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(error)
    return value


def _regular(path: Path, error: str):
    if path.is_symlink() or not path.is_file():
        raise ValueError(error)
    info = path.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(error)
    return info


def _digest(path: Path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _sync_directory(directory: Path):
    if os.name != "posix":
        return
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    descriptor = os.open(directory, flags)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _write_atomic(directory: Path, destination: Path, data: bytes):
    temporary = directory / (destination.name + ".partial-" + uuid.uuid4().hex)
    try:
        with temporary.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.link(temporary, destination)
            _sync_directory(directory)
            return True
        except FileExistsError:
            return False
    finally:
        temporary.unlink(missing_ok=True)


class AssetStore:
    """Durable staged bytes beneath the media service's private data root."""

    def __init__(self, root):
        root = Path(root).resolve()
        self.root = root / "assets"
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.root.is_symlink() or not self.root.is_dir():
            raise ValueError("invalid_asset_store")

    @staticmethod
    def _manifest_value(asset_id, sha256, size_bytes, media_type):
        valid_asset_id(asset_id)
        valid_sha256(sha256)
        _integer(size_bytes, 1, MAX_ASSET_BYTES, "invalid_asset_size")
        if media_type not in SUPPORTED_ASSET_MEDIA_TYPES:
            raise ValueError("unsupported_asset_media_type")
        return {
            "asset_id": asset_id,
            "sha256": sha256,
            "size_bytes": size_bytes,
            "media_type": media_type,
        }

    def _directory(self, asset_id, sha256):
        valid_asset_id(asset_id)
        valid_sha256(sha256)
        # Both components are already strict ASCII identifiers; no caller path
        # ever reaches this join. Existing parent links are still refused so a
        # local tamper cannot redirect staged bytes outside the private root.
        parent = self.root / asset_id
        target = parent / sha256
        for path in (parent, target):
            if path.is_symlink() or (path.exists() and not path.is_dir()):
                raise ValueError("invalid_asset_store")
        if not target.resolve(strict=False).is_relative_to(self.root):
            raise ValueError("invalid_asset_store")
        return target

    def _load_manifest(self, asset_id, sha256):
        directory = self._directory(asset_id, sha256)
        path = directory / "manifest.json"
        info = _regular(path, "asset_not_staged")
        if info.st_size > 2048:
            raise ValueError("invalid_asset_manifest")
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError):
            raise ValueError("invalid_asset_manifest") from None
        if not isinstance(value, dict) or set(value) != {"asset_id", "sha256", "size_bytes", "media_type"}:
            raise ValueError("invalid_asset_manifest")
        checked = self._manifest_value(value["asset_id"], value["sha256"], value["size_bytes"], value["media_type"])
        if checked["asset_id"] != asset_id or checked["sha256"] != sha256:
            raise ValueError("invalid_asset_manifest")
        return checked

    def begin(self, asset_id, sha256, size_bytes, media_type):
        manifest = self._manifest_value(asset_id, sha256, size_bytes, media_type)
        directory = self._directory(asset_id, sha256)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError("invalid_asset_store")
        chunks = directory / "chunks"
        chunks.mkdir(exist_ok=True, mode=0o700)
        if chunks.is_symlink() or not chunks.is_dir():
            raise ValueError("invalid_asset_store")
        encoded = json.dumps(manifest, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
        destination = directory / "manifest.json"
        if not _write_atomic(directory, destination, encoded):
            if self._load_manifest(asset_id, sha256) != manifest:
                raise ValueError("asset_version_conflict")
        return self.status(asset_id, sha256, verify_ready=True)

    def _chunk_path(self, directory, offset):
        return directory / "chunks" / f"{offset:012d}.chunk"

    def _next_offset(self, directory, size_bytes):
        offset = 0
        while offset < size_bytes:
            path = self._chunk_path(directory, offset)
            if not path.exists() and not path.is_symlink():
                break
            expected = min(ASSET_CHUNK_BYTES, size_bytes - offset)
            if _regular(path, "invalid_asset_chunk").st_size != expected:
                raise ValueError("invalid_asset_chunk")
            offset += expected
        return offset

    def _public(self, manifest, state, next_offset):
        return {**manifest, "state": state, "next_offset": next_offset,
                "chunk_bytes": ASSET_CHUNK_BYTES, "local_only": True}

    def status(self, asset_id, sha256, *, verify_ready=False):
        manifest = self._load_manifest(asset_id, sha256)
        directory = self._directory(asset_id, sha256)
        final = directory / "asset.bin"
        if final.exists() or final.is_symlink():
            info = _regular(final, "invalid_staged_asset")
            if info.st_size != manifest["size_bytes"]:
                raise ValueError("staged_asset_size_mismatch")
            if verify_ready and _digest(final) != manifest["sha256"]:
                raise ValueError("staged_asset_sha256_mismatch")
            return self._public(manifest, "ready", manifest["size_bytes"])
        return self._public(manifest, "staging", self._next_offset(directory, manifest["size_bytes"]))

    @staticmethod
    def _decode_chunk(content_base64, chunk_sha256):
        valid_sha256(chunk_sha256)
        if not isinstance(content_base64, str) or not content_base64 or len(content_base64) > 4 * ((ASSET_CHUNK_BYTES + 2) // 3):
            raise ValueError("invalid_asset_chunk")
        try:
            data = base64.b64decode(content_base64, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("invalid_asset_chunk") from None
        if not data or len(data) > ASSET_CHUNK_BYTES or base64.b64encode(data).decode("ascii") != content_base64:
            raise ValueError("invalid_asset_chunk")
        if hashlib.sha256(data).hexdigest() != chunk_sha256:
            raise ValueError("asset_chunk_sha256_mismatch")
        return data

    def put_chunk(self, asset_id, sha256, offset, content_base64, chunk_sha256):
        manifest = self._load_manifest(asset_id, sha256)
        offset = _integer(offset, 0, manifest["size_bytes"] - 1, "invalid_asset_chunk_offset")
        if offset % ASSET_CHUNK_BYTES:
            raise ValueError("invalid_asset_chunk_offset")
        data = self._decode_chunk(content_base64, chunk_sha256)
        expected = min(ASSET_CHUNK_BYTES, manifest["size_bytes"] - offset)
        if len(data) != expected:
            raise ValueError("invalid_asset_chunk_size")
        directory = self._directory(asset_id, sha256)
        final = directory / "asset.bin"
        if final.exists() or final.is_symlink():
            _regular(final, "invalid_staged_asset")
            with final.open("rb") as stream:
                stream.seek(offset)
                if stream.read(len(data)) != data:
                    raise ValueError("asset_chunk_conflict")
            return self.status(asset_id, sha256, verify_ready=True)
        chunk = self._chunk_path(directory, offset)
        if not _write_atomic(chunk.parent, chunk, data):
            info = _regular(chunk, "invalid_asset_chunk")
            if info.st_size != len(data) or _digest(chunk) != chunk_sha256:
                raise ValueError("asset_chunk_conflict")
        next_offset = self._next_offset(directory, manifest["size_bytes"])
        if next_offset == manifest["size_bytes"]:
            self._publish(manifest)
            return self.status(asset_id, sha256, verify_ready=True)
        return self._public(manifest, "staging", next_offset)

    def _publish(self, manifest):
        directory = self._directory(manifest["asset_id"], manifest["sha256"])
        final = directory / "asset.bin"
        if final.exists() or final.is_symlink():
            return
        temporary = directory / ("asset.assemble-" + uuid.uuid4().hex)
        digest, total = hashlib.sha256(), 0
        try:
            with temporary.open("xb") as output:
                while total < manifest["size_bytes"]:
                    chunk = self._chunk_path(directory, total)
                    expected = min(ASSET_CHUNK_BYTES, manifest["size_bytes"] - total)
                    if _regular(chunk, "missing_asset_chunk").st_size != expected:
                        raise ValueError("invalid_asset_chunk")
                    with chunk.open("rb") as stream:
                        data = stream.read(expected + 1)
                    if len(data) != expected:
                        raise ValueError("invalid_asset_chunk")
                    output.write(data)
                    digest.update(data)
                    total += len(data)
                output.flush()
                os.fsync(output.fileno())
            if total != manifest["size_bytes"] or digest.hexdigest() != manifest["sha256"]:
                raise ValueError("staged_asset_sha256_mismatch")
            try:
                os.link(temporary, final)
            except FileExistsError:
                info = _regular(final, "invalid_staged_asset")
                if info.st_size != manifest["size_bytes"] or _digest(final) != manifest["sha256"]:
                    raise ValueError("asset_version_conflict") from None
            if os.name == "posix":
                try:
                    os.chmod(final, 0o400)
                except OSError:
                    pass
            _sync_directory(directory)
        finally:
            temporary.unlink(missing_ok=True)

    def resolve(self, asset_id, sha256, *, media_kind):
        manifest = self._load_manifest(asset_id, sha256)
        if media_kind not in {"video", "audio"} or not manifest["media_type"].startswith(media_kind + "/"):
            raise ValueError("staged_asset_media_type_mismatch")
        path = self._directory(asset_id, sha256) / "asset.bin"
        info = _regular(path, "asset_not_ready")
        if info.st_size != manifest["size_bytes"]:
            raise ValueError("staged_asset_size_mismatch")
        if _digest(path) != manifest["sha256"]:
            raise ValueError("staged_asset_sha256_mismatch")
        return path, dict(manifest)
