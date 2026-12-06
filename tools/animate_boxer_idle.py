"""Add movement to the published fixed-camera boxer clips using their native mocap.

Pass the published boxer clip folder from revision 8a2dff1, the native capture
reports named side.json and front.json, and a separate destination folder.
Use each 96-frame athletic-motion-20261118-final-nape-v1 boxing report. The tracked
head and wrist motion drives the extra bob. World-space sway is projected into
each camera. A gradual falloff through the hips keeps the legs and mat fixed.
"""

import argparse
import hashlib
import json
import math
import re
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

SOURCE = {
    "side": "72dae874fb75e2e4dec621ef48fdf122a1211a893ade053e9a5c091f9131d7ee",
    "front": "962a4cd9fa4efc1ad7e90a73e1093aee053d9286419887f0ae974a9f0b7eef6c",
}
ROLES = ("Attacker", "Defender")


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def camera_projector(state, width, height):
    numbers = re.findall(r"[XYZW]=(-?[\d.]+)", state["camera"])
    x, y, z, w, tx, ty, tz = map(float, numbers[:7])
    basis = np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )
    f = width / (2 * math.tan(math.radians(state["fov"]) / 2))

    def project(points):
        depth, right, up = ((points - (tx, ty, tz)) @ basis).T
        return np.column_stack(
            (width / 2 + f * right / depth, height / 2 - f * up / depth)
        )

    return project


def motion(captures, role, project):
    def joint(name):
        return np.array(
            [
                capture["state"]["roles"][role]["worldJoints"][name]
                for capture in captures
            ]
        )

    head = joint("head")
    hips = project(joint("pelvis"))
    knee = (project(joint("calf_l")) + project(joint("calf_r"))) / 2
    # Preserve the existing guard cadence. An independent slow weight transfer
    # prevents the two athletes from appearing to breathe in lockstep.
    phase = np.arange(len(head)) * 2 * math.pi / len(head)
    sway = np.sin(phase + (0 if role == "Attacker" else 2.1))
    forward = np.array([0.77, 0.64, 0.0])
    shifted = head + np.outer(sway, forward) * (1.1 if role == "Attacker" else 1.5)
    added_sway = project(shifted) - project(head)
    drive = 0.65 * project(head) + 0.175 * (
        project(joint("hand_l")) + project(joint("hand_r"))
    )
    # Smooth the additional motion across the seam as well as within the take.
    drive = (np.roll(drive, 1, axis=0) + 2 * drive + np.roll(drive, -1, axis=0)) / 4
    extension = 0.38 * (drive - drive.mean(axis=0)) + added_sway
    return extension, hips[:, 1], knee[:, 1]


def render(angle, source, report_dir, output):
    movie = source / ("fighter-" + angle + ".mp4")
    assert hashlib.sha256(movie.read_bytes()).hexdigest() == SOURCE[angle], movie
    report = json.loads((report_dir / (angle + ".json")).read_text(encoding="utf-8-sig"))
    assert report["spec"]["view"] == f"stance_boxing/fighter-{angle}"
    captures = report["captures"]
    assert [capture["frame"] for capture in captures] == list(range(96))
    cap = cv2.VideoCapture(str(movie))
    count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w, h = (
        int(cap.get(v)) for v in (cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT)
    )
    assert (count, w, h, cap.get(cv2.CAP_PROP_FPS)) == (96, 1280, 720, 30) and len(
        captures
    ) == count
    cap.release()
    project = camera_projector(captures[0]["state"], w, h)
    roles = [motion(captures, role, project) for role in ROLES]
    y, x = np.mgrid[:h, :w].astype(np.float32)
    # The two silhouettes do not overlap. The split is in the black space
    # between the near athlete's forward fist and the far athlete's hands.
    split = 605 if angle == "front" else 608
    left = 1 - smooth((x - split + 18) / 36)
    out = output / ("fighter-" + angle + ".mp4")
    args = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "yuv420p",
        "-s",
        f"{w}x{h}",
        "-r",
        "30",
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        "libx264",
        "-threads",
        "3",
        "-preset",
        "slow",
        "-crf",
        "16",
        "-g",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(out),
    ]
    decoder = [
        "ffmpeg",
        "-v",
        "error",
        "-threads",
        "2",
        "-i",
        str(movie),
        "-an",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "yuv420p",
        "-",
    ]
    with subprocess.Popen(decoder, stdout=subprocess.PIPE) as reader, subprocess.Popen(
        args, stdin=subprocess.PIPE
    ) as process:
        for i in range(count):
            raw = reader.stdout.read(w * h * 3 // 2)
            assert len(raw) == w * h * 3 // 2
            dx = np.zeros((h, w), np.float32)
            dy = np.zeros((h, w), np.float32)
            for (extension, hips, knees), actor in zip(roles, (left, 1 - left)):
                bound = min(knees[i], 472.0)
                shoulder = hips[i] - 42.0
                weight = actor * smooth((bound - y) / (bound - shoulder))
                dx += weight * extension[i, 0]
                dy += weight * extension[i, 1]
            mapping = cv2.convertMaps(x - dx, y - dy, cv2.CV_16SC2)
            chroma = cv2.convertMaps(
                (x[::2, ::2] - dx[::2, ::2]) * 0.5,
                (y[::2, ::2] - dy[::2, ::2]) * 0.5,
                cv2.CV_16SC2,
            )
            pixels = np.frombuffer(raw, np.uint8)
            planes = (
                pixels[: w * h].reshape(h, w),
                pixels[w * h : 5 * w * h // 4].reshape(h // 2, w // 2),
                pixels[5 * w * h // 4 :].reshape(h // 2, w // 2),
            )
            result = b"".join(
                cv2.remap(
                    plane, *maps, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE
                ).tobytes()
                for plane, maps in zip(planes, (mapping, chroma, chroma))
            )
            process.stdin.write(result)
            if i == count // 2:
                yuv = np.frombuffer(result, np.uint8).reshape(h * 3 // 2, w)
                poster = Image.fromarray(cv2.cvtColor(yuv, cv2.COLOR_YUV2RGB_I420))
                poster.save(out.with_suffix(".webp"), quality=92, method=6)
        assert not reader.stdout.read(1)
        process.stdin.close()
        assert reader.wait() == 0 and process.wait() == 0
    return {
        role: np.round(np.ptp(data[0], axis=0), 2).tolist()
        for role, data in zip(ROLES, roles)
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "reports", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    assert args.source.resolve() != args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    cv2.setNumThreads(2)
    for angle in SOURCE:
        print(angle, render(angle, args.source, args.reports, args.output), flush=True)
