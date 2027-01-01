"""Capture both performer assignments in UE, then encode their in-game films."""
import argparse
import json
import os
from pathlib import Path
import struct
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

from render_storage import (checked_dir, compact_capture, create_job, finish_render,
                            prepare_frames, regular)

project = Path(__file__).resolve().parents[1]
root = project.parents[1]
local = project / "Local"
frames = local / "Films"
dest = root / "public/assets/unreal-studies"
manifest = root / "src/unreal/techniqueStudies.json"


def capture_specs():
    specs = json.loads(manifest.read_text(encoding="utf8"))
    # The mounted study has its own pins. Match the original playback clock
    # even on the first render, before mountedStudy.json exists.
    original = json.loads(manifest.with_name("straightArmLockFilm.json").read_text(encoding="utf8"))[0]
    specs.append({"slug": "straight-armlock-mount",
                  **{key: original[key] for key in ("frames", "fps", "width", "height")}})
    return specs


def encode(name, spec, source, output_dir=None):
    video = (output_dir or dest) / f"{name}.mp4"
    poster = (output_dir or dest) / f"{name}.webp"
    size = spec["frames"] * spec["width"] * spec["height"] * 4
    if regular(source).st_size != size:
        raise ValueError(f"Incomplete capture: {source}")
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-n", "-f", "rawvideo",
               "-pix_fmt", "bgra", "-video_size", f"{spec['width']}x{spec['height']}",
               "-framerate", str(spec["fps"]), "-i", str(source)]
    subprocess.run(command + ["-an", "-frames:v", str(spec["frames"]), "-c:v", "libx264",
                              "-pix_fmt", "yuv420p", "-threads", "4", "-crf", "17",
                              "-preset", "fast", "-movflags", "+faststart", str(video)],
                   check=True)
    subprocess.run(command + ["-frames:v", "1", "-quality", "90", str(poster)], check=True)
    compact_capture(source, size)
    print(f"Encoded {name}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", type=Path, default=Path.home() / "Epic Games/UE_5.9")
    parser.add_argument("--resume", action="store_true", help="Reuse completed raw captures")
    args = parser.parse_args()
    executable = args.engine / "Engine/Binaries/Win64/UnrealEditor-Cmd.exe"
    specs = capture_specs()
    dest.mkdir(exist_ok=True, parents=True)
    checked_dir(project)
    local.mkdir(exist_ok=True)
    checked_dir(local)
    frames.mkdir(exist_ok=True)
    checked_dir(frames)
    todo = {}
    retained = []
    for spec in specs:
        for side in ["fighter", "opponent"]:
            name = f"{spec['slug']}-{side}"
            source = frames / f"{name}.bgra"
            if source.resolve().parent != frames.resolve():
                raise ValueError(name)
            if os.path.lexists(source):
                if not args.resume:
                    raise FileExistsError(f"Move previous raw captures from {frames} or use --resume")
                if regular(source).st_size != spec["frames"] * spec["width"] * spec["height"] * 4:
                    raise FileExistsError(f"Kept incomplete capture: {source}")
                retained.append((spec, source))
            todo[name] = (spec, source)
    needs_editor = len(retained) != len(todo)
    if needs_editor:
        # Older editors compare against the packed take, independent of the manifest.
        for source in frames.glob("*.bgra"):
            if source.stem not in todo:
                raise FileExistsError(f"Kept unrecognized capture: {source}")
        for spec, source in retained:
            take = project / "Content/Playback" / (spec["slug"] + ".take")
            with take.open("rb") as stream:
                magic, version, count = struct.unpack("<4sII", stream.read(12))
            if (magic != b"JQAB" or version not in (1, 2) or count != spec["frames"]
                    or regular(source).st_size != 1280 * 720 * 4 * count):
                raise FileExistsError(f"Capture no longer matches {take}. Kept {source}")
    prepare_frames(frames)
    job_dir = create_job()
    staging = job_dir / "Staged"
    staging.mkdir()
    print(f"Private render folder: {job_dir}", flush=True)
    expected = [f"{name}.{suffix}" for name in todo for suffix in ("mp4", "webp")]
    command = [str(executable), str(project / "ArmbarWeb.uproject"), "-game", "-JQCapture",
               "-RenderOffscreen", "-unattended", "-NoSplash", "-NoSound", "-NoScreenMessages",
               "-NoVsync", "-windowed", "-ResX=1280", "-ResY=720", "-ForceRes", "-NoLiveCoding",
               "-NoLoadingScreen", "-stdout", "-FullStdOutLogOutput", f"-abslog={job_dir / 'Studio.log'}",
               "-ExecCmds=DisableAllScreenMessages,r.ScreenPercentage 100,r.AntiAliasingMethod 1"]
    jobs = []
    with (job_dir / "capture.log").open("xb") as log, ThreadPoolExecutor(2) as pool:
        capture = None
        if needs_editor:
            capture = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT,
                                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        while todo:
            stopped = capture is None or capture.poll() is not None
            for name, (spec, source) in list(todo.items()):
                size = spec["frames"] * spec["width"] * spec["height"] * 4
                if source.exists() and source.stat().st_size == size:
                    # Unreal closes its exclusive handle at the start of the next tick.
                    try:
                        with source.open("rb"):
                            pass
                    except PermissionError:
                        continue
                    jobs.append(pool.submit(encode, name, spec, source, staging))
                    del todo[name]
            if stopped:
                break
            time.sleep(1)
        result = capture.wait() if capture else 0
        if result or todo:
            raise RuntimeError(f"Unreal exited {result}, {len(todo)} missing films. See {job_dir / 'capture.log'}")
        for job in jobs:
            job.result()
    finish_render(job_dir, dest, expected)
    print("Refresh mounted film pins with node tools/publish_straight_arm_lock_film.mjs --pin-study")


if __name__ == "__main__":
    main()
