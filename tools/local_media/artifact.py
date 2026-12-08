"""Deliver a completed private MP4 into an operator-owned local outbox."""
from __future__ import annotations

import hashlib
import math
from http.client import HTTPException
import os
from pathlib import Path
import re
import uuid
from urllib import error, request


MAX_ARTIFACT_BYTES = 256 * 1024 * 1024
REPOSITORY_ROOT = Path(__file__).resolve().parents[2]


def _job_id(value):
    try:
        if not isinstance(value, str) or str(uuid.UUID(value)) != value:
            raise ValueError
    except (ValueError, TypeError, AttributeError):
        raise ValueError('job_id must be a canonical UUID') from None
    return value


def _outbox(value):
    if not isinstance(value, (str, os.PathLike)) or not str(value):
        raise ValueError('JIUQUEST_MEDIA_OUTBOX must name a private absolute directory')
    path = Path(value)
    if not path.is_absolute():
        raise ValueError('JIUQUEST_MEDIA_OUTBOX must be absolute')
    path = path.resolve()
    if path == REPOSITORY_ROOT or path.is_relative_to(REPOSITORY_ROOT):
        raise ValueError('JIUQUEST_MEDIA_OUTBOX must stay outside the repository')
    if path.exists() and not path.is_dir():
        raise ValueError('JIUQUEST_MEDIA_OUTBOX must be a directory')
    return path


def _matches(path, size, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        return False
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest() == digest


def _lineage(value):
    if not isinstance(value, dict) or set(value) != {'clips', 'music'}:
        raise ValueError('media edit result requires exact source lineage')
    clips = value['clips']
    if not isinstance(clips, list) or not 1 <= len(clips) <= 64:
        raise ValueError('media edit result requires bounded clip lineage')
    for clip in clips:
        if (not isinstance(clip, dict)
                or set(clip) != {'source_id', 'sha256', 'start_seconds', 'end_seconds'}
                or not isinstance(clip['source_id'], str)
                or re.fullmatch('[A-Za-z0-9][A-Za-z0-9_-]{0,79}', clip['source_id']) is None
                or not isinstance(clip['sha256'], str) or re.fullmatch('[a-f0-9]{64}', clip['sha256']) is None):
            raise ValueError('invalid media edit clip lineage')
        start, end = clip['start_seconds'], clip['end_seconds']
        if (isinstance(start, bool) or isinstance(end, bool)
                or not isinstance(start, (int, float)) or not isinstance(end, (int, float))
                or not math.isfinite(start) or not math.isfinite(end) or not 0 <= start < end <= 3600):
            raise ValueError('invalid media edit clip lineage range')
    music = value['music']
    if music is not None:
        if (not isinstance(music, dict) or set(music) != {'music_id', 'sha256', 'volume'}
                or not isinstance(music['music_id'], str)
                or re.fullmatch('[A-Za-z0-9][A-Za-z0-9_-]{0,79}', music['music_id']) is None
                or not isinstance(music['sha256'], str) or re.fullmatch('[a-f0-9]{64}', music['sha256']) is None
                or isinstance(music['volume'], bool) or not isinstance(music['volume'], (int, float))
                or not math.isfinite(music['volume']) or not 0 <= music['volume'] <= 1):
            raise ValueError('invalid media edit music lineage')
    return value


def fetch_artifact(client, job_id, outbox):
    """Fetch once, verify bytes, atomically publish locally, and never upload.

    ``client`` is the configured MediaClient: its opener disables proxies and
    redirects. Tool arguments never select a URL, filename or destination.
    Repeating a completed GET is safe; this function does not resubmit a render.
    """
    try:
        return _fetch_artifact(client, job_id, outbox)
    except (error.URLError, OSError, HTTPException) as exc:
        # Includes private-directory permission failures and a cached file
        # becoming unreadable. Keep the MCP process alive without leaking paths.
        raise ValueError('artifact delivery failed: ' + type(exc).__name__) from None


def _fetch_artifact(client, job_id, outbox):
    job_id, directory = _job_id(job_id), _outbox(outbox)
    metadata = client.call('/v1/jobs/' + job_id + '/result')
    if not isinstance(metadata, dict):
        raise ValueError('artifact result must be an object')
    size, digest = metadata.get('size_bytes'), metadata.get('sha256')
    if type(size) is not int or not 0 < size <= MAX_ARTIFACT_BYTES:
        raise ValueError('artifact size exceeds the local delivery limit or is invalid')
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('artifact result requires a SHA256 digest')
    if metadata.get('media_type') != 'video/mp4' or metadata.get('local_only') is not True:
        raise ValueError('artifact result must identify a private local MP4')
    destination = directory / ('jiuquest-' + job_id + '.mp4')
    result = {'job_id': job_id, 'local_path': str(destination), 'size_bytes': size,
              'sha256': digest, 'media_type': 'video/mp4', 'published': False}
    edit_fields = {'artifact_state', 'review_state', 'source_lineage'} & set(metadata)
    if edit_fields:
        if metadata.get('artifact_state') != 'draft' or metadata.get('review_state') != 'review_required':
            raise ValueError('invalid media edit draft state')
        result.update({'artifact_state': 'draft', 'review_state': 'review_required',
                       'source_lineage': _lineage(metadata.get('source_lineage')),
                       'coach_review_required': False})
    else:
        result['coach_review_required'] = True
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if destination.exists() or destination.is_symlink():
        if _matches(destination, size, digest):
            return result
        raise ValueError('existing local artifact does not match; refusing to overwrite')
    temporary = directory / (destination.name + '.partial-' + uuid.uuid4().hex)
    # Construct the route from the checked job ID. Never follow artifact_path or
    # any other URL that a result response might contain.
    req = request.Request(client.base_url + '/v1/jobs/' + job_id + '/artifact',
                          headers={'Authorization': 'Bearer ' + client.token,
                                   'Accept': 'video/mp4'}, method='GET')
    try:
        with client.opener.open(req, timeout=client.timeout) as response:
            length = response.headers.get('Content-Length', '')
            if not length.isdigit() or int(length) != size:
                raise ValueError('artifact HTTP length does not match the recorded result')
            if response.headers.get_content_type() != 'video/mp4':
                raise ValueError('artifact HTTP media type is not video/mp4')
            actual, total = hashlib.sha256(), 0
            with temporary.open('xb') as stream:
                while chunk := response.read(min(1024 * 1024, size - total + 1)):
                    total += len(chunk)
                    if total > size:
                        raise ValueError('artifact download exceeded its recorded size')
                    actual.update(chunk)
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
            if total != size or actual.hexdigest() != digest:
                raise ValueError('artifact download failed size or SHA256 verification')
        try:
            # The same-directory hard link publishes complete bytes atomically
            # without replacing a file installed by another concurrent fetch.
            os.link(temporary, destination)
        except FileExistsError:
            if not _matches(destination, size, digest):
                raise ValueError('concurrent local artifact does not match; refusing to overwrite') from None
        return result
    except error.HTTPError as exc:
        code = exc.code
        exc.close()
        raise ValueError('artifact HTTP ' + str(code)) from None
    except (error.URLError, OSError, HTTPException) as exc:
        raise ValueError('artifact transfer failed: ' + type(exc).__name__) from None
    finally:
        temporary.unlink(missing_ok=True)
