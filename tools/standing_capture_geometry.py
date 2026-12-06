"""Validate and project native neutral standing shots into each camera's website canvas."""
import hashlib
import math
from pathlib import Path
import argparse
import json

import numpy as np
from PIL import Image
from standing_body_fit import body_fit


SITE_SIZE = (1620, 1080)
NATIVE_SIZE = (2560, 1440)
CAMERA_POSITION = {"side": [560, 24, 115], "front": [320, 420, 145]}
CAMERA_AIM = [0, 24, 90]
SCENE_CROP = {"side": (510, 255, 1620, 1080), "front": (320, 120, 1920, 1280)}
ACTORS = {"lead": "Attacker", "other": "Defender"}


def validate_camera(report, view, sequence):
    spec = report["spec"]
    if (spec["sequence"] != sequence or spec["frames"] != [0] or view not in spec["views"]
            or spec["cameraFov"] != 45 or spec["cameras"][view]["position"] != CAMERA_POSITION[view]
            or spec["cameras"][view]["aim"] != CAMERA_AIM):
        raise ValueError(f"Different native posture or {view} camera")


def site_coords(world, view):
    """Project using Unreal's X-forward, Y-right, Z-up coordinates and horizontal FOV."""
    camera = np.asarray(CAMERA_POSITION[view])
    forward = np.asarray(CAMERA_AIM) - camera
    forward = forward / np.linalg.norm(forward)
    right = np.cross([0, 0, 1], forward)
    right /= np.linalg.norm(right)
    up = np.cross(forward, right)
    delta = np.asarray(world) - camera
    depth = np.dot(delta, forward)
    if depth <= 0:
        raise ValueError("Joint is behind the neutral camera")
    focal = NATIVE_SIZE[0] / (2 * math.tan(math.radians(45 / 2)))
    native = np.array([NATIVE_SIZE[0] / 2 + focal * np.dot(delta, right) / depth,
                       NATIVE_SIZE[1] / 2 - focal * np.dot(delta, up) / depth])
    x, y, width, height = SCENE_CROP[view]
    return ((native - (x, y)) * (np.array(SITE_SIZE) / (width, height))).tolist()


def source_shot(folder, result, report, view, name):
    """A single real frame matched by view AND pass name across both native receipts."""
    entry = next(row for row in result["outputs"] if row["camera"] == view and row["pass"] == name)
    shot = next(row for row in report["captures"] if row["camera"] == view and row["pass"] == name)
    out = next(row for row in report["outputs"] if row["camera"] == view and row["pass"] == name)
    file = Path(folder) / entry["file"]
    if (Path(entry["file"]).name != entry["file"] or not out["sameFrozenGeometry"]
            or entry["set"] != "dojo_tatami" or entry["frame"] != shot["frame"] or entry["frame"] != 0
            or entry["sha256"] != out["sha256"] or file.stat().st_size != entry["bytes"]
            or (entry["width"], entry["height"]) != NATIVE_SIZE):
        raise ValueError(f"Inconsistent native source records for {file}")
    return file, entry["sha256"], shot["state"]


def read_canvas(file, digest, view, box=None):
    """Sample native pixels directly into the target site rectangle without a second rescale."""
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Source digest mismatch: {file}")
    left, top, width, height = SCENE_CROP[view]
    x, y, output_width, output_height = box or (0, 0, *SITE_SIZE)
    sx, sy = width / SITE_SIZE[0], height / SITE_SIZE[1]
    bounds = (left + x*sx, top + y*sy, left + (x+output_width)*sx, top + (y+output_height)*sy)
    with Image.open(file) as native:
        if native.size != NATIVE_SIZE:
            raise ValueError(f"Unexpected render dimensions for {file}")
        rgb = native.convert("RGB")
        if sx == sy == 1:
            return np.asarray(rgb.crop(tuple(round(value) for value in bounds)))
        return np.asarray(rgb.resize((output_width, output_height), Image.Resampling.LANCZOS, box=bounds))


