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

ROOT = Path(os.environ["JIUQUEST_NATIVE_ROOT"])
SEQUENCE = os.environ["JIUQUEST_STANDING_SEQUENCE"]
config = Path(os.environ["JIUQUEST_STANDING_OFFSETS"]).read_bytes()
recipe = json.loads(config)
offsets = recipe.get("roles", recipe)
folder = SEQUENCE.rsplit("/", 1)[0]
pose_digest = hashlib.sha256(config).hexdigest()
destination = folder + "/Arena_" + pose_digest[:10]
completion_tag = "JiuQuestStandingSource"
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
    animation = unreal.load_asset(target) if assets.does_asset_exist(target) else None
    if animation and assets.get_metadata_tag(animation, completion_tag) == pose_digest:
        return animation
    if animation is None:
        animation = assets.duplicate_asset(source.get_path_name(), target)
    assert animation and animation.get_path_name().startswith(destination + "/")
    options = unreal.AnimPoseEvaluationOptions()
    options.evaluation_type = unreal.AnimDataEvalType.RAW
    options.should_retarget = False
    options.extract_root_motion = False
    options.incorporate_root_motion_into_pose = True
    reference = unreal.load_asset(folder + "/AS_StandingReference_" + role)
    assert reference, "Missing accepted standing animation for " + role
    first = unreal.AnimPoseExtensions.get_anim_pose_at_frame(reference, 0, options)
    count = unreal.AnimationLibrary.get_num_keys(source)
    # The 99-frame sequence places a 97-frame gesture between its two
    # neutral holds. The gesture asset also carries one closing sample.
    assert count == 98, f"Unexpected native greeting sample count: {count}"
    model = animation.get_editor_property("data_model_interface")
    names = [str(name) for name in model.get_bone_track_names()]
    targets = {name: unreal.AnimPoseExtensions.get_bone_pose(first, name, unreal.AnimPoseSpaces.LOCAL) for name in names}
    # Preserve the greeting's timing and movement. Correct its two resting
    # poses relative to the original endpoint on that end of the clip.
    corrections = []
    for endpoint in (0, count-2):
        original = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, endpoint, options)
        side = {}
        for name, target_pose in targets.items():
            start = unreal.AnimPoseExtensions.get_bone_pose(original, name, unreal.AnimPoseSpaces.LOCAL)
            q, end = start.rotation, target_pose.rotation
            side[name] = (target_pose.translation - start.translation,
                          product([end.x,end.y,end.z,end.w], [-q.x,-q.y,-q.z,q.w]),
                          target_pose.scale3d - start.scale3d)
        corrections.append(side)
    tracks = {name: ([], [], []) for name in names}
    for frame in range(count):
        pose = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, min(frame, count-2), options)
        distance = max(0, min(frame, count - 2 - frame))
        u = min(1., distance / 19.)
        weight = 1. - u*u*(3. - 2.*u)
        for bone in tracks:
            raw = unreal.AnimPoseExtensions.get_bone_pose(pose, bone, unreal.AnimPoseSpaces.LOCAL)
            position, correction, scale = corrections[int(frame >= count//2)][bone]
            q = raw.rotation
            rotation = product(partial_rotation(correction, weight), [q.x,q.y,q.z,q.w])
            tracks[bone][0].append(raw.translation + position * weight)
            tracks[bone][1].append(unreal.Quat(*rotation))
            tracks[bone][2].append(raw.scale3d + scale * weight)
    controller = unreal.AnimSequencerController()
    controller.set_model(animation.get_editor_property("data_model_interface"))
    controller.open_bracket("Match the neutral standing pose at the greeting endpoints", False)
    try:
        for bone, keys in tracks.items():
            assert controller.set_bone_track_keys(bone, *keys, False), bone
    finally:
        controller.close_bracket(False)
    assets.set_metadata_tag(animation, completion_tag, pose_digest)
    assert assets.save_loaded_asset(animation, False)
    return animation


def sequence_for(source, greeting):
    target = destination + "/" + source.rsplit("/", 1)[1]
    sequence = unreal.load_asset(target) if assets.does_asset_exist(target) else None
    if sequence and assets.get_metadata_tag(sequence, completion_tag) == pose_digest:
        return target
    if sequence is None:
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
                if greeting and original.get_name().startswith('AS_MO_match_greeting_'):
                    assert section.get_start_frame() == 1 and section.get_end_frame() == 98
                    params.animation = greeting_animation(original, role)
                else:
                    params.animation = unreal.load_asset(folder + "/AS_StandingReference_" + role)
                    if greeting:
                        # The original opening held the old loop's middle frame.
                        # The selected-pair animation starts on neutral frame zero.
                        params.start_frame_offset = unreal.FrameNumber(0)
                        params.first_loop_start_frame_offset = unreal.FrameNumber(0)
                assert params.animation
                section.set_editor_property("params", params)
                bound_roles.add(role)
    assert bound_roles == {"Attacker", "Defender"}
    assets.set_metadata_tag(sequence, completion_tag, pose_digest)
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
    # Use the published portrait garments on every frame, including the
    # central greeting that rises above the neutral shoulder line.
    spec["outfitMeshes"] = {
        role: "/Game/AthleticFit_20261117/V1/" + mesh + "." + mesh
        for role, mesh in (("Attacker", "SK_standing_tail_gi_AthleticV1"), ("Defender", "SK_standing_gi_AthleticV1"))
    }
    spec.update(job=job, stem="pose-{frame:04d}", spatialSamples=32, renderWarmUp=32,
                engineWarmUp=32, timeoutSeconds=2600)
    return spec


cl_capture.run(job, shot)
