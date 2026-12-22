"""Capture both performer assignments in UE, then encode their in-game films."""
import argparse
import json
from pathlib import Path
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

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


def encode(name, spec, source):
    video = dest / f"{name}.mp4"
    poster = dest / f"{name}.webp"
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "rawvideo",
               "-pix_fmt", "bgra", "-video_size", f"{spec['width']}x{spec['height']}",
               "-framerate", str(spec["fps"]), "-i", str(source)]
    subprocess.run(command + ["-an", "-frames:v", str(spec["frames"]), "-c:v", "libx264",
                              "-pix_fmt", "yuv420p", "-threads", "4", "-crf", "17",
                              "-preset", "fast", "-movflags", "+faststart", str(video)],
                   check=True)
    subprocess.run(command + ["-frames:v", "1", "-quality", "90", str(poster)], check=True)
    print(f"Encoded {name}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", type=Path, default=Path.home() / "Epic Games/UE_5.9")
    parser.add_argument("--resume", action="store_true", help="Reuse completed raw captures")
    args = parser.parse_args()
    executable = args.engine / "Engine/Binaries/Win64/UnrealEditor-Cmd.exe"
    specs = capture_specs()
    dest.mkdir(exist_ok=True, parents=True)
    frames.mkdir(exist_ok=True, parents=True)
    todo = {}
    for spec in specs:
        for side in ["fighter", "opponent"]:
            name = f"{spec['slug']}-{side}"
            source = frames / f"{name}.bgra"
            if source.resolve().parent != frames.resolve():
                raise ValueError(name)
            if not args.resume and source.exists():
                raise FileExistsError(f"Move previous raw captures from {frames} or use --resume")
            todo[name] = (spec, source)
    command = [str(executable), str(project / "ArmbarWeb.uproject"), "-game", "-JQCapture",
               "-RenderOffscreen", "-unattended", "-NoSplash", "-NoSound", "-NoScreenMessages",
               "-NoVsync", "-windowed", "-ResX=1280", "-ResY=720", "-ForceRes", "-NoLiveCoding",
               "-NoLoadingScreen", "-stdout", "-FullStdOutLogOutput", f"-abslog={local / 'Studio.log'}",
               "-ExecCmds=DisableAllScreenMessages,r.ScreenPercentage 100,r.AntiAliasingMethod 1"]
    jobs = []
    with (local / "capture.log").open("wb") as log, ThreadPoolExecutor(2) as pool:
        capture = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        while todo:
            stopped = capture.poll() is not None
            for name, (spec, source) in list(todo.items()):
                size = spec["frames"] * spec["width"] * spec["height"] * 4
                if source.exists() and source.stat().st_size == size:
                    # Unreal closes its exclusive handle at the start of the next tick.
                    try:
                        with source.open("rb"):
                            pass
                    except PermissionError:
                        continue
                    jobs.append(pool.submit(encode, name, spec, source))
                    del todo[name]
            if stopped:
                break
            time.sleep(1)
        result = capture.wait()
        if result or todo:
            raise RuntimeError(f"Unreal exited {result}, {len(todo)} missing films. See Local/capture.log")
        for job in jobs:
            job.result()
    print("Refresh mounted film pins with node tools/publish_straight_arm_lock_film.mjs --pin-study")


if __name__ == "__main__":
    main()