def landmarks(state, view, role):
    native = state["roles"][ACTORS[role]]
    head = np.asarray(native["worldJoints"]["head"])
    points = {k:v for k,v in native["faceLandmarksWorldCm"].items()
              if len(v)==3 and np.isfinite(v).all() and np.linalg.norm(np.asarray(v)-head)<30}
    missing = {"FACIAL_L_Eye", "FACIAL_R_Eye", "FACIAL_L_Ear", "FACIAL_R_Ear",
               "FACIAL_C_NoseTip", "FACIAL_C_LipLower", "head", "neck_01"} - points.keys()
    if missing:
        raise ValueError(f"Missing native {role} landmark(s): {sorted(missing)}")
    return {joint: [round(v, 3) for v in site_coords(world, view)] for joint, world in points.items()}


def calibrate_pose(reference, sequence, prefix, view, sources, recipe_file=None):
    def read(directory):
        return tuple(json.loads((directory / name).read_text(encoding="utf-8-sig"))
                     for name in ("job-result.json", "report.json"))
    result, report = read(reference)
    recipe_file = recipe_file or Path(__file__).with_name("unreal_standing_portrait.json")
    recipe_bytes = recipe_file.read_bytes()
    recipe = json.loads(recipe_bytes)
    portable_recipe = recipe_bytes.replace(b"\r\n",b"\n")
    recipe_hash = hashlib.sha256(portable_recipe).hexdigest()
    valid_hashes = {recipe_hash,hashlib.sha256(portable_recipe.replace(b"\n",b"\r\n")).hexdigest()}
    native_hash = None
    if recipe["package"]+"/LS_StandingReference" != sequence:
        raise ValueError("Camera registration must use the accepted native standing recipe")
    if not result["ok"] or report["status"] != "complete":
        raise ValueError(f"Reference job is incomplete: {reference}")
    validate_camera(report, view, sequence)
    _, _, base = source_shot(reference, result, report, view, "ref__base")
    positions = {role: {} for role in ACTORS}
    origins = {}
    def record(role, face, state):
        points = landmarks(state, view, role)
        positions[role][face] = points
        if face == "original":
            middle = np.mean([points["FACIAL_L_Ear"], points["FACIAL_R_Ear"]], axis=0)
            # Each side-facing actor's long hair drapes backwards over the
            # shoulder. Give that genuine photographed length room in the crop.
            center = (272 if role=="lead" else 146) if view=="side" else 200
            origins[role] = [round(middle[0]-center), max(0, round(middle[1]-175))]
    for role in ACTORS:
        record(role, "original", base)
        _, _, state = source_shot(reference, result, report, view, f"mixed__{role}-dean")
        record(role, "dean", state)
    for directory in sources:
        result, report = read(directory)
        if not result["ok"] or report["status"] != "complete":
            raise ValueError(f"Roster job is incomplete: {directory}")
        verification = json.loads((directory/"standing-pose.json").read_text(encoding="utf-8-sig"))
        source_hash = verification["recipeSha256"]
        if (verification["sequence"] != sequence or source_hash not in valid_hashes
                or (native_hash is not None and native_hash != source_hash)):
            raise ValueError(f"Different native pose receipt for {directory}")
        native_hash = source_hash
        validate_camera(report, view, sequence)
        face, = report["donors"]
        for role in ACTORS:
            _, _, state = source_shot(directory, result, report, view, f"{face}__{role}-bald-black")
            record(role, face, state)
    hips = {role: {name:site_coords(world,view) for name,world in {**base["roles"][actor]["worldJoints"],
                                         **base["roles"][actor].get("handLandmarksWorldCm", {})}.items()}
            for role,actor in ACTORS.items()}
    fits = {role:body_fit(role,view,joints) for role,joints in hips.items()}
    head_boxes = {role:[x+65,max(0,y+25),270,280] for role,(x,y) in origins.items()}
    return {"sequence": sequence, "recipeSha256": recipe_hash, "nativeRecipeSha256": native_hash,
            "runPrefix": prefix, "camera": view, "sceneCrop": SCENE_CROP[view],
            "origins": origins, "headBoxes":head_boxes, "landmarks": positions, "bodyFits":fits}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("sequence")
    parser.add_argument("prefix")
    parser.add_argument("camera", choices=CAMERA_POSITION)
    parser.add_argument("output", type=Path)
    parser.add_argument("roster", type=Path, nargs="*")
    parser.add_argument("--recipe", type=Path)
    args = parser.parse_args()
    measured = calibrate_pose(args.reference, args.sequence, args.prefix, args.camera, args.roster,args.recipe)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(measured, indent=2) + "\n", encoding="utf-8")
