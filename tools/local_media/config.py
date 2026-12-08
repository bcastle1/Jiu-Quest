"""Operator configuration and public job boundary."""
import ipaddress
import json
import math
import re
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from .edit_contract import (
    ASSET_ID_PATTERN,
    MAX_EDIT_CLIPS,
    MAX_EDIT_DURATION_SECONDS,
    MAX_EDIT_SOURCE_SECONDS,
    MAX_EDIT_TEXT_EVENTS,
    MIN_EDIT_CLIP_SECONDS,
)


ASSET_ID = re.compile(rf"^{ASSET_ID_PATTERN}$")
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def loopback_url(value):
    url = urlsplit(value)
    try:
        local = ipaddress.ip_address(url.hostname).is_loopback
    except (ValueError, TypeError):
        local = False
    if not local or url.scheme != 'http' or url.username or url.password or url.query or url.fragment:
        raise ValueError('only_literal_loopback_http_endpoints_are_allowed')
    return value.rstrip('/')


def under(root, relative, *, must_exist=True):
    if not isinstance(relative, str) or not relative or '\\' in relative:
        raise ValueError('invalid_relative_asset_path')
    path = Path(relative)
    if path.is_absolute() or '..' in path.parts or ':' in relative:
        raise ValueError('asset_path_must_stay_under_input_root')
    root = Path(root).resolve()
    target = (root / path).resolve()
    if not target.is_relative_to(root) or target == root:
        raise ValueError('asset_path_must_stay_under_input_root')
    if must_exist and not target.exists():
        raise ValueError('local_asset_not_found')
    return target


def valid_id(value):
    if str(uuid.UUID(value)) != value:
        raise ValueError('invalid_job_id')
    return value


def load_config(path):
    cfg = json.loads(Path(path).read_text())
    if not isinstance(cfg, dict) or cfg.get('local_only') is not True:
        raise ValueError('local_only_must_be_true')
    for key in ['data_root', 'input_root', 'admission_file']:
        if not Path(cfg[key]).is_absolute():
            raise ValueError(key + '_must_be_absolute')
    if cfg.get('comfy_url'):
        loopback_url(cfg['comfy_url'])
    if cfg.get('token_file') and not Path(cfg['token_file']).is_absolute():
        raise ValueError('token_file_must_be_absolute')
    if cfg.get('local_model'):
        model = cfg['local_model']
        loopback_url(model['url'])
        if model.get('provider') != 'local' or not model.get('model') or not model.get('revision'):
            raise ValueError('local_model_requires_provider_model_and_revision')
        if not Path(model.get('admission_file', '')).is_absolute():
            raise ValueError('local_model_requires_absolute_admission_file')
    return cfg


def admitted(cfg, resource='jiuquest-media'):
    try:
        permit = json.loads(Path(cfg['admission_file']).read_text())
        deadline = permit['expires_at']
        return (permit.get('resource') == resource and
                type(deadline) in (int, float) and math.isfinite(deadline) and
                time.time() < deadline <= time.time() + 86400 and
                permit.get('reserved') is True)
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _finite_number(value, error):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(error)
    return float(value)


def _asset_id(value, error):
    if not isinstance(value, str) or ASSET_ID.fullmatch(value) is None:
        raise ValueError(error)
    return value


def _sha256(value, error):
    if not isinstance(value, str) or SHA256.fullmatch(value) is None:
        raise ValueError(error)
    return value


def _timed_text(rows, name, duration):
    if not isinstance(rows, list) or len(rows) > MAX_EDIT_TEXT_EVENTS:
        raise ValueError(name + '_must_be_an_array_maximum_' + str(MAX_EDIT_TEXT_EVENTS))
    previous = -1.0
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'start_seconds', 'end_seconds', 'text'}:
            raise ValueError(name + '_requires_start_seconds_end_seconds_text')
        start = _finite_number(row['start_seconds'], name + '_times_must_be_finite_numbers')
        end = _finite_number(row['end_seconds'], name + '_times_must_be_finite_numbers')
        if not 0 <= start < end <= duration or start < previous:
            raise ValueError('invalid_' + name + '_time_range')
        text = row['text']
        if (not isinstance(text, str) or not 1 <= len(text) <= 500 or not text.strip()
                or any(ord(char) < 32 and char not in '\n\t\r' for char in text)):
            raise ValueError(name + '_text_must_be_1_to_500_safe_characters')
        previous = start


