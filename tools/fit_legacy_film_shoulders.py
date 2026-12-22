"""Fit the two registered arm-lock renders and the side-view double leg.

Pass the original films, double-leg poster and occlusion sheet from 9f1246b in one folder.
The matching private armbar.glb stays in unreal/ArmbarWeb/Local. The 3D
study determines the motion. The two registered films retain their own
camera, face plates, cloth textures and hand occlusions.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image

from build_takedown_body_plates import body_locations, cloth_masks

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "public/assets"
SHAPE = (720, 1280)
SOURCES = {
    "fighter-5e304e32efcb.mp4": "5e304e32efcb6233328bcfc32bbdd979bc3ed6574d83a72cbde38b347263e733",
    "opponent-74dcd4121fb6.mp4": "74dcd4121fb6c7fe9e800d302cbf5c68748d8c6ed11c30a9babca598de1f9ed0",
    "fighter-side.mp4": "7f382d14aba50babfa33d7476d02962adcb1794b2464792c25952d0c368c464a",
    "fighter-side.webp": "10c68614e23cff5ace444ab8341decd052d58c0853d29e179c445e246c876ded",
    "double-leg-occlusion.webp": "14cdd3948299b910140bf1a525a23a9df56c7f7234b96bded42c6cada5db9490",
}


def mounted_tracks():
    """Project the actual fitted socket travel into the original Maya shot."""
    sys.path.insert(0, str(ROOT / "unreal/ArmbarWeb/Tools"))
    from pack_armbar import Armbar, ROOT as project
    from pack_studies import joints, MOUNT
    from library_motion import ease
    rig = Armbar(project / "Local/armbar.glb")
    files = json.loads((ROOT / "src/unreal/studyAssets.json").read_text())
    data = gzip.decompress((ART / "study-cast" / files["take-" + MOUNT]).read_bytes())
    take = np.frombuffer(data, "<f4", offset=104 + 321*16).reshape(321, 134, 3, 4)
    before = joints(rig, rig.palette()).reshape(321, 2, 65, 3)
    after = joints(rig, take).reshape(321, 2, 65, 3)
    marks = np.load(Path(__file__).with_name("straight_arm_lock_body_landmarks.npz"))
    pixels = np.stack((marks["upper"], marks["lower"]), axis=1) * .25
    # Calibrate a single weak perspective projection over both skeletons.
    # The stored camera observations locate each cap to quarter-pixel precision.
    xyz = before[:, :, [6, 7, 8, 30, 31, 32, 53]].reshape(-1, 3)
    xy = pixels[:, :, [5, 6, 10, 20, 21, 25, 1]].reshape(-1, 2)
    model = np.column_stack([xyz, np.ones(len(xyz))])
    camera = np.linalg.lstsq(model, xy, rcond=None)[0]
    if np.median(np.linalg.norm(model @ camera - xy, axis=1)) > 5:
        raise ValueError("The source shot and the registered study no longer match")
    motion = (after - before)[:, :, [6, 30]] @ camera[:3]
    # Respect the smaller silhouette of the source gi and feather the
    # translation out toward the anchored elbow.
    travel = ease(motion, 3) * .82
    return pixels[:, :, [5, 20]], pixels[:, :, [6, 21]], travel


def ramp(x):
    t = np.clip(x, 0, 1)
    return t*t*(3 - 2*t)


def masks(names):
    """Protect pixels already registered to the face and crossing hands."""
    sheets = []
    for name in names:
        track = json.loads((ROOT / f"src/unreal/clipFaceTracks/{name}.json").read_text())
        # The takedown foreground includes the white shoulder. Carry that
        # plate with the sleeve when recording the fitted preview below.
        for kind in (("cleanup",) if name == "double-leg" else ("cleanup", "occlusion")):
            spec = track[kind]
            sheet = Image.open(ROOT / "public" / spec["src"][1:]).convert("RGBA")
            sheets.append((spec, np.asarray(sheet.getchannel("A"))))

    def at(n):
        guard = np.zeros(SHAPE, bool)
        for spec, alpha in sheets:
            if "cells" in spec:
                x, y, w, h, left, top = spec["cells"][n]
            elif spec["origins"][n]:
                left, top = spec["origins"][n]
                w, h, cols = spec["tileWidth"], spec["tileHeight"], spec["columns"]
                x, y = n % cols * w, n // cols * h
            else:
                continue
            if w and h:
                guard[top:top+h, left:left+w] |= alpha[y:y+h, x:x+w] > 12
        return guard
    return at


def accumulate(offsets, jacket, protected, center, travel, elbow=None):
    """Move the visible sleeve, fading to zero at contact and at the elbow."""
    if np.linalg.norm(travel) < .1:
        return
    x, y = np.rint(center).astype(int)
    left, top = max(0, x - 132), max(0, y - 132)
    crop = np.s_[top:y+132, left:x+132]
    cloth = jacket[crop]
    if not cloth.any():
        return
    v, u = np.indices(cloth.shape, dtype="f")
    dx, dy = u + left - center[0], v + top - center[1]
    weight = 1 - ramp((np.hypot(dx, dy) - 18) / 89)
    if elbow is not None:
        # When the arm points toward the camera its elbow may obscure the cap.
        weight *= ramp((np.hypot(u + left - elbow[0], v + top - elbow[1]) - 18) / 48)
    # Move enough background to carry the antialiased silhouette. Never
    # sample the opponent, exposed skin, or a registered face plate.
    blocked = protected[crop]
    distance = cv2.distanceTransform((~blocked).astype("uint8"), cv2.DIST_L2, 5)
    weight *= ramp((distance - 1) / ((12 if elbow is None else 25) + np.linalg.norm(travel)))
    edge = cv2.distanceTransform((~cloth).astype("uint8"), cv2.DIST_L2, 5)
    weight *= 1 - ramp((edge - 6) / (26 + np.linalg.norm(travel)))
    weight = cv2.GaussianBlur(weight.astype("f"), (0, 0), 6)
    weight = np.minimum(weight, np.maximum(0, distance - 2) / (np.linalg.norm(travel) + 1))
    offsets[crop] += weight[:, :, None] * travel


def arm_lock(rgb, n, protected, tracks):
    a, b = [frame.astype("int16") for frame in rgb]
    delta = (a - b).sum(2)
    skin = (a[:, :, 0] - a[:, :, 2] > 13) & (b[:, :, 0] - b[:, :, 2] > 13)
    offsets = np.zeros((*SHAPE, 2), "f")
    centers, elbows, travel = tracks
    for actor, signed in enumerate((delta, -delta)):
        cloth = (signed > 36) & ~skin
        blocked = protected | skin | (signed < -28)
        for side in (0, 1):
            accumulate(offsets, cloth, blocked, centers[n, actor, side],
                       travel[n, actor, side], elbows[n, actor, side])
    return offsets


def double_leg(rgb, n, protected):
    # One shoulder is visible in profile for each athlete. The old draft
    # has its own 30 fps shot and does not follow the 24 fps study clock.
    # Key the amount of relaxation through the shot, lift and landing.
    locations = body_locations("double-leg", n)
    clothes, _ = cloth_masks(rgb, "double-leg", None)
    red, green, blue = rgb.astype("int16").transpose(2, 0, 1)
    skin = (red - blue > 9) & (red - green > 3)
    offsets = np.zeros((*SHAPE, 2), "f")
    for role, partner, forward, keys in [
        ("white", "blue", 1, [(0, 12), (21, 12), (31, 9), (41, 0),
                              (68, 0), (77, 6), (95, 9), (111, 7), (125, 7)]),
        ("blue", "white", -1, [(0, 14), (30, 14), (44, 10), (56, 13),
                               (66, 11), (73, 7), (86, 0), (125, 0)]),
    ]:
        shoulder, hip, _ = locations[role]
        amount = np.interp(n, *zip(*keys))
        down = hip - shoulder
        down /= np.linalg.norm(down)
        # Roll toward the guard while letting the cap settle along the trunk.
        direction = .63 * down + .78 * forward * np.array([down[1], -down[0]])
        blocked = protected | skin | (clothes[partner] != 0)
        accumulate(offsets, clothes[role] != 0, blocked, shoulder, direction * amount)
    return offsets


def fit(plane, offsets):
    v, u = np.indices(plane.shape[:2], dtype="f")
    return cv2.remap(plane, u - offsets[:, :, 0], v - offsets[:, :, 1],
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def move_foreground(atlas, sheet, n, offsets):
    """Carry the sleeve in front of a selected head along with the base gi."""
    if not sheet["origins"][n]:
        return
    left, top = sheet["origins"][n]
    w, h, cols = sheet["tileWidth"], sheet["tileHeight"], sheet["columns"]
    x, y = n % cols * w, n // cols * h
    tile = atlas[y:y+h, x:x+w]
    if not tile[:, :, 3].any():
        return
    rgba = tile.astype("f")
    rgba[:, :, :3] *= rgba[:, :, 3:] / 255
    moved = fit(rgba, offsets[top:top+h, left:left+w])
    moved[:, :, :3] *= 255 / np.maximum(1, moved[:, :, 3:])
    tile[:] = np.rint(moved.clip(0, 255)).astype("uint8")


def encode(sources, outputs, frames, fps, field):
    # Remap the decoded luma and chroma planes directly. Keep the source
    # transfer characteristics and use the same offsets for both colorways.
    readers, writers = [], []
    for path in sources:
        readers.append(subprocess.Popen(["ffmpeg", "-v", "error", "-nostdin", "-i", str(path),
                        "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], stdout=subprocess.PIPE))
    for path in outputs:
        colors = ["-colorspace", "bt709", "-color_range", "tv"] if fps == 24 else []
        writers.append(subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo",
                        "-pix_fmt", "yuv420p", "-s", "1280x720", "-r", str(fps), "-i", "-",
                        "-an", "-c:v", "libx264", "-threads", "4", "-crf", "14", "-preset", "medium",
                        *colors, "-movflags", "+faststart", str(path)], stdin=subprocess.PIPE))
    try:
        for n in range(frames):
            yuv = [np.frombuffer(r.stdout.read(1280*1080), "uint8").reshape(1080, 1280) for r in readers]
            rgb = [cv2.cvtColor(p, cv2.COLOR_YUV2RGB_I420) for p in yuv]
            offsets = field(rgb, n)
            small = cv2.resize(offsets, (640, 360), interpolation=cv2.INTER_AREA) * .5
            for p, w in zip(yuv, writers):
                w.stdin.write(fit(p[:720], offsets).tobytes())
                for uv in p[720:].reshape(2, 360, 640):
                    w.stdin.write(fit(uv, small).tobytes())
    finally:
        for w in writers:
            w.stdin.close()
        for r in readers:
            r.stdout.close()
    for process in readers + writers:
        if process.wait():
            raise RuntimeError("Legacy film conversion failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(2)
    if args.source.resolve() == args.out.resolve():
        raise ValueError("Choose a separate output folder")
    for filename, digest in SOURCES.items():
        if hashlib.sha256((args.source / filename).read_bytes()).hexdigest() != digest:
            raise ValueError("Expected registered source " + filename)
    args.out.mkdir(exist_ok=True, parents=True)
    movies = [args.source / name for name in SOURCES if name.endswith(".mp4")]
    centers = mounted_tracks()
    guard = masks(["film-fighter", "film-opponent"])
    encode(movies[:2], [args.out / "fighter.mp4", args.out / "opponent.mp4"], 321, 24,
           lambda rgb, n: arm_lock(rgb, n, guard(n), centers))
    guard = masks(["double-leg"])
    track = json.loads((ROOT / "src/unreal/clipFaceTracks/double-leg.json").read_text())
    sheet = track["occlusion"]
    atlas = np.array(Image.open(args.source / "double-leg-occlusion.webp").convert("RGBA"))

    def side_view(rgb, n):
        offsets = double_leg(rgb[0], n, guard(n))
        move_foreground(atlas, sheet, n, offsets)
        return offsets

    encode(movies[2:], [args.out / "fighter-side.mp4"], 126, 30, side_view)
    Image.fromarray(atlas).save(args.out / "double-leg-occlusion.webp", lossless=True)
    poster = np.asarray(Image.open(args.source / "fighter-side.webp").convert("RGB"))
    Image.fromarray(fit(poster, double_leg(poster, 63, guard(63)))).save(
        args.out / "fighter-side.webp", lossless=True)


if __name__ == "__main__":
    main()
