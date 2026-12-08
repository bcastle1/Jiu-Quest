"""Offline coach-footage export. Source choreography is never regenerated.

FFmpeg/FFprobe must already be installed. SAM masks are optional, locally
prepared evidence; no models, fonts, media, or dependencies are downloaded.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import struct
import tempfile
from fractions import Fraction


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _run(args, *, cwd=None, timeout=3600):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} failed: {result.stderr[-4000:]}")
    return result.stdout


def probe_video(path: Path) -> dict:
    """Count decoded frames and inspect actual local media, without network protocols."""
    raw = json.loads(_run([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-count_frames",
        "-show_streams", "-show_format", "-of", "json", str(path),
    ]))
    videos = [stream for stream in raw.get("streams", []) if stream.get("codec_type") == "video"]
    if not videos:
        raise ValueError("Coach footage contains no video stream")
    video = videos[0]
    duration = float(video.get("duration", raw.get("format", {}).get("duration", 0)))
    frame_count = int(video.get("nb_read_frames", 0))
    if not math.isfinite(duration) or duration <= 0 or frame_count <= 0:
        raise ValueError("Cannot establish coach footage duration/frame count")
    width, height = int(video["width"]), int(video["height"])
    rotation = next((float(item["rotation"]) for item in video.get("side_data_list", []) if "rotation" in item), 0)
    if abs(rotation) % 180 == 90:
        width, height = height, width
    return {
        "width": width, "height": height,
        "duration_seconds": duration, "frame_count": frame_count,
        "avg_frame_rate": video.get("avg_frame_rate", "0/0"),
        "r_frame_rate": video.get("r_frame_rate", "0/0"),
        "has_audio": any(stream.get("codec_type") == "audio" for stream in raw.get("streams", [])),
    }


def require_constant_frame_rate(source: Path, info: dict):
    """Check actual frame timestamps before applying an image-sequence overlay."""
    try:
        period = 1 / float(Fraction(info["avg_frame_rate"]))
    except (ValueError, ZeroDivisionError):
        raise ValueError("Cannot establish source frame rate") from None
    raw = json.loads(_run([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "v:0",
        "-show_frames", "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", str(source),
    ]))
    frames = raw.get("frames", [])
    if len(frames) != info["frame_count"]:
        raise ValueError("Cannot establish source frame timestamps")
    try:
        times = [float(frame["best_effort_timestamp_time"]) for frame in frames]
    except (KeyError, ValueError):
        raise ValueError("Cannot establish source frame timestamps") from None
    for index, timestamp in enumerate(times):
        if not math.isfinite(timestamp) or abs(timestamp - times[0] - index * period) > max(0.0001, period / 100):
            raise ValueError("Masked export requires constant-frame-rate footage; normalize a separate copy explicitly")


def _local_file(path, extensions, kind):
    path = Path(path).resolve(strict=True)
    if not path.is_file() or path.suffix.lower() not in extensions:
        raise ValueError(f"{kind} must be a local supported media file")
    return path


def _seconds(value, name):
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def _timestamp(seconds):
    total = round(seconds * 1000)
    return f"{total // 3600000:02}:{total // 60000 % 60:02}:{total // 1000 % 60:02},{total % 1000:03}"


def _write_captions(captions, duration, path):
    if not isinstance(captions, list) or len(captions) > 1000:
        raise ValueError("captions must be a list with at most 1000 entries")
    rows = []
    previous_start = -1
    for index, caption in enumerate(captions, 1):
        if not isinstance(caption, dict) or set(caption) != {"start", "end", "text"}:
            raise ValueError("Each caption requires start, end, and text")
        start = _seconds(caption["start"], "caption start")
        end = _seconds(caption["end"], "caption end")
        text = caption["text"]
        if start < 0 or end <= start or end > duration + 0.001 or start < previous_start:
            raise ValueError("Captions must be ordered and fit within the source duration")
        if not isinstance(text, str) or not text.strip() or len(text) > 500:
            raise ValueError("Caption text must contain 1–500 characters")
        if any(ord(char) < 32 and char not in "\n\t\r" for char in text):
            raise ValueError("Caption text contains unsupported control characters")
        # A caption is one text event, never additional SRT records or ASS commands.
        text = " ".join(text.split()).replace("{", "(").replace("}", ")")
        rows.append(f"{index}\n{_timestamp(start)} --> {_timestamp(end)}\n{text}\n")
        previous_start = start
    path.write_text("\n".join(rows), encoding="utf-8")


def _mask_input(directory, source, info):
    directory = Path(directory).resolve(strict=True)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("source_sha256") != file_sha256(source):
        raise ValueError("SAM masks belong to different source footage")
    for key in ("width", "height", "frame_count", "avg_frame_rate"):
        if manifest.get(key) != info[key]:
            raise ValueError(f"SAM mask {key} differs from source footage")
    if manifest.get("athlete_ids") != [1, 2]:
        raise ValueError("SAM masks require two explicitly tracked athlete IDs")
    if info["avg_frame_rate"] != info["r_frame_rate"]:
        raise ValueError("Masked export currently requires constant-frame-rate footage")
    require_constant_frame_rate(source, info)
    for index in range(info["frame_count"]):
        file = directory / f"{index:08d}.png"
        if not file.is_file() or file.is_symlink():
            raise ValueError(f"Missing mask frame {index}; correct the masks before export")
        with file.open("rb") as handle:
            header = handle.read(24)
        if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR" or struct.unpack(">II", header[16:24]) != (info["width"], info["height"]):
            raise ValueError(f"Invalid mask dimensions or PNG data in frame {index}")
    return directory


def render_lesson(source: Path, output: Path, options: dict | None = None) -> dict:
    """Export original footage with supplied captions and optional SAM2 overlays.

    Options: captions [{start,end,text}], masks_dir, music_path, music_volume
    (0..1; default .12), preserve_narration (bool; default true).
    Returned evidence describes a draft requiring a coach's review; it does not
    assert technical correctness or claim generated/retargeted motion.
    """
    options = dict(options or {})
    unknown = set(options) - {"captions", "masks_dir", "music_path", "music_volume", "preserve_narration"}
    if unknown:
        raise ValueError("Unknown coach options: " + ", ".join(sorted(unknown)))
    source = _local_file(source, {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpg"}, "Footage")
    output = Path(output).resolve()
    if output.suffix.lower() != ".mp4" or source == output or output.exists():
        raise ValueError("Output must be a new MP4 file, distinct from source footage")
    preserve = options.get("preserve_narration", True)
    if not isinstance(preserve, bool):
        raise ValueError("preserve_narration must be boolean")
    volume = _seconds(options.get("music_volume", 0.12), "music_volume")
    if not 0 <= volume <= 1:
        raise ValueError("music_volume must be between 0 and 1")
    info = probe_video(source)
    music = _local_file(options["music_path"], {".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg"}, "Music") if options.get("music_path") else None
    masks = _mask_input(options["masks_dir"], source, info) if options.get("masks_dir") else None
    output.parent.mkdir(parents=True, exist_ok=True)
    captions = options.get("captions", [])
    with tempfile.TemporaryDirectory(prefix="jq-coach-", dir=output.parent) as temporary:
        temporary = Path(temporary)
        rendered = temporary / "render.mp4"
        _write_captions(captions, info["duration_seconds"], temporary / "captions.srt")
        args = ["ffmpeg", "-v", "error", "-nostdin", "-n", "-protocol_whitelist", "file,pipe", "-i", str(source)]
        filters, video, next_input = [], "0:v:0", 1
        if masks:
            args += ["-protocol_whitelist", "file,pipe", "-framerate", info["avg_frame_rate"], "-start_number", "0", "-i", str(masks / "%08d.png")]
            filters.append(f"[0:v:0][{next_input}:v:0]overlay=shortest=1[masked]")
            video, next_input = "masked", next_input + 1
        if captions:
            filters.append(f"[{video}]subtitles=filename=captions.srt[captioned]")
            video = "captioned"
        audio = "0:a:0" if info["has_audio"] and preserve else None
        if music:
            args += ["-stream_loop", "-1", "-protocol_whitelist", "file,pipe", "-i", str(music)]
            filters.append(f"[{next_input}:a:0]volume={volume},atrim=duration={info['duration_seconds']},asetpts=PTS-STARTPTS[music]")
            if audio:
                filters.append(f"[{audio}][music]amix=inputs=2:duration=first:normalize=0[mixed]")
                audio = "mixed"
            else:
                audio = "music"
        if filters:
            args += ["-filter_complex", ";".join(filters)]
        args += ["-map", f"[{video}]" if video in {"masked", "captioned"} else video]
        if audio:
            args += ["-map", f"[{audio}]" if audio in {"music", "mixed"} else audio, "-c:a", "aac", "-b:a", "192k"]
        args += ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-movflags", "+faststart", "-map_metadata", "-1", str(rendered)]
        _run(args, cwd=temporary)
        actual = probe_video(rendered)
        try:
            fps = float(Fraction(info["avg_frame_rate"]))
        except (ValueError, ZeroDivisionError):
            fps = 25
        if any(actual[key] != info[key] for key in ("width", "height", "frame_count")) or abs(actual["duration_seconds"] - info["duration_seconds"]) > max(.1, 1 / max(fps, 1)):
            raise RuntimeError("Export changed source frame count or duration; output requires repair")
        # Same filesystem, atomic no-overwrite publication after validation.
        # A competing creator can never be removed by an unsuccessful export.
        os.link(rendered, output)
    return {
        "artifact": str(output), "sha256": file_sha256(output), "bytes": output.stat().st_size,
        "source_sha256": file_sha256(source), "source": info, "output": actual,
        "captions": len(captions), "sam_overlay": bool(masks), "music_mixed": bool(music),
        "motion_source": "original_coach_footage", "coach_review_required": True,
    }
