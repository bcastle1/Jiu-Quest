"""Build front-camera skin coverage from the checked-in athlete layers and the pinned face parser."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from build_athlete_hair_sprites import MODEL_HASH, ROOT, guided


ART = ROOT / "public/assets/unreal-athlete"
BOX = (230, 0, 630, 400)
HEAD_AT = (261, 0)


def write_mask(session, face, cut, base, jacket, patch=None):
    image = Image.open(base).convert("RGB")
    if patch:
        head = Image.open(patch).convert("RGBA")
        image.paste(head, HEAD_AT, head)
    rgb = np.minimum(255, np.asarray(image.crop(BOX), dtype="int16")
                     + np.asarray(Image.open(jacket).convert("RGB").crop(BOX))).astype("uint8")
    # Parse the white-gi composite so the collar is distinguishable from hair.
    scaled = cv2.resize(rgb, (512, 512)).astype("float32") / 255
    tensor = (scaled - np.float32([.485, .456, .406])) / np.float32([.229, .224, .225])
    logits = session.run(["logits"], {"pixel_values": tensor.transpose(2, 0, 1)[None]})[0][0]
    probs = np.exp(logits - logits.max(axis=0))
    probs /= probs.sum(axis=0)
    # Skin, nose, ears, lips and neck. Leave hair, brows, eyes and mouth interior alone.
    skin = probs[[1, 2, 8, 9, 11, 12, 17]].sum(axis=0)
    # The brow labels include the skin showing between hairs. Keep dense
    # strands dark while bringing the underlying skin along with the forehead.
    luma = cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), skin.shape[::-1]).astype("float32")
    envelope = cv2.dilate(luma, np.ones((9, 9), "uint8"))
    brow_skin = np.clip((luma + 4) / (envelope + 4), 0, 1) ** 1.6
    skin += (probs[6] + probs[7]) * brow_skin
    coverage = cv2.resize(skin, (400, 400), interpolation=cv2.INTER_CUBIC).clip(0, 1)
    grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype("float32") / 255
    mask = ((guided(grey, coverage, 3, .0004) - .08) / .84).clip(0, 1)
    dest = ART / "front-skin"
    dest.mkdir(exist_ok=True)
    Image.fromarray((mask * 255).round().astype("uint8")).save(dest / f"{face}-{cut}.webp", lossless=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Unexpected face parser digest")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    session = ort.InferenceSession(str(args.model), options, providers=["CPUExecutionProvider"])
    for face in json.loads((ROOT / "src/unreal/athletePresetFronts.json").read_text()):
        for pose, folder in [("native", "presets"), ("shaved", "hair-bases")]:
            prefix = ART / folder / face
            write_mask(session, face, pose, prefix / "base.webp", prefix / "jacket.webp")
    heads = ART / "athlete-01/heads"
    for face in ["original", "dean"]:
        base = ART / "athlete-01/front-base.webp" if face == "original" else heads / "base-dean.webp"
        jacket = ART / "athlete-01/front-jacket.webp" if face == "original" else heads / "jacket-dean.webp"
        for hair in ["fringe", "skin-fade", "coily-fade", "coil-buzz", "shaved"]:
            patch = None if (face, hair) == ("original", "fringe") else heads / f"{face}-{hair}-black-none.webp"
            write_mask(session, face, hair, base, jacket, patch)


if __name__ == "__main__":
    main()
