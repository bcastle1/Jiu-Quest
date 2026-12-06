"""Author the Sambo and Capoeira loops on their original Unreal skeletons.

Call author_published_stance in author_sequence from Unreal Python. Pass the native
capture report, a fresh /Game destination, and the approved reference-hand
animation. The report supplies the source sequence, take, camera and actor
transforms. The returned specification can be passed to the existing native
capture pipeline with the fitted standing gi. This script writes new packages.
"""

from pathlib import Path

import math
import sys
import unreal

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ginga
import sambo_rig

from rig_math import add, sub, scale, unit, cross, vec, quat, inv, mul, turn, axis_angle

EDITOR = unreal.EditorAssetLibrary
POSE = unreal.AnimPoseExtensions
SPACE = unreal.AnimPoseSpaces


def pose_stance(source, destination, take, performer, role, source_roles, donor, curves):
    if EDITOR.does_asset_exist(destination):
        raise ValueError(f"Choose a fresh output package: {destination}")
    output = EDITOR.duplicate_asset(source.get_path_name(), destination)
    if not output:
        raise RuntimeError(f"Could not duplicate {source.get_path_name()}")
    selected = role == ("Attacker" if performer == "fighter" else "Defender")
    dance = take == "capoeira"
    arms = [b + "_" + s for s in ("l", "r") for b in ("clavicle", "upperarm", "lowerarm", "hand")]
    neck = ["neck_01", "neck_02", "head"]
    lower = (
        ["pelvis"] + [b + "_" + s for s in ("l", "r") for b in ("thigh", "calf", "foot", "ball")]
        if selected
        else []
    )
    if dance and selected:
        lower.append("spine_03")
    fingers = (
        [
            f"{digit}_{i:02d}_{s}"
            for s in ("l", "r")
            for digit in ("thumb", "index", "middle", "ring", "pinky")
            for i in (1, 2, 3)
        ]
        if selected
        else []
    )
    bones = [*arms, *neck, *lower, *fingers]
    keys = {bone: ([], [], []) for bone in bones}
    opts = unreal.AnimPoseEvaluationOptions()
    opts.evaluation_type = unreal.AnimDataEvalType.RAW
    opts.should_retarget = False
    opts.extract_root_motion = False
    opts.incorporate_root_motion_into_pose = True
    source_keys = unreal.AnimationLibrary.get_num_keys(source)
    total_keys = 97 if dance else source_keys
    standing = POSE.get_anim_pose_at_frame(source, 0, opts)
    base = {b: POSE.get_bone_pose(standing, b, SPACE.WORLD) for b in bones}
    forward, up = sambo_rig.scene_basis(source_roles[role])
    pitch = 2.5 if selected else 6.0
    for i in range(total_keys):
        t = i / (total_keys - 1)
        phase = 2 * math.pi * t
        si = round((i % (total_keys - 1)) / (total_keys - 1) * (source_keys - 1)) if dance else i
        pose = POSE.get_anim_pose_at_frame(source, si, opts)
        local = {b: POSE.get_bone_pose(pose, b, SPACE.LOCAL) for b in bones}
        world = {
            b: POSE.get_bone_pose(pose, b, SPACE.WORLD)
            for b in [*bones, "pelvis", "ball_l", "ball_r"]
        }
        angle = sub(vec(world["head"].translation), vec(world["pelvis"].translation))
        head_forward = unit((angle[0], angle[1], 0.0))
        changes = {}
        counter = None
        if selected:
            donor_frame = (i % (total_keys - 1)) % unreal.AnimationLibrary.get_num_keys(donor)
            reference = POSE.get_anim_pose_at_frame(donor, donor_frame, opts)
            if dance:
                changes, rise, counter = ginga.full_pose(
                    local, world, base, forward, up, reference, t
                )
            else:
                changes, rise = sambo_rig.lower_body(local, world, forward, up, phase)
                for side in ("l", "r"):
                    wrist = quat(
                        POSE.get_bone_pose(reference, "hand_" + side, SPACE.WORLD).rotation
                    )
                    changes.update(
                        sambo_rig.arms(local, world, side, forward, up, rise, wrist, take, phase)
                    )
            for b in fingers:
                changes[b] = (
                    vec(local[b].translation),
                    quat(POSE.get_bone_pose(reference, b, SPACE.LOCAL).rotation),
                )
        else:
            for side in ("l", "r"):
                wrist = quat(world["hand_" + side].rotation)
                changes.update(
                    sambo_rig.arms(
                        local, world, side, forward, up, (0.0, 0.0, 0.0), wrist, "neutral", -phase
                    )
                )
        prior = 0.0
        for bone, offset in zip(neck, (3.65, 1.5, 0.0)):
            outer = quat(world[bone].rotation)
            parent = mul(outer, inv(quat(local[bone].rotation)))
            position = add(
                vec(local[bone].translation), turn(inv(parent), scale(head_forward, prior - offset))
            )
            rotation = quat(local[bone].rotation)
            if bone == "neck_01" and counter is not None:
                rotation = counter
            if bone == "head":
                tilt = axis_angle(cross(head_forward, (0.0, 0.0, -1.0)), pitch)
                eye_mid = turn(outer, (6.562, 9.115, 0.018))
                position = add(position, turn(inv(parent), sub(eye_mid, turn(tilt, eye_mid))))
                rotation = mul(inv(parent), mul(tilt, outer))
            changes[bone] = (position, rotation)
            prior = offset
        for bone, (positions, rotations, scales) in keys.items():
            p, r = changes.get(bone, (vec(local[bone].translation), quat(local[bone].rotation)))
            positions.append(unreal.Vector(*p))
            rotations.append(unreal.Quat(*unit(r)))
            scales.append(local[bone].scale3d)
    controller = unreal.AnimSequencerController()
    controller.set_model(output.get_editor_property("data_model_interface"))
    controller.open_bracket("Shape the standing posture and maintain floor contact", False)
    try:
        if dance:
            controller.set_number_of_frames(unreal.FrameNumber(total_keys - 1), False)
        for bone, data in keys.items():
            if not controller.set_bone_track_keys(bone, *data, False):
                raise RuntimeError(f"Could not key {bone}")
    finally:
        controller.close_bracket(False)
    for eye, directions in curves[role].items():
        for direction, values in directions.items():
            if max(values) <= 0:
                continue
            if len(values) != total_keys:
                raise ValueError(f"Unexpected eye curve timing on {eye}/{direction}")
            name = "CTRL_expressions_eyeLook" + direction + eye
            unreal.AnimationLibrary.add_curve(
                output, name, unreal.RawCurveTrackTypes.RCT_FLOAT, False
            )
            unreal.AnimationLibrary.add_float_curve_keys(
                output, name, [i / 30 for i in range(total_keys)], values
            )
    if not EDITOR.save_loaded_asset(output, False):
        raise RuntimeError(f"Could not save {destination}")
    return output
