"""Build an additional camera's seven standing layers with the existing Unreal wardrobe builder."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

from standing_capture_geometry import NATIVE_SIZE, SCENE_CROP, SITE_SIZE, source_shot, validate_camera


def prepare(reference, settings, stage, review):
    source = review / "source"
    view, sequence = settings["camera"], settings["sequence"]
    position = "standing-front" if view == "front" else "standing"
    report, result = (json.loads((reference / file).read_text(encoding="utf-8-sig"))
                      for file in ("report.json", "job-result.json"))
    if report["status"] != "complete" or not result["ok"] or result["job"] != "fc_pair":
        raise ValueError(f"Incomplete native reference at {reference}")
    validate_camera(report, view, sequence)
    (source / position).mkdir(parents=True, exist_ok=True)
    manifest = []
    pose = None
    for name in ("base", "lead-gi-white", "other-gi-white", "lead-belt-white", "other-belt-white"):
        file, digest, state = source_shot(reference, result, report, view, "ref__"+name)
        if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Source file changed: {file}")
        geometry = {role: part["allBonesSha256"] for role, part in state["roles"].items()}
        if pose is not None and pose != geometry:
            raise ValueError("One of the common actors moved between wardrobe passes")
        pose = geometry
        relative = f"{position}/{name}.png"
        target = source / relative
        if not target.is_file():
            try:
                os.link(file, target)
            except OSError:
                shutil.copyfile(file, target)
        manifest.append({"position": position, "pass": name, "file": relative, "bytes": file.stat().st_size,
                         "width": NATIVE_SIZE[0], "height": NATIVE_SIZE[1], "sha256": digest, "camera": view,
                         "sourceSequence": sequence, "sourceFrame": 0, "poseReviewed": False,
                         "sourceClip": f"standing_stance/fighter-{view}.mp4"})
    (source / "positions.json").write_text(json.dumps(manifest), encoding="utf-8")
    layout = {position: {"size": SITE_SIZE, "crop": SCENE_CROP[view], "families": ["standing"],
                         "cloth": {"times": 4, "rise": .15}, "quality": 96,
                         "trouserMasks": settings["trouserMasks"]}}
    if "collarCloth" in settings:
        layout[position]["collarCloth"]=settings["collarCloth"]
    settings_file = review / "wardrobe-layout.json"
    settings_file.write_text(json.dumps(layout), encoding="utf-8")
    metadata = review / "reference.mjs"
    subprocess.run(["node", Path(__file__).with_name("build_unreal_position_layers.mjs"), source,
                    "--public", stage / "public/assets/unreal-positions", "--module", metadata,
                    "--settings", settings_file, "--debug", review / "wardrobe"], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("layout", type=Path)
    parser.add_argument("stage", type=Path)
    parser.add_argument("review", type=Path)
    args = parser.parse_args()
    prepare(args.reference, json.loads(args.layout.read_text(encoding="utf-8-sig")), args.stage, args.review)
