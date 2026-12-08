"""Build the registered side-view neck displacement from the 1620 x 1080 Unreal still."""
from pathlib import Path

import numpy as np
from PIL import Image


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def build():
    width = 1620
    y, x = np.mgrid[0:271, 0:406] * 4
    # The rear collar point and its tangent come from the neutral side plate.
    # Collapse the exposed skin along the collar normal, keeping the skull rigid.
    distance = .87 * (x - 585) - .5 * (y - 241)
    weight = smooth(0, 35, distance) * (1 - smooth(312, 344, y))
    weight *= smooth(435, 470, x) * (1 - smooth(755, 795, x))
    # Four percent of the registered stage width sets the displacement scale.
    rgb = np.full((*x.shape, 3), 128, dtype=np.uint8)
    rgb[:, :, 0] = np.rint(128 + weight * 21 / (.04 * width) * 255)
    rgb[:, :, 1] = np.rint(128 - weight * 18 / (.04 * width) * 255)
    target = Path(__file__).resolve().parents[1] / 'src/unreal/standingReferenceNeck.png'
    Image.fromarray(rgb).save(target, optimize=True)


if __name__ == '__main__':
    build()
