"""Build a camera-matched dojo plate from a native stance frame."""
import argparse
import importlib.util
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image


def build(source, camera, dojo, output, name=None):
    spec = importlib.util.spec_from_file_location("dojo_composite", dojo / "compose.py")
    original = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(original)
    frame = cv.imread(str(source))
    if frame is None or frame.shape[:2] not in ((720,1280), (1440,2560)):
        raise ValueError("Supply the native full-width Unreal frame")
    frame = cv.resize(frame, (1280,720), interpolation=cv.INTER_AREA)
    plate = cv.imread(str(dojo / "plates" / (camera + "-34.png")))
    if plate is None or plate.shape != frame.shape:
        raise ValueError("Missing the registered 1280×720 room plate")
    alpha = original.fighter_alpha(frame)
    background = original.grounded_plate(frame, plate, alpha)
    output.mkdir(parents=True, exist_ok=True)
    room = np.uint8(np.clip(background,0,255))
    filename = name or (camera + "-dojo.webp")
    if Path(filename).name != filename or not filename.endswith(".webp"):
        raise ValueError("Invalid room plate filename")
    Image.fromarray(cv.cvtColor(room, cv.COLOR_BGR2RGB)).save(output / filename, quality=92, method=6)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path)
    parser.add_argument("camera",choices=("side","front"))
    parser.add_argument("dojo",type=Path,help="Approved camera plates and the Arena compositor")
    parser.add_argument("output",type=Path)
    parser.add_argument("--name", help="Filename for a stance with a different foot position")
    args = parser.parse_args()
    cv.setNumThreads(2)
    build(args.source,args.camera,args.dojo,args.output,args.name)
