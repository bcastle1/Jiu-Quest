"""Register the four photographed Unreal grooms to the existing Classic face artwork."""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from build_unreal_facial_hair import BOX, frontal_landmarks


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets"
# Native nose, center of lips, chin, and cheek widths on either side of the nose.
# The far cheek is foreshortened on the seven right-facing stances.
FITS = {
    "profile": ((395, 212), (394, 254), (395, 289), 61, 60),
    "profile-bald": ((393, 197), (393, 240), (395, 276), 57, 61),
    "profile-crew-cut": ((393, 210), (395, 255), (396, 291), 59, 62),
    "profile-long-hair": ((397, 211), (398, 256), (399, 290), 58, 62),
    "profile-mohawk": ((395, 223), (397, 264), (397, 299), 57, 60),
    "profile-slicked-back": ((394, 208), (395, 253), (396, 288), 59, 61),
    "boxing": ((680, 207), (665, 239), (650, 268), 88, 11),
    "capoeira": ((772, 176), (760, 203), (746, 231), 77, 8),
    "karate": ((636, 182), (625, 213), (612, 244), 86, 11),
    "muay-thai": ((544, 213), (524, 242), (513, 271), 84, 10),
    "sambo": ((917, 234), (896, 266), (878, 301), 108, 12),
    "sumo": ((800, 208), (789, 237), (777, 262), 78, 8),
    "wrestling": ((797, 223), (780, 256), (765, 287), 91, 10),
    "arena-front": ((64, 66), (64, 87), (63, 120), 48, 48),
    "arena-side": ((419, 423), (360, 497), (331, 568), 263, 24),
    "arena-front-non-binary": ((338, 438), (338, 552), (338, 738), 255, 255),
    "arena-side-non-binary": ((377, 435), (331, 481), (306, 565), 240, 25),
}


def surface(name):
    if name == "arena-front":
        return Image.open(ASSETS / "arena/hair/front-boy.webp").getchannel("A")
    if name == "arena-front-non-binary":
        return Image.open(ASSETS / "arena/hair/front-faces.png").crop((934, 60, 1614, 810)).getchannel("A")
    if name.startswith("arena-side"):
        layout = json.loads((ASSETS / "arena/hair/atlas-layout.json").read_text())["heads"]
        x, y, w, h = layout["presets"]["non-binary" if name.endswith("non-binary") else "boy"]["crop"]
        return Image.open(ROOT / "public" / layout["src"].lstrip("/")).crop((x, y, x+w, y+h)).getchannel("A")
    return Image.open(ASSETS / f"characters/masks/v2/{name}-skin.png").getchannel("A")


def register(groom, src, name):
    mask = surface(name)
    nose, mouth, chin, left_width, right_width = FITS[name]
    mid_lip = (src["lipUpper"] + src["lipLower"]) / 2
    native = np.array([src["eyes"], src["nose"], mid_lip, src["chin"]])
    eye_y = nose[1] - (mouth[1] - nose[1]) * .67
    target = np.array([(nose[0], eye_y), nose, mouth, chin])
    x0 = max(0, int(min(target[:, 0]) - left_width * 1.5))
    x1 = min(mask.width, int(max(target[:, 0]) + right_width * 1.6))
    y0 = max(0, int(eye_y))
    y1 = min(mask.height, int(chin[1] + (chin[1] - mouth[1]) * .65))
    yy, xx = np.mgrid[y0:y1, x0:x1]
    # Continue below the chin so the photographed edge fades naturally.
    scale = (native[-1, 1] - native[-2, 1]) / (chin[1] - mouth[1])
    sy = np.interp(yy, target[:, 1], native[:, 1]) + np.maximum(0, yy-chin[1]) * scale
    center = np.interp(yy, target[:, 1], target[:, 0])
    sx = np.interp(sy, native[:, 1], native[:, 0]) + (xx-center) * 84 / np.where(xx < center, left_width, right_width)
    mapped = cv2.remap(groom, (sx-BOX[0]).astype("float32"), (sy-BOX[1]).astype("float32"), cv2.INTER_LINEAR)
    mapped[..., 3] = np.round(mapped[..., 3] * np.asarray(mask.crop((x0,y0,x1,y1))) / 255.0)
    result = Image.new("RGBA", mask.size)
    result.paste(Image.fromarray(mapped.astype("uint8")), (x0,y0))
    if not name.startswith("arena-"):
        result.thumbnail((mask.width//2, mask.height//2), Image.Resampling.LANCZOS)
    assert result.getchannel("A").getbbox(), f"Empty facial hair for {name}"
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--styles", nargs="+", default=["stubble", "moustache", "goatee", "short-beard"])
    styles = parser.parse_args().styles
    faces = json.loads((ROOT / "src/unreal/athleteFaceAngles.json").read_text())["faces"]
    source = frontal_landmarks(faces["original"])
    for style in styles:
        groom = np.asarray(Image.open(ASSETS / f"unreal-athlete/facial-hair/groom/{style}.webp").convert("RGBA"), dtype="float32")
        for pose in FITS:
            folder = ASSETS / "characters/facial-hair" / pose
            folder.mkdir(exist_ok=True, parents=True)
            register(groom, source, pose).save(folder / f"{style}.webp", quality=94, method=6)
