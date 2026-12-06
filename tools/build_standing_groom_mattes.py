"""Export native hair occlusion for the standing gi collar from verified Unreal captures.

Pass the native out directory, the pinned face parser, and an output directory.
Each {face}-{role}.png is an 8-bit grayscale mask in the 1620 x 1080 site crop.
Select a single preset with --face, or export the complete native roster.
"""
import argparse
import copy
import hashlib
from io import BytesIO
from pathlib import Path

import onnxruntime as ort
from PIL import Image

import build_standing_hairstyles as hair


def native_matte(native, face, role, pose, session):
    _, _, report = hair.roster_run(native, pose["runPrefix"], face, pose["sequence"], pose.get("camera","side"))
    groom = report["donors"][face]["grooms"]["Hair"]["groom"].split(".")[-1]
    style, donor = next((style, donor) for style, (donor, asset) in hair.STYLES.items() if asset == groom)
    native_pose = copy.deepcopy(pose)
    # The far-side strands remain behind this donor's own chin in the original
    # photo. Include them when deciding which jacket pixels are actually seen.
    native_pose.pop("foregroundJawEdges", None)
    light = hair.load_roster(native, "roster-standing", face, role, "white", pose)
    dark = hair.load_roster(native, "roster-standing", face, role, "black", pose)
    bare_light = hair.load_roster(native, "standing-hairless", face, role, "white", pose)
    bare_dark = hair.load_roster(native, "standing-hairless", face, role, "black", pose)
    target = hair.scalp(bare_dark, role, pose, face)
    # Walter and Vivian share the same groom. Measure the ear and nape on the
    # actual wearer when placing the lower-edge guide for their native matte.
    if donor != face and style in pose.get("groomEdges", {}):
        donor_bare = hair.load_roster(native, "standing-hairless", donor, role, "black", pose)
        source = hair.scalp(donor_bare, role, pose)
        line = pose["groomEdges"][style][role]
        native_pose["groomEdges"][style][role] = [
            [target["center"] + (x-source["center"]) * target["width"]/source["width"],
             target["top"] + (y-source["top"]) * target["height"]/source["height"]] for x, y in line]
    if "landmarks" in pose:
        guide = hair.material_guide(native, face, role, pose)
        sprite = hair.extract_material_groom(dark, bare_dark, guide, light, bare_light, target,
                                             scalp_only=hair.baked_scalp(native,face,role,pose),
                                             tight=style in hair.FITTED or style == "afro-fade",
                                             lengths=hair.length_prior(session,light,style,pose,role))
    else:
        sprite = hair.extract(session, light, bare_light, dark, bare_dark, style, role, target, native_pose)
    full = Image.new("L", (1620, 1080))
    full.paste(sprite.getchannel("A"), tuple(pose["origins"][role]))
    return full


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pose", type=Path, default=hair.ROOT / "tools/standing_hairstyle_pose.json")
    faces = hair.read_json(hair.DATA / "athletePresetStanding.json")
    parser.add_argument("--face", choices=faces, action="append", help="repeat to select several presets")
    args = parser.parse_args()
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != hair.MODEL_HASH:
        raise ValueError("Unexpected face parser digest")
    settings = ort.SessionOptions()
    settings.intra_op_num_threads = 3
    session = ort.InferenceSession(str(args.model), settings, providers=["CPUExecutionProvider"])
    pose = hair.read_json(args.pose)
    args.output.mkdir(parents=True, exist_ok=True)
    for face in args.face or faces:
        for role in pose["origins"]:
            matte = native_matte(args.native, face, role, pose, session)
            output = BytesIO()
            matte.save(output, format="PNG")
            hair.publish(args.output / f"{face}-{role}.png", output.getvalue())
        print(f"Exported both native standing groom mattes for {face}", flush=True)


if __name__ == "__main__":
    main()
