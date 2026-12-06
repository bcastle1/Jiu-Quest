"""Register the greeting's profile napes from the pinned Unreal face mesh and bone captures."""

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import cv2 as cv
import numpy as np

from stance_neck_geometry import load_face, posterior_skin


ROOT = Path(__file__).resolve().parents[1]
ROLES = {"lead": "Attacker", "other": "Defender"}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(mesh, poses, output):
    # Read the shipped shot to use the same donor orientations, rectangles and crop as playback.
    read_shot = """
        import {standingMotionShots} from './src/unreal/standingMotion.data.js';
        console.log(JSON.stringify(standingMotionShots.find(s => s.moveId === 'match_greeting'
            && s.performerSide === 'fighter' && s.camera === 'side')));
    """
    shot = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", read_shot], cwd=ROOT))
    receipts = json.loads((ROOT / "tools/standing_motion_receipts.json").read_bytes())
    sources = receipts["shots"]["match_greeting/fighter-side"]["wardrobeSources"]
    mesh_hash = digest(mesh)
    face = load_face(mesh)
    size = (shot["width"], shot["height"])
    tiles = []
    layout = {}
    for key in shot["keys"]:
        if not key.get("wardrobe"):
            continue
        frame = str(key["sourceFrame"])
        src = sources[frame]
        face_pin = src["nativeFacialGeometry"]
        bones_path = poses / f"face-bones-side-{frame}.json"
        if mesh_hash != face_pin["meshSha256"] or digest(bones_path) != face_pin["poseSha256"]:
            raise ValueError(f"Face mesh or bone capture differs from the published frame {frame}")
        bones = json.loads(bones_path.read_bytes())
        layout[frame] = {}
        for role, native in ROLES.items():
            head = key["wardrobe"]["headSlots"][role]
            if head["camera"] != "side":
                continue
            face_box, rear = posterior_skin(face, bones[native], src["cameraRig"], src["horizontalFov"],
                                            key.get("crop", shot["crop"]), size)
            x, y, width, height = head["neck"]["box"]
            # Profile skin and the registered neck box share posed source pixels.
            # Use their intersection, including an empty margin if the cropped
            # source rectangle extends a pixel beyond the physical face.
            tile = np.zeros((height, width), np.uint8)
            yb, xb = face_box
            x0, x1 = max(x, xb.start), min(x + width, xb.stop)
            y0, y1 = max(y, yb.start), min(y + height, yb.stop)
            if x1 <= x0 or y1 <= y0:
                raise ValueError(f"Face does not intersect its neck for {frame}/{role}")
            tile[y0-y:y1-y, x0-x:x1-x] = np.rint(255*rear[y0-yb.start:y1-yb.start, x0-xb.start:x1-xb.start])
            plate = cv.imread(str(ROOT/"public"/head["neck"]["url"].lstrip("/")), cv.IMREAD_UNCHANGED)
            if plate is None or plate.shape[:2] != tile.shape:
                raise ValueError(f"Native neck plate is missing or misregistered for {frame}/{role}")
            tile[plate[:, :, 1] == 0] = 0
            tiles.append((frame, role, tile))

    atlas_width = 384
    x = y = row_height = 0
    for frame, role, tile in tiles:
        h, w = tile.shape
        if x + w > atlas_width:
            x, y, row_height = 0, y + row_height, 0
        layout[frame][role] = [x, y, w, h]
        row_height = max(row_height, h)
        x += w
    atlas = np.zeros((y + row_height, atlas_width), np.uint8)
    for frame, role, tile in tiles:
        x, y, w, h = layout[frame][role]
        atlas[y:y+h, x:x+w] = tile

    output.mkdir(parents=True, exist_ok=True)
    image = output / "greetingNapeGuide.png"
    if not cv.imwrite(str(image), atlas, [cv.IMWRITE_PNG_COMPRESSION,9]):
        raise OSError(f"Could not write {image}")
    lines = [json.dumps(frame)+": "+json.dumps(row, separators=(",", ":")) for frame, row in layout.items()]
    (output / "greetingNapeGuide.json").write_text("{\n  "+",\n  ".join(lines)+"\n}\n", encoding="utf-8")
    print(f"Registered {len(tiles)} profile views in {len(layout)} poses, {atlas.shape[1]}×{atlas.shape[0]} pixels")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("face_mesh", type=Path, help="Native original-face.json mesh export")
    parser.add_argument("face_poses", type=Path, help="Native capture folder containing face-bones-side-*.json")
    parser.add_argument("--output", type=Path, default=ROOT/"src/unreal")
    args = parser.parse_args()
    build(args.face_mesh, args.face_poses, args.output)

