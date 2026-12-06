"""Render the native neutral stance camera views and greeting from the accepted pose.

Run with the native Movie Render Queue job runner. Supply the capture root,
accepted side Level Sequence, local bone-offset JSON and view via the
JIUQUEST_NATIVE_ROOT, JIUQUEST_STANDING_SEQUENCE, JIUQUEST_STANDING_OFFSETS
and JIUQUEST_STANDING_VIEW environment variables.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import sys

import unreal

sys.path.insert(0, str(Path(__file__).resolve().parent / "standing_rig"))
from animate_reference_idle import moving_sequence
from fit_reference_stance import fitted_jacket, sequence_for as fit_sequence
from prepare_reference_gi_collar import prepare as prepare_collar

ROOT = Path(os.environ["JIUQUEST_NATIVE_ROOT"])
SEQUENCE = os.environ["JIUQUEST_STANDING_SEQUENCE"]
config = Path(os.environ["JIUQUEST_STANDING_OFFSETS"]).read_bytes()
recipe = json.loads(config)
offsets = recipe.get("roles", recipe)
folder = SEQUENCE.rsplit("/", 1)[0]
source_digest = hashlib.sha256(config).hexdigest()[:10]
destination = folder + "/Arena_" + source_digest
motion_folder = "/Game/StandingReferenceMotionV1/Source_" + source_digest
job = "reference_stance_clip"
assets = unreal.EditorAssetLibrary
sys.path.insert(0, str(ROOT / "athletic-motion-20261118/baseline-lib"))
import cl_capture


def product(a, b):
    x, y, z, w = a
    i, j, k, t = b
    return [w*i + x*t + y*k - z*j, w*j - x*k + y*t + z*i,
            w*k + x*j - y*i + z*t, w*t - x*i - y*j - z*k]


def partial_rotation(q, weight):
    # Shortest spherical path from identity. The center of the greeting uses
    # the original motion at full fidelity; its first and last poses match the loop.
    if q[3] < 0:
        q = [-x for x in q]
    angle = math.acos(max(-1., min(1., q[3])))
    if angle < 1e-7:
        return [0., 0., 0., 1.]
    scale = math.sin(weight * angle) / math.sin(angle)
    return [q[0]*scale, q[1]*scale, q[2]*scale, math.cos(weight*angle)]


def greeting_animation(source, role):
    target = destination + "/" + source.get_name()
    if assets.does_asset_exist(target):
        return unreal.load_asset(target)
    animation = assets.duplicate_asset(source.get_path_name(), target)
    assert animation and animation.get_path_name().startswith(destination + "/")
    options = unreal.AnimPoseEvaluationOptions()
    options.evaluation_type = unreal.AnimDataEvalType.RAW
    options.should_retarget = False
    options.extract_root_motion = False
    options.incorporate_root_motion_into_pose = True
    delta = offsets[role]["deltaLocalByBone"]
    positions = offsets[role].get("offsetLocalCmByBone", {})
    tracks = {name: ([], [], []) for name in dict.fromkeys([*delta, *positions])}
    count = unreal.AnimationLibrary.get_num_keys(source)
    for frame in range(count):
        pose = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, frame, options)
        distance = max(0, min(frame, count - 2 - frame))
        u = min(1., distance / 19.)
        weight = 1. - u*u*(3. - 2.*u)
        for bone in tracks:
            raw = unreal.AnimPoseExtensions.get_bone_pose(pose, bone, unreal.AnimPoseSpaces.LOCAL)
            q = raw.rotation
            rotation = delta.get(bone, (0., 0., 0., 1.))
            changed = product(partial_rotation(rotation, weight), [q.x, q.y, q.z, q.w])
            dx, dy, dz = positions.get(bone, (0., 0., 0.))
            t = raw.translation
            tracks[bone][0].append(unreal.Vector(t.x + weight*dx, t.y + weight*dy, t.z + weight*dz))
            tracks[bone][1].append(unreal.Quat(*changed))
            tracks[bone][2].append(raw.scale3d)
    controller = unreal.AnimSequencerController()
    controller.set_model(animation.get_editor_property("data_model_interface"))
    controller.open_bracket("Match the neutral standing pose at the greeting endpoints", False)
    try:
        for bone, keys in tracks.items():
            assert controller.set_bone_track_keys(bone, *keys, False), bone
    finally:
        controller.close_bracket(False)
    assert assets.save_loaded_asset(animation, False)
    return animation


def sequence_for(source, greeting):
    target = destination + "/" + source.rsplit("/", 1)[1]
    if assets.does_asset_exist(target):
        return target
    sequence = assets.duplicate_asset(source, target)
    assert sequence and sequence.get_path_name().startswith(destination + "/")
    bound_roles = set()
    for binding in sequence.get_bindings():
        for track in binding.get_tracks():
            if not isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                continue
            for section in track.get_sections():
                params = section.get_editor_property("params")
                original = params.animation
                if original is None:
                    continue
                role = original.get_name().rsplit("_", 1)[-1]
                assert role in offsets, "Unexpected skeletal animation " + original.get_name()
                if greeting:
                    params.animation = greeting_animation(original, role)
                else:
                    params.animation = unreal.load_asset(folder + "/AS_StandingReference_" + role)
                assert params.animation
                section.set_editor_property("params", params)
                bound_roles.add(role)
    assert bound_roles == {"Attacker", "Defender"}
    assert assets.save_loaded_asset(sequence, False)
    return target


def shot():
    view = os.environ["JIUQUEST_STANDING_VIEW"]
    assert view in {"standing-stance-fighter-side", "standing-stance-fighter-front",
                    "standing-stance-opponent-side", "standing-stance-opponent-front", "match-greeting-fighter-side"}
    path = ROOT / "out" / ("athletic-motion-20261118-final-nape-v1-" + view) / "report.json"
    spec = json.loads(path.read_text(encoding="utf-8-sig"))["spec"]
    greeting = view.startswith("match-greeting")
    if view == "standing-stance-fighter-side":
        spec["sequence"] = SEQUENCE
    else:
        spec["sequence"] = sequence_for(spec["sequence"], greeting)
    if spec.get("probeSequence"):
        spec["probeSequence"] = sequence_for(spec["probeSequence"], False) if "opponent" in view else SEQUENCE
    def final_sequence(source, is_greeting=False):
        fitted = fit_sequence(source, motion_folder + "/FittedNapeV1", is_greeting)
        return moving_sequence(fitted, motion_folder + "/MovingIdleV1", is_greeting)

    if greeting:
        final_sequence(SEQUENCE)
    spec["sequence"] = final_sequence(spec["sequence"], greeting)
    if spec.get("probeSequence"):
        spec["probeSequence"] = final_sequence(spec["probeSequence"])
    outfits = set(spec["outfitMeshes"].values())
    accepted = "/Game/AthleticFit_20261117/MotionNapeV1/SK_standing_gi_AthleticNapeV1"
    if outfits != {accepted + "." + accepted.rsplit("/", 1)[1]}:
        raise ValueError("Expected the motion capture's athletic standing gi on both actors")
    output = Path(os.environ["CLAUDELOOK_OUT"])
    package = "/Game/AthleticFit_20261117/StandingReferenceCollarV1/SK_MovingStandingGi"
    patch = output / "standing-gi-collar.json"
    if not assets.does_asset_exist(package):
        prepare_collar(ROOT / "out/athletic-20261117-inspect-v1/standing-gi.json",
                       ROOT / "out/athletic-motion-20261118-author-nape-v1/standing-gi-readback.json", patch)
    jacket = fitted_jacket(patch, package, output / "standing-gi-collar-native.json")
    spec["outfitMeshes"] = {role: jacket for role in spec["outfitMeshes"]}
    if greeting:
        spec["frames"] = list(range(99))
    spec.update(job=job, stem="pose-{frame:04d}", spatialSamples=32, renderWarmUp=32,
                engineWarmUp=32, timeoutSeconds=2600)
    return spec


cl_capture.run(job, shot)
