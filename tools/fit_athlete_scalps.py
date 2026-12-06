"""Measure the bald scalp of each fighter in the registered 900 x 1760 front view.

Run after building the native bald plates. The four measurements map one
scalp to another by scaling around the crown's height and the temples' center.
Only the head silhouette is used, so changing skin tone or eyebrows has no
effect on the feature being measured.
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets/unreal-athlete"
DATA = ROOT / "src/unreal"


def bald_plate(face):
    if face not in ("original", "dean"):
        return Image.open(ASSETS / "hair-bases" / face / "base.webp").convert("RGB")
    athlete = ASSETS / "athlete-01"
    base = "front-base.webp" if face == "original" else "heads/base-dean.webp"
    image = Image.open(athlete / base).convert("RGB")
    patch = Image.open(athlete / "heads" / f"{face}-shaved-black-none.webp").convert("RGBA")
    image.paste(patch, (261, 0), patch)
    return image


def skull_outline(image, threshold=10):
    if image.size != (900, 1760):
        raise ValueError(f"Expected registered 900 x 1760 plate, got {image.size}")
    # The native passes use a uniform studio background. Sample both sides
    # of the head on each row to remove small codec/background variations.
    rgb = np.asarray(image.crop((260, 0, 590, 230))).astype(float)
    matte = np.median(np.concatenate((rgb[:, :16], rgb[:, -16:]), axis=1), axis=1)
    mask = np.max(np.abs(rgb - matte[:, None]), axis=2) > threshold
    occupied = mask.sum(axis=1) >= 10
    if not occupied.any():
        raise ValueError("No scalp silhouette")
    top = int(np.flatnonzero(occupied)[0])
    left = 260 + np.argmax(mask, axis=1)
    right = 590 - np.argmax(mask[:, ::-1], axis=1)
    return top, left, right


def scalp_frame(outline):
    top, left, right = outline
    # Moving down either side of the bald head, the edge becomes nearly
    # vertical at the temple, then flares out at the first edge of the ear.
    # Measure the two ears separately to allow the head's slight rotation.
    rows = np.arange(top + 65, min(top + 126, len(left) - 5))
    ears = []
    for edge in (-left, right):
        outward = edge[rows + 3] - edge[rows - 2]
        approach = (edge[rows - 3] - edge[rows - 11]) * (5 / 8)
        ears.append(int(rows[np.argmax(outward - approach)]))
    height = float(np.mean(ears) - top)
    # Span immediately above the ears, away from both the ears themselves
    # and the rounder part of the crown. Several rows resist one-pixel noise.
    start, end = (round(top + height * f) for f in (0.79, 0.89))
    lo = float(np.median(left[start:end]))
    hi = float(np.median(right[start:end]))
    if not (15 <= top < 90 and 120 < hi - lo < 190 and 65 <= height <= 125):
        raise ValueError(f"Unexpected scalp geometry {(top, lo, hi, height)}")
    return dict(cx=(lo + hi) / 2, top=top, width=hi - lo, height=height)


def cropped_edges(outline, frame, levels):
    # Clamp the very first few pixels, where the rounded silhouette narrows
    # down to one point, and stop before the ears widen it abruptly. Above
    # and below that scalp region, ease back to ordinary whole-head scaling.
    ys = frame["top"] + np.clip(levels, .05, .90) * frame["height"]
    weight = np.clip((levels + .13) / .13, 0, 1) * np.clip((1.25 - levels) / .35, 0, 1)
    edges = []
    for side, edge in zip((-.5, .5), outline[1:]):
        edge = np.convolve(edge, [0.25, 0.5, 0.25], "same")
        measured = np.interp(ys, np.arange(len(edge)) + .5, edge)
        nominal = frame["cx"] + frame["width"] * side
        edges.append(nominal + weight * (measured - nominal))
    return edges


def fitted_sprite(sprite, box, donor, target, output_box):
    x0, y0, width, height = output_box
    dx, dy, dw, dh = box
    if sprite.size != (dw, dh):
        raise ValueError(f"Sprite size {sprite.size} disagrees with placement {box}")
    source_frame, source_outline = donor
    target_frame, target_outline = target
    if donor is target:
        result = Image.new("RGBA", (width, height))
        result.paste(sprite, (dx - x0, dy - y0))
        return result
    # Convert the top and bottom of each output scanline into source sprite
    # pixels. Projecting through both bald contours fits the same hair to a
    # broad dome or a narrower crown, preserving its own taper and hairline.
    ys = np.arange(y0, y0 + height + 1)
    levels = (ys - target_frame["top"]) / target_frame["height"]
    ys_in = source_frame["top"] + levels * source_frame["height"] - dy
    dst_l, dst_r = cropped_edges(target_outline, target_frame, levels)
    src_l, src_r = cropped_edges(source_outline, source_frame, levels)
    scale = (src_r - src_l) / (dst_r - dst_l)
    left = src_l + (x0 - dst_l) * scale - dx
    right = left + width * scale
    strips = [
        ((0, y, width, y + 1),
         (left[y], ys_in[y], left[y + 1], ys_in[y + 1],
          right[y + 1], ys_in[y + 1], right[y], ys_in[y]))
        for y in range(height)
    ]
    return sprite.transform((width, height), Image.Transform.MESH, strips, Image.Resampling.BICUBIC)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--available", action="store_true",
                        help="measure and fit just the currently available bald plates")
    args = parser.parse_args()
    faces = ["original", "dean", *json.loads((DATA / "athletePresetFronts.json").read_text())]
    fits = {}
    for face in faces:
        try:
            outline = skull_outline(bald_plate(face))
            fits[face] = (scalp_frame(outline), outline)
        except FileNotFoundError:
            if not args.available:
                raise
        except ValueError as error:
            raise ValueError(f"{face}: {error}") from error
    rows = [f"  {json.dumps(face)}: {json.dumps(frame)}" for face, (frame, _) in fits.items()]
    (DATA / "athleteScalps.json").write_text("{\n" + ",\n".join(rows) + "\n}\n", encoding="utf-8")
    config = json.loads((DATA / "athleteHairFit.json").read_text())
    sprites = json.loads((DATA / "athleteHairSprites.json").read_text())
    for style in config["styles"]:
        source = sprites[style]
        if source["sourceFace"] not in fits and args.available:
            continue
        donor = fits[source["sourceFace"]]
        sprite = Image.open(ASSETS / "hairstyles" / f"{style}.webp").convert("RGBA")
        for face, target in fits.items():
            result = fitted_sprite(sprite, source["box"], donor, target, config["box"])
            left, top, right, bottom = result.getchannel("A").getbbox() or (0, 0, 0, 0)
            if left <= 0 or right >= result.width or bottom <= top or bottom >= result.height:
                raise ValueError(f"{face}/{style}: empty or clipped fitted hair")
            dest = ASSETS / "hairstyles/fitted" / face
            dest.mkdir(parents=True, exist_ok=True)
            result.save(dest / f"{style}.webp", lossless=True, method=5)


if __name__ == "__main__":
    main()
