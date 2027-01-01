"""Deterministic local FFmpeg renderer for typed Media Studio edits."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
from fractions import Fraction

from .edit_contract import (
    MAX_EDIT_INPUT_BYTES,
    MAX_EDIT_OUTPUT_BYTES,
    MAX_EDIT_SOURCE_SECONDS,
    OUTPUT_AUDIO_RATE,
    OUTPUT_FPS,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
)


# Accept only direct media containers; playlists must not resolve local files.
_INPUT_FORMATS = "mov,matroska,webm,avi,mpeg,mpegvideo,mp3,wav,flac,ogg,aac"


def _offline_env():
    blocked = {"ALL_PROXY", "FTP_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
               "all_proxy", "ftp_proxy", "http_proxy", "https_proxy", "no_proxy"}
    return {key: value for key, value in os.environ.items() if key not in blocked}


def _run(args, *, cwd=None, timeout=3600):
    result = subprocess.run(args, cwd=cwd, env=_offline_env(), shell=False,
                            stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            timeout=timeout)
    if result.returncode:
        raise RuntimeError(Path(args[0]).name + " failed: " + result.stderr[-4000:])
    return result.stdout


def _probe(path: Path):
    try:
        raw = json.loads(_run([
            "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
            "-format_whitelist", _INPUT_FORMATS,
            "-show_streams", "-show_format", "-of", "json", str(path),
        ], timeout=60))
    except (ValueError, KeyError, TypeError, json.JSONDecodeError):
        raise ValueError("invalid_media_probe") from None
    streams = raw.get("streams", [])
    if not isinstance(streams, list):
        raise ValueError("invalid_media_probe")
    return raw, streams


def _duration(raw, stream):
    values = [stream.get("duration"), raw.get("format", {}).get("duration")]
    for value in values:
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number) and 0 < number <= MAX_EDIT_SOURCE_SECONDS:
            return number
    raise ValueError("invalid_source_duration")


def _audio_stream(stream, error):
    try:
        sample_rate = int(stream["sample_rate"])
        channels = int(stream["channels"])
    except (KeyError, TypeError, ValueError):
        raise ValueError(error) from None
    if not 1 <= channels <= 8 or not 8000 <= sample_rate <= 192000:
        raise ValueError(error)
    return {"sample_rate": sample_rate, "channels": channels}


def _video_info(path: Path):
    raw, streams = _probe(path)
    videos = [stream for stream in streams if stream.get("codec_type") == "video"
              and not stream.get("disposition", {}).get("attached_pic")]
    audio = [stream for stream in streams if stream.get("codec_type") == "audio"]
    if len(videos) != 1 or len(audio) > 1:
        raise ValueError("source_requires_one_video_and_at_most_one_audio_stream")
    if audio:
        _audio_stream(audio[0], "source_audio_stream_exceeds_limit")
    video = videos[0]
    try:
        width, height = int(video["width"]), int(video["height"])
        fps = float(Fraction(video.get("avg_frame_rate", "0/0")))
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        raise ValueError("invalid_source_video_stream") from None
    if not 1 <= width <= 7680 or not 1 <= height <= 4320 or width * height > 33_177_600:
        raise ValueError("source_dimensions_exceed_limit")
    if not math.isfinite(fps) or not 0 < fps <= 120:
        raise ValueError("source_frame_rate_exceeds_limit")
    return {"width": width, "height": height, "fps": fps,
            "duration_seconds": _duration(raw, video), "has_audio": bool(audio)}


def _audio_info(path: Path):
    raw, streams = _probe(path)
    audio = [stream for stream in streams if stream.get("codec_type") == "audio"]
    if len(audio) != 1:
        raise ValueError("music_requires_exactly_one_audio_stream")
    info = _audio_stream(audio[0], "music_audio_stream_exceeds_limit")
    return {**info, "duration_seconds": _duration(raw, audio[0])}


def _copy_verified(source: Path, destination: Path, size_bytes: int, sha256: str):
    digest, total = hashlib.sha256(), 0
    with source.open("rb") as incoming, destination.open("xb") as output:
        while chunk := incoming.read(1024 * 1024):
            total += len(chunk)
            if total > size_bytes:
                raise ValueError("staged_asset_size_mismatch")
            digest.update(chunk)
            output.write(chunk)
        output.flush()
        os.fsync(output.fileno())
    if total != size_bytes or digest.hexdigest() != sha256:
        destination.unlink(missing_ok=True)
        raise ValueError("staged_asset_changed_during_snapshot")


def _seconds(value):
    # Validation already bounded these numbers. A fixed decimal representation
    # prevents exponent syntax or caller filter fragments from reaching FFmpeg.
    return f"{float(value):.6f}"


def _ass_timestamp(seconds):
    total = round(float(seconds) * 100)
    return f"{total // 360000:01}:{total // 6000 % 60:02}:{total // 100 % 60:02}.{total % 100:02}"


def _ass_text(value):
    # Collapse line breaks and neutralize ASS override delimiters. The caller
    # never supplies a style, filename or filter expression.
    return " ".join(value.split()).replace("\\", "/").replace("{", "(").replace("}", ")")


def _write_overlays(captions, titles, path):
    rows = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {OUTPUT_WIDTH}",
        f"PlayResY: {OUTPUT_HEIGHT}",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
        "Style: Caption,Arial,38,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,0,2,48,48,36,1",
        "Style: Title,Arial,56,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,8,48,48,42,1",
        "",
        "[Events]",
        "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
    ]
    for style, events in (("Caption", captions), ("Title", titles)):
        for event in events:
            rows.append(f"Dialogue: 0,{_ass_timestamp(event['start_seconds'])},{_ass_timestamp(event['end_seconds'])},{style},,0,0,0,,{_ass_text(event['text'])}")
    path.write_text("\n".join(rows) + "\n", encoding="utf-8")


def _publish_output(rendered: Path, output: Path):
    # Windows requires write access for fsync. Open the private render without truncation.
    with rendered.open("r+b" if os.name == "nt" else "rb") as stream:
        os.fsync(stream.fileno())
    os.link(rendered, output)
    if os.name == "posix":
        descriptor = os.open(output.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _output_probe(path: Path):
    raw, streams = _probe(path)
    video = [stream for stream in streams if stream.get("codec_type") == "video"]
    audio = [stream for stream in streams if stream.get("codec_type") == "audio"]
    if len(video) != 1 or len(audio) != 1:
        raise RuntimeError("media_edit_output_requires_one_video_and_one_audio_stream")
    try:
        width, height = int(video[0]["width"]), int(video[0]["height"])
        fps = float(Fraction(video[0].get("avg_frame_rate", "0/0")))
        duration = float(raw["format"]["duration"])
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        raise RuntimeError("invalid_media_edit_output_probe") from None
    if not math.isfinite(duration):
        raise RuntimeError("invalid_media_edit_output_probe")
    return {"width": width, "height": height, "fps": fps,
            "duration_seconds": duration, "has_audio": True}


def render_edit(asset_store, output: Path, options: dict) -> dict:
    """Render one immutable draft from an already validated typed edit spec."""
    output = Path(output).resolve()
    if output.suffix.lower() != ".mp4" or output.exists():
        raise ValueError("media_edit_output_must_be_a_new_mp4")
    clips = options["clips"]
    total_duration = sum(clip["end_seconds"] - clip["start_seconds"] for clip in clips)
    preserve_audio = options.get("preserve_source_audio", True)
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)

    with tempfile.TemporaryDirectory(prefix="jq-media-edit-", dir=output.parent) as temporary_name:
        temporary = Path(temporary_name)
        unique = []
        source_index = {}
        source_info = {}
        total_input_bytes = 0
        for clip in clips:
            key = (clip["source_id"], clip["sha256"])
            if key in source_index:
                continue
            path, manifest = asset_store.resolve(*key, media_kind="video")
            total_input_bytes += manifest["size_bytes"]
            if total_input_bytes > MAX_EDIT_INPUT_BYTES:
                raise ValueError("media_edit_inputs_exceed_total_size_limit")
            snapshot = temporary / f"source-{len(unique):03d}.asset"
            _copy_verified(path, snapshot, manifest["size_bytes"], manifest["sha256"])
            info = _video_info(snapshot)
            source_index[key] = len(unique)
            source_info[key] = info
            unique.append((snapshot, manifest))

        for clip in clips:
            info = source_info[(clip["source_id"], clip["sha256"])]
            if clip["end_seconds"] > info["duration_seconds"] + 0.02:
                raise ValueError("clip_range_exceeds_staged_source")

        music = None
        if "music_id" in options:
            path, manifest = asset_store.resolve(options["music_id"], options["music_sha256"], media_kind="audio")
            total_input_bytes += manifest["size_bytes"]
            if total_input_bytes > MAX_EDIT_INPUT_BYTES:
                raise ValueError("media_edit_inputs_exceed_total_size_limit")
            snapshot = temporary / "music.asset"
            _copy_verified(path, snapshot, manifest["size_bytes"], manifest["sha256"])
            _audio_info(snapshot)
            music = (snapshot, manifest)

        captions, titles = options.get("captions", []), options.get("titles", [])
        if captions or titles:
            _write_overlays(captions, titles, temporary / "overlays.ass")
        rendered = temporary / "render.mp4"
        args = ["ffmpeg", "-v", "error", "-nostdin", "-n"]
        for snapshot, _ in unique:
            args += ["-protocol_whitelist", "file,pipe", "-format_whitelist", _INPUT_FORMATS,
                     "-i", str(snapshot)]
        music_input = None
        if music:
            music_input = len(unique)
            args += ["-stream_loop", "-1", "-protocol_whitelist", "file,pipe",
                     "-format_whitelist", _INPUT_FORMATS, "-i", str(music[0])]

        filters = []
        for index, clip in enumerate(clips):
            key = (clip["source_id"], clip["sha256"])
            input_index, info = source_index[key], source_info[key]
            start, end = _seconds(clip["start_seconds"]), _seconds(clip["end_seconds"])
            duration = _seconds(clip["end_seconds"] - clip["start_seconds"])
            filters.append(
                f"[{input_index}:v:0]trim=start={start}:end={end},setpts=PTS-STARTPTS,"
                f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:force_original_aspect_ratio=decrease:flags=lanczos,"
                f"pad={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,"
                f"setsar=1,fps={OUTPUT_FPS},format=yuv420p[v{index}]"
            )
            if preserve_audio and info["has_audio"]:
                filters.append(
                    f"[{input_index}:a:0]atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
                    f"aresample={OUTPUT_AUDIO_RATE}:async=1:first_pts=0,"
                    f"aformat=sample_fmts=fltp:sample_rates={OUTPUT_AUDIO_RATE}:channel_layouts=stereo,"
                    f"apad=whole_dur={duration},atrim=duration={duration}[a{index}]"
                )
            else:
                filters.append(
                    f"anullsrc=r={OUTPUT_AUDIO_RATE}:cl=stereo,atrim=duration={duration},"
                    f"asetpts=PTS-STARTPTS[a{index}]"
                )
        joined = "".join(f"[v{index}][a{index}]" for index in range(len(clips)))
        filters.append(f"{joined}concat=n={len(clips)}:v=1:a=1[joinedv][joineda]")
        video = "joinedv"
        if captions or titles:
            filters.append(f"[{video}]subtitles=filename=overlays.ass[overlaid]")
            video = "overlaid"
        audio = "joineda"
        if music:
            volume = _seconds(options.get("music_volume", 0.12))
            filters.append(
                f"[{music_input}:a:0]aresample={OUTPUT_AUDIO_RATE}:async=1:first_pts=0,"
                f"aformat=sample_fmts=fltp:sample_rates={OUTPUT_AUDIO_RATE}:channel_layouts=stereo,"
                f"volume={volume},atrim=duration={_seconds(total_duration)},asetpts=PTS-STARTPTS[music]"
            )
            filters.append("[joineda][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]")
            audio = "mixed"
        args += ["-filter_complex", ";".join(filters), "-map", f"[{video}]", "-map", f"[{audio}]",
                 "-t", _seconds(total_duration), "-c:v", "libx264", "-preset", "medium", "-crf", "20",
                 "-pix_fmt", "yuv420p", "-r", str(OUTPUT_FPS), "-c:a", "aac", "-b:a", "160k",
                 "-ar", str(OUTPUT_AUDIO_RATE), "-ac", "2", "-movflags", "+faststart",
                 "-map_metadata", "-1", "-map_chapters", "-1", str(rendered)]
        _run(args, cwd=temporary, timeout=min(3600, max(120, int(total_duration * 12))))
        if rendered.stat().st_size > MAX_EDIT_OUTPUT_BYTES:
            raise ValueError("media_edit_output_exceeds_size_limit")
        actual = _output_probe(rendered)
        if ((actual["width"], actual["height"]) != (OUTPUT_WIDTH, OUTPUT_HEIGHT)
                or abs(actual["fps"] - OUTPUT_FPS) > 0.001
                or abs(actual["duration_seconds"] - total_duration) > max(0.12, 2 / OUTPUT_FPS)):
            raise RuntimeError("media_edit_output_failed_normalization")
        _publish_output(rendered, output)

    lineage = {
        "clips": [{"source_id": clip["source_id"], "sha256": clip["sha256"],
                   "start_seconds": clip["start_seconds"], "end_seconds": clip["end_seconds"]}
                  for clip in clips],
        "music": ({"music_id": options["music_id"], "sha256": options["music_sha256"],
                   "volume": options.get("music_volume", 0.12)} if music else None),
    }
    return {
        "kind": "media_edit",
        "renderer": "ffmpeg",
        "artifact_state": "draft",
        "review_state": "review_required",
        "source_lineage": lineage,
        "operations": {"clip_count": len(clips), "captions": len(captions), "titles": len(titles),
                       "source_audio_preserved": preserve_audio, "music_mixed": bool(music)},
        "normalization": {"width": OUTPUT_WIDTH, "height": OUTPUT_HEIGHT, "fps": OUTPUT_FPS,
                          "audio_rate_hz": OUTPUT_AUDIO_RATE, "audio_channels": 2},
        "output": actual,
    }
