"""Bake the player/rival ownership sheets consumed by src/unreal/clipSkin.js.

Run after packing the wardrobe and building ArmbarWebEditor. Requires NumPy,
Pillow and about 22 GB free for a private, isolated offscreen render.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import subprocess

import numpy as np
from PIL import Image, ImageChops

import render_copies
from render_studies import capture_specs
from render_storage import compact_capture, create_job, finish_render, prepare_frames, regular

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT.parents[1]
OUTPUT = ROOT / "public/assets/clip-face-tracks"
SCALE, COLUMNS = 4, 8


def capture(engine, scratch):
    # This pass must never resume from, or overwrite, a full-color movie.
    for folder in ("Binaries/Win64", "Config", "Content/Playback", "Source"):
        shutil.copytree(PROJECT / folder, scratch / folder, ignore=shutil.ignore_patterns("*.pdb"))
    shutil.copy2(PROJECT / "ArmbarWeb.uproject", scratch)
    copies = render_copies.mask_snapshot(scratch)
    local = scratch / "Local"
    (local / "Films").mkdir(parents=True)
    prepare_frames(local / "Films")
    # Match render_studies.py and the two default costumes. Only the skin
    # changes. The player stays red even when the blue gi leads the move.
    command = [str(engine / "Engine/Binaries/Win64/UnrealEditor-Cmd.exe"),
               str(scratch / "ArmbarWeb.uproject"), "-game", "-JQCapture",
               "-JQPlayer=original.fringe.none.lion.08090d.0.ff0000.17151a.f8fbff.f8fbff.d99b71",
               "-JQRival=tuya.curly-bob.none.phoenix.8b3ffc.0.00ff00.3b251b.112a58.112a58.b47a52",
               "-RenderOffscreen", "-unattended", "-NoSplash", "-NoSound", "-NoScreenMessages",
               "-NoVsync", "-windowed", "-ResX=1280", "-ResY=720", "-ForceRes", "-NoLiveCoding",
               "-NoLoadingScreen", "-stdout", "-FullStdOutLogOutput", f"-abslog={local / 'Studio.log'}",
               "-ExecCmds=DisableAllScreenMessages,r.ScreenPercentage 100,r.AntiAliasingMethod 1"]
    with (local / "capture.log").open("wb") as log:
        result = subprocess.run(command, cwd=scratch, stdout=log, stderr=subprocess.STDOUT,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise RuntimeError((local / "capture.log").read_text(errors="replace")[-2000:])
    return copies


def peak(score):
    # Strongest marker in this block or an adjacent block, within one frame.
    p = np.pad(score, 1)
    horizontal = np.maximum(np.maximum(p[:, :-2], p[:, 2:]), p[:, 1:-1])
    return np.maximum(np.maximum(horizontal[:-2], horizontal[2:]), horizontal[1:-1])


def coverage(signal, threshold):
    # Threshold BEFORE reducing so a fingertip a few pixels wide is retained.
    binary = signal.point([0] * threshold + [255] * (256 - threshold))
    return np.asarray(binary.reduce(SCALE))


def owners(image):
    r, g, b = image.split()
    red = coverage(ImageChops.subtract(r, ImageChops.lighter(g, b)), 97)
    green = coverage(ImageChops.subtract(g, ImageChops.lighter(r, b)), 55)
    # Small red stitches on the blue gi have no solid red block nearby.
    # Where the athletes touch, give the block to the one covering more pixels.
    red = np.where(peak(red) > 135, red, 0)
    return np.where(red > green, 1, np.where(green > 0, 2, 0)).astype("uint8")


def bake(source, spec, output):
    count, width, height = spec["frames"], spec["width"], spec["height"]
    size = width * height * 4
    if regular(source).st_size != count * size:
        raise ValueError(f"Wrong frame count or resolution in {source.name}")
    w, h = width // SCALE, height // SCALE
    rows = (count + COLUMNS - 1) // COLUMNS
    sheet = np.zeros((rows * h, COLUMNS * w), dtype="uint8")
    with source.open("rb") as stream:
        for frame in range(count):
            image = Image.frombytes("RGB", (width, height), stream.read(size), "raw", "BGRX")
            x, y = frame % COLUMNS * w, frame // COLUMNS * h
            sheet[y:y+h, x:x+w] = owners(image)
    if not (np.any(sheet == 1) and np.any(sheet == 2)):
        raise ValueError(f"Missing actor markers in {source.name}")
    indexed = Image.fromarray(sheet).convert("P")
    indexed.putpalette([value for value in (0, 85, 170, 255) for _ in range(3)])
    with output.open("xb") as stream:
        indexed.save(stream, format="PNG", bits=2, optimize=True)
    compact_capture(source, count * size)
    print(f"Baked {output.name} ({count} frames)", flush=True)


def build(scratch):
    studies = capture_specs()
    films = scratch / "Local/Films"
    staging = scratch / "Staged"
    staging.mkdir()
    jobs = []
    with ThreadPoolExecutor(2) as pool:
        for spec in studies:
            for side in ("fighter", "opponent"):
                name = f"{spec['slug']}-{side}"
                source = films / f"{name}.bgra"
                output = staging / f"skin-study-{name}.png"
                if source.resolve().parent != films.resolve() or output.resolve().parent != staging.resolve():
                    raise ValueError(name)
                jobs.append((pool.submit(bake, source, spec, output), output))
        for job, _ in jobs:
            job.result()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    finish_render(scratch, OUTPUT, [output.name for _, output in jobs])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", type=Path, default=Path.home() / "Epic Games/UE_5.9")
    args = parser.parse_args()
    scratch = create_job()
    print(f"Private render folder: {scratch}", flush=True)
    copies = capture(args.engine.resolve(), scratch)
    build(scratch)
    render_copies.finish(copies)
