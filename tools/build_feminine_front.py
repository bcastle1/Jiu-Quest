"""Refit the registered 900 x 1760 Unreal front plates for the selected fighters.

Run with Python, Pillow and NumPy. All inputs are the checked-in original plates.
The gi uses additive color passes, so skin, black cloth and each tintable garment
receive the same displacement. The head and the full tatami area stay in place.
"""

import json
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets/unreal-athlete"
OUTPUT = ASSETS / "feminine"
TOP, BOTTOM = 245, 1020


def smoothstep(value):
    t = np.clip(value, 0, 1)
    return t * t * (3 - 2 * t)


def profile(y, controls):
    """Smoothly interpolate art-directed cross sections of the gi."""
    heights, amounts = np.asarray(controls).T
    index = np.clip(np.searchsorted(heights, y, side="right") - 1, 0, len(heights) - 2)
    t = smoothstep((y - heights[index]) / (heights[index + 1] - heights[index]))
    return amounts[index] + (amounts[index + 1] - amounts[index]) * t


class FrontFit:
    def __init__(self):
        y, x = np.mgrid[TOP:BOTTOM, :900].astype(np.float32)
        # The native camera sees the nearer shoulder on screen right. Follow its
        # projected centerline down to the knot instead of scaling the entire frame.
        center = np.interp(y, [TOP, 400, 735, 865, BOTTOM], [431, 444, 444, 436, 434])
        dx = x - center
        radius = np.abs(dx)
        upper = profile(y, [(TOP, 0), (300, 5), (369, 24), (421, 26), (493, 17),
                            (574, 9), (720, 6), (839, 4), (915, 1), (BOTTOM, 0)])
        # Let the panels stand slightly proud over the chest, then draw them
        # back toward the belt. The sleeve, lapel and knot keep the same axis.
        torso_fit = profile(y, [(TOP, 0), (361, 0), (422, -4), (467, -8), (515, 1),
                               (575, 21), (658, 43), (745, 46), (777, 37),
                               (858, -9), (917, -13), (BOTTOM, 0)])
        side = np.where(dx < 0, 140, 156)
        torso = smoothstep(radius / 142) * (1 - smoothstep((radius - side) / 82))
        offset = np.sign(dx) * (upper * smoothstep((radius - 46) / 158) + torso_fit * torso)

        # Shape the overlapping lapels over the chest. A gentle asymmetric drape
        # follows the turned stance and blends back into the jacket at the ribs.
        left = np.exp(-((x - 364) / 64) ** 2 - ((y - 464) / 68) ** 2)
        right = np.exp(-((x - 504) / 78) ** 2 - ((y - 446) / 75) ** 2)
        envelope = smoothstep((y - TOP) / 65) * smoothstep((BOTTOM - y) / 40)
        src_x = np.clip(x + offset + (11 * left - 10 * right) * envelope, 0, 899)
        src_y = np.clip(y + (18 * left + 23 * right) * envelope, TOP, BOTTOM - 1)

        self.x = src_x.astype(np.int32)
        self.y = src_y.astype(np.int32)
        self.next_x = np.minimum(self.x + 1, 899)
        self.next_y = np.minimum(self.y + 1, 1759)
        self.fx = (src_x - self.x).astype(np.float32)[..., None]
        self.fy = (src_y - self.y).astype(np.float32)[..., None]

        # Shade a continuous heavy cloth surface. The broad shoulder light rolls
        # into the overlapping chest panels and the cloth hangs free below them.
        def soft_area(cx, cy, rx, ry):
            return np.exp(-((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2)

        # The fabric falls on an arc from each volume. Break the shadow at the
        # stiff crossing lapel and allow the nearer panel to hang lower.
        left_span = x - 352
        right_span = x - 507
        left_fall = 489 - 0.18 * left_span - 0.0029 * left_span ** 2
        right_fall = 511 - 0.13 * right_span - 0.0031 * right_span ** 2
        lapel_x = 432 - 0.31 * (y - 330)
        lapel = np.exp(-((x - lapel_x) / 18) ** 2)
        under_left = soft_area(352, left_fall, 48, 42) * (1 - 0.62 * lapel)
        under_right = soft_area(507, right_fall, 64, 50)
        shading = (0.112 * soft_area(352, 423, 60, 56)
                   + 0.143 * soft_area(499, 424, 72, 63)
                   - 0.153 * under_left - 0.197 * under_right
                   - 0.047 * soft_area(432, 453, 34, 72)
                   - 0.064 * soft_area(320, 635, 33, 86)
                   - 0.072 * soft_area(568, 624, 39, 88))
        self.light = (1 + envelope * shading)[..., None].astype(np.float32)

    def render(self, source, destination, cloth_light=False):
        with Image.open(source) as image:
            if image.size != (900, 1760) or image.mode != "RGB":
                raise ValueError(f"Unsupported front plate: {source}")
            original = np.array(image)
        top = original[self.y, self.x] * (1 - self.fx) + original[self.y, self.next_x] * self.fx
        bottom = original[self.next_y, self.x] * (1 - self.fx) + original[self.next_y, self.next_x] * self.fx
        region = top * (1 - self.fy) + bottom * self.fy
        if cloth_light:
            region *= self.light
        original[TOP:BOTTOM] = np.rint(np.clip(region, 0, 255)).astype(np.uint8)
        destination.parent.mkdir(parents=True, exist_ok=True)
        # Lossless output preserves face detail, hairstyle registration and toes.
        Image.fromarray(original).save(destination, lossless=True, method=5)


def main():
    fit = FrontFit()
    ids = json.loads((ROOT / "src/unreal/feminineBodyFaces.json").read_text(encoding="utf-8"))
    for face in ids:
        for variant, folder in [("native", "presets"), ("styled", "hair-bases")]:
            for layer in ("base", "jacket"):
                fit.render(ASSETS / folder / face / f"{layer}.webp",
                           OUTPUT / face / f"{variant}-{layer}.webp", cloth_light=True)
    for layer in ("pants", "belt"):
        fit.render(ASSETS / "athlete-01" / f"front-{layer}.webp", OUTPUT / f"{layer}.webp")


if __name__ == "__main__":
    main()
