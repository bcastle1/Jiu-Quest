"""Fit the legacy shoulder caps to their registered native wardrobe poses.

Run with the private layers directory produced by build_stance_wardrobe.py.
Only the sampled inverse fields and lookup table enter the web distribution.
"""
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "src/unreal"
WIDTH, HEIGHT, STEP = 1620, 1080, 6
Y, X = np.mgrid[:HEIGHT + 1:STEP, :WIDTH + 1:STEP]


def ramp(start, end, value):
    t = np.clip((value - start) / (end - start), 0, 1)
    return t * t * (3 - 2 * t)


def shoulder_field(actors):
    """Project the shoulder roll in each camera, holding head, elbow and wrist."""
    field = np.zeros((*X.shape, 2))
    clearance = np.ones(X.shape)
    for actor in actors.values():
        j = {key: np.asarray(point[:2]) for key, point in actor["joints"].items()}
        arms = [j["upperarm_l"], j["upperarm_r"]]
        size = np.linalg.norm(np.mean(arms, axis=0) - j["pelvis"])
        neck = j["neck_01"]

        def distance(point):
            return np.hypot(X - point[0], Y - point[1]) / size

        across = (X - neck[0]) / size
        free = ramp(.05, .39, np.abs(across)) * ramp(.24, .45, distance(j["head"]))
        for side in ("l", "r"):
            # A raised hand can project over the other fighter's sleeve.
            clearance *= ramp(.16, .38, distance(j["hand_" + side]))
            free *= ramp(.10, .35, distance(j["lowerarm_" + side]))
        # In profile the projected shoulders can coincide. Use the stronger
        # influence at each sample so the two sleeves never double the drop.
        for arm in arms:
            center = arm + size * np.array([0, -.10])
            weight = free * (1 - ramp(.22, .68, distance(center)))
            drop = size * .085 * weight
            take = drop > -field[:, :, 1]
            field[take, 0] = .31 * np.sign(across[take]) * drop[take]
            field[take, 1] = -drop[take]
    field *= clearance[:, :, None]
    # Soften changes of direction where a forearm crosses the upper sleeve.
    for axis in (0, 1):
        field = np.apply_along_axis(lambda row: np.convolve(row, [1, 4, 6, 4, 1], "same") / 16, axis, field)
    return field


def encode(field, scale):
    rgb = np.full((*X.shape, 3), 128, np.uint8)
    values = np.rint(128 + field / scale)
    if values.min() < 0 or values.max() > 255:
        raise ValueError("Shoulder fit exceeds the displacement range")
    rgb[:, :, :2] = values
    return rgb


def build(layers):
    shots = (OUTPUT / "standingMotion.data.js").read_text().splitlines()[2:-1]
    receipts = json.loads((ROOT / "tools/standing_motion_receipts.json").read_bytes())["shots"]
    fields = {}
    for row in shots:
        shot = json.loads(row.rstrip(","))
        camera = shot["camera"]
        key = f"{shot['moveId']}/{shot['performerSide']}-{camera}"
        for pose in shot.get("keys", [shot]):
            frame = pose.get("sourceFrame", 0)
            name = pose["wardrobe"]["base"].rsplit("/", 1)[1] if pose.get("wardrobe") else camera
            stem = name.split("-body-")[0] if pose.get("wardrobe") else "reference-" + camera
            source = json.loads((layers / (stem + "-source.json")).read_bytes())
            if receipts[key]["matchedWardrobeFrames"][str(frame)] != source["nativeResultSha256"]:
                raise ValueError(f"Wrong shoulder registration for {key} frame {frame}")
            if name not in fields:
                fields[name] = shoulder_field(json.loads((layers / (stem + "-register.json")).read_bytes()))

    # The neutral snapshot is a layered DOM image. Its SVG filter uses relative
    # dimensions, whereas the animation sampler consumes pixels on both axes.
    reference = encode(fields["side"], .06 * np.array([WIDTH, HEIGHT]) / 255)
    Image.fromarray(reference).save(OUTPUT / "standingShoulderReference.png", optimize=True)
    cols, rows = 6, (len(fields) + 5) // 6
    h, w = X.shape
    atlas = np.full((rows * h, cols * w, 3), 128, np.uint8)
    index = {}
    for i, (name, field) in enumerate(sorted(fields.items())):
        tile = encode(field, .25)
        x, y = i % cols * w, i // cols * h
        atlas[y:y+h, x:x+w] = tile
        iy, ix = np.where(tile[:, :, 1] != 128)
        box = [int(n) for n in (ix.min()-1, iy.min()-1, ix.max()+1, iy.max()+1)]
        index[name] = [x, y, *[n * STEP for n in box]]
    Image.fromarray(atlas).save(OUTPUT / "standingShoulders.png", optimize=True)
    text = "{\n" + ",\n".join(f'  "{key}": {value}' for key, value in index.items()) + "\n}\n"
    (OUTPUT / "standingShoulders.json").write_text(text, encoding="utf8", newline="\n")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