def _validate_media_edit(options):
    allowed = {'clips', 'captions', 'titles', 'preserve_source_audio',
               'music_id', 'music_sha256', 'music_volume'}
    if set(options) - allowed:
        raise ValueError('unsupported_media_edit_option')
    clips = options.get('clips')
    if not isinstance(clips, list) or not 1 <= len(clips) <= MAX_EDIT_CLIPS:
        raise ValueError('media_edit_clips_required_maximum_' + str(MAX_EDIT_CLIPS))
    total = 0.0
    for clip in clips:
        if not isinstance(clip, dict) or set(clip) != {'source_id', 'sha256', 'start_seconds', 'end_seconds'}:
            raise ValueError('media_edit_clip_requires_source_id_sha256_start_seconds_end_seconds')
        _asset_id(clip['source_id'], 'invalid_media_edit_source_id')
        _sha256(clip['sha256'], 'invalid_media_edit_source_sha256')
        start = _finite_number(clip['start_seconds'], 'media_edit_clip_times_must_be_finite_numbers')
        end = _finite_number(clip['end_seconds'], 'media_edit_clip_times_must_be_finite_numbers')
        if not 0 <= start < end <= MAX_EDIT_SOURCE_SECONDS or end - start < MIN_EDIT_CLIP_SECONDS:
            raise ValueError('invalid_media_edit_clip_range')
        total += end - start
        if total > MAX_EDIT_DURATION_SECONDS:
            raise ValueError('media_edit_exceeds_' + str(MAX_EDIT_DURATION_SECONDS) + '_seconds')
    preserve = options.get('preserve_source_audio', True)
    if type(preserve) is not bool:
        raise ValueError('preserve_source_audio_must_be_boolean')
    music_fields = {'music_id', 'music_sha256'}
    present = music_fields & set(options)
    if present and present != music_fields:
        raise ValueError('media_edit_music_requires_id_and_sha256')
    if 'music_volume' in options and present != music_fields:
        raise ValueError('music_volume_requires_staged_music')
    if present:
        _asset_id(options['music_id'], 'invalid_media_edit_music_id')
        _sha256(options['music_sha256'], 'invalid_media_edit_music_sha256')
        volume = _finite_number(options.get('music_volume', 0.12), 'music_volume_must_be_finite')
        if not 0 <= volume <= 1:
            raise ValueError('music_volume_must_be_between_zero_and_one')
    _timed_text(options.get('captions', []), 'media_edit_caption', total)
    _timed_text(options.get('titles', []), 'media_edit_title', total)


def validate_request(body, cfg):
    if not isinstance(body, dict) or set(body) - {'idempotency_key', 'kind', 'source', 'options'}:
        raise ValueError('invalid_job_fields')
    key = body.get('idempotency_key')
    if not isinstance(key, str) or not 1 <= len(key) <= 128:
        raise ValueError('idempotency_key_required_1_to_128_characters')
    kind = body.get('kind')
    options = body.get('options', {})
    if not isinstance(options, dict):
        raise ValueError('options_must_be_an_object')
    if kind == 'coach_lesson':
        if not set(options) <= {'captions', 'masks_dir', 'music_path', 'music_volume', 'preserve_narration'}:
            raise ValueError('unsupported_coach_option')
        source = under(cfg['input_root'], body.get('source'))
        if not source.is_file() or source.suffix.lower() not in {'.mp4', '.mov', '.mkv', '.webm'}:
            raise ValueError('source_must_be_a_local_video_file')
        for field in ['masks_dir', 'music_path']:
            if field in options:
                under(cfg['input_root'], options[field])
        if 'preserve_narration' in options and type(options['preserve_narration']) is not bool:
            raise ValueError('preserve_narration_must_be_boolean')
        if 'music_volume' in options:
            volume = options['music_volume']
            if type(volume) not in (int, float) or not math.isfinite(volume) or not 0 <= volume <= 1:
                raise ValueError('music_volume_must_be_between_zero_and_one')
        captions = options.get('captions', [])
        if not isinstance(captions, list) or len(captions) > 200:
            raise ValueError('captions_must_be_an_array_maximum_200')
        for caption in captions:
            if not isinstance(caption, dict) or set(caption) != {'start', 'end', 'text'}:
                raise ValueError('caption_requires_start_end_text')
            for field in ['start', 'end']:
                value = caption[field]
                if type(value) not in (int, float) or not math.isfinite(value):
                    raise ValueError('caption_times_must_be_finite_numbers')
            if not 0 <= caption['start'] < caption['end'] <= 3600:
                raise ValueError('invalid_caption_time_range')
            if not isinstance(caption['text'], str) or not 1 <= len(caption['text']) <= 500:
                raise ValueError('caption_text_must_be_1_to_500_characters')
    elif kind == 'media_edit':
        if 'source' in body:
            raise ValueError('media_edit_accepts_only_staged_asset_ids')
        _validate_media_edit(options)
    elif kind == 'quest_intro':
        if 'source' in body or not set(options) <= {'prompt', 'seed', 'frames'}:
            raise ValueError('intro_accepts_only_prompt_seed_frames')
        if not isinstance(options.get('prompt'), str) or not 1 <= len(options['prompt']) <= 2000:
            raise ValueError('intro_prompt_required_maximum_2000_characters')
        for field, maximum in [('seed', 2**63 - 1), ('frames', 121)]:
            if field in options and (type(options[field]) is not int or not (1 if field == 'frames' else 0) <= options[field] <= maximum):
                raise ValueError('invalid_intro_' + field)
    else:
        raise ValueError('unsupported_kind')
    # JSON roundtrip rejects NaN and isolates data from caller mutation.
    spec = {k: v for k, v in body.items() if k != 'idempotency_key'}
    return key, json.loads(json.dumps(spec, allow_nan=False))
