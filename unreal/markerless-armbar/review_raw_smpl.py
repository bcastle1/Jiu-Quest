"""CPU-only diagnostic of preserved markerless data; never starts Unreal.

Compose local SMPL transforms using the installed plugin's actual joint names
and kinematic tree. This is a skeleton diagnostic, not a technique acceptance.
Run only after the solving editor has exited and source-body-data.json exists.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re

import numpy as np


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_hierarchy(source):
    text = source.read_text(encoding="utf-8-sig")
    names_match = re.search(r"JointNamesUE\s*=\s*\{(.*?)\};", text, re.S)
    parents_match = re.search(r"KinematicTree\s*=\s*\{(.*?)\};", text, re.S)
    if not names_match or not parents_match:
        raise ValueError("Cannot find the installed plugin's explicit SMPL hierarchy.")
    names = re.findall(r'"([A-Za-z0-9_]+)"', names_match.group(1))
    indices = [int(value) for value in re.findall(r"-?\d+", parents_match.group(1))]
    if len(names) != len(indices) or len(names) != 55:
        raise ValueError("Installed SMPL hierarchy differs from the inspected 55-joint implementation.")
    parents = {"root": None}
    for index, (name, parent) in enumerate(zip(names, indices)):
        if parent >= index or parent < -1:
            raise ValueError("Invalid hierarchy parent index.")
        parents[name] = "root" if parent == -1 else names[parent]
    return parents


def matrix(value):
    q = np.asarray(value["rotation_xyzw"], dtype=float)
    if not np.isfinite(q).all() or np.linalg.norm(q) < 1e-9:
        raise ValueError("Invalid source quaternion.")
    x, y, z, w = q / np.linalg.norm(q)
    rotation = np.array([
        [1 - 2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
        [2*(x*y+z*w), 1 - 2*(x*x+z*z), 2*(y*z-x*w)],
        [2*(x*z-y*w), 2*(y*z+x*w), 1 - 2*(x*x+y*y)],
    ])
    result = np.eye(4)
    result[:3, :3] = rotation @ np.diag(value["scale"])
    result[:3, 3] = value["translation_cm"]
    if not np.isfinite(result).all():
        raise ValueError("Non-finite source transform.")
    return result


def compose(bones, parents):
    missing = set(parents) - set(bones)
    if missing:
        raise ValueError("Raw data lacks hierarchy bones: " + str(sorted(missing)))
    world = {}
    for name, parent in parents.items():
        local = matrix(bones[name])
        world[name] = world[parent] @ local if parent else local
    return {name: transform[:3, 3] for name, transform in world.items()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--hierarchy-source", type=Path, default=Path(
        "C:/Program Files/Epic Games/UE_5.8/Engine/Plugins/Marketplace/MetaHumanBodyTracker_5.8/"
        "Source/MetaHumanBodyTracker/Private/MetaHumanSMPLX.cpp"))
    args = parser.parse_args()
    report = json.loads(args.report.read_text(encoding="utf-8-sig"))
    if report["status"] in ("starting", "ingesting", "reusing_capture", "processing", "exporting"):
        raise RuntimeError("The solver run has not finished; leave its files and resources alone.")
    source_path = Path(report["source_body_data_path"])
    frames = json.loads(source_path.read_text(encoding="utf-8-sig"))
    parents = load_hierarchy(args.hierarchy_source)
    solved = [(frame, compose(frame["raw_smplx_bones"], parents)) for frame in frames if frame["raw_smplx_bones"]]
    if not solved:
        raise RuntimeError("No preserved raw SMPL pose frames are available.")
    from PIL import Image, ImageDraw, ImageFont
    output = args.output or args.report.parent / "raw-review"
    output.mkdir(exist_ok=False)
    frame_rate = report["config"]["source_frame_rate"]
    selected = sorted({round(index * (len(solved)-1) / 5) for index in range(6)})
    main_bones = list(parents)[:23]  # root plus body through both wrists; omit facial/finger clutter.
    all_positions = np.array([pose[name] for _, pose in solved for name in main_bones])
    lower, upper = all_positions.min(axis=0)-10, all_positions.max(axis=0)+10
    image = Image.new("RGB", (1200, 660), "white")
    draw = ImageDraw.Draw(image)
    font_path = "C:/Windows/Fonts/arial.ttf"
    title_font = ImageFont.truetype(font_path, 20)
    small_font = ImageFont.truetype(font_path, 12)
    draw.text((18, 12), "Unreviewed single-subject markerless estimate - raw SMPL poses", fill="#222222", font=title_font)
    draw.text((18, 39), "Blue: left limbs. Orange: right limbs. Local transforms composed using installed Epic hierarchy.", fill="#444444", font=small_font)
    panel_width = 1200 / len(selected)
    for column, index in enumerate(selected):
        frame, pose = solved[index]
        for row, (horizontal, caption) in enumerate(((0, "X/Z"), (1, "Y/Z"))):
            left, top = column*panel_width+12, 70+row*290
            width, height = panel_width-24, 240
            scale = min(width/(upper[horizontal]-lower[horizontal]), height/(upper[2]-lower[2]))
            center_h, center_z = (upper[horizontal]+lower[horizontal])/2, (upper[2]+lower[2])/2
            def pixel(point):
                return (left+width/2+(point[horizontal]-center_h)*scale,
                        top+35+height/2-(point[2]-center_z)*scale)
            draw.rectangle((left,top+35,left+width,top+35+height), outline="#dddddd")
            draw.text((left,top), "index %d / %.3fs" % (frame["animation_frame_index"],
                      frame["animation_frame_index"]/frame_rate), fill="#222222", font=small_font)
            draw.text((left,top+15), caption+", cm", fill="#666666", font=small_font)
            for name in main_bones:
                parent = parents[name]
                if not parent or parent == "root":
                    continue
                a, b = pose[parent], pose[name]
                color = "#2367c9" if name.endswith("_l") else "#d75b32" if name.endswith("_r") else "#333333"
                draw.line((pixel(a),pixel(b)), fill=color, width=3)
            x, y = pixel(pose["head"])
            draw.ellipse((x-4,y-4,x+4,y+4), fill="#333333")
    image.save(output / "raw-skeleton-contact-sheet.png")
    deltas = []
    for (prior_frame, prior), (frame, current) in zip(solved, solved[1:]):
        if frame["animation_frame_index"] != prior_frame["animation_frame_index"] + 1:
            continue
        deltas.append({"frame": frame["animation_frame_index"],
                       "max_main_joint_step_cm": max(float(np.linalg.norm(current[name]-prior[name])) for name in main_bones)})
    review = {
        "source_report": str(args.report.resolve()), "source_report_sha256": digest(args.report),
        "source_body_data": str(source_path), "source_body_data_sha256": digest(source_path),
        "hierarchy_source": str(args.hierarchy_source), "hierarchy_source_sha256": digest(args.hierarchy_source),
        "hierarchy": parents, "raw_solved_frame_count": len(solved),
        "raw_solved_indices": [frame["animation_frame_index"] for frame, _ in solved],
        "selected_indices": [solved[index][0]["animation_frame_index"] for index in selected],
        "largest_adjacent_steps": sorted(deltas, key=lambda row: row["max_main_joint_step_cm"], reverse=True)[:10],
        "selected_joint_positions_cm": [
            {"frame": solved[index][0]["animation_frame_index"],
             "joints": {name: solved[index][1][name].tolist() for name in main_bones}} for index in selected],
        "visual_verified": False, "paired_technique_verified": False, "production_accepted": False,
        "scope": "Numerical local-to-component composition and skeleton visualization; no camera calibration, video overlay, second performer, surface contacts, or character retarget validation.",
    }
    (output / "review.json").write_text(json.dumps(review, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"review": str(output / "review.json"), "image": str(output / "raw-skeleton-contact-sheet.png"),
                      "raw_solved_frame_count": len(solved)}))


if __name__ == "__main__":
    main()
