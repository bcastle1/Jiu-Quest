"""Layer a gentle, planted upper-body idle over the fitted wrestling sequence."""

import math

from fit_reference_stance import (
    add,
    align,
    axis_angle,
    cross,
    duplicate_sequence,
    inv,
    mul,
    quat,
    scale,
    sub,
    unit,
    vec,
)

import unreal


def idle_phase(frame, greeting):
    if not greeting:
        return math.tau * frame / 54, 1.0
    # The long greeting take starts at Level Sequence frame 1.
    frame += 1
    # The greeting starts from the midpoint poster and returns to loop frame zero.
    distance = min(frame, max(0, 98 - frame))
    t = min(1.0, distance / 10)
    strength = 1 - t * t * (3 - 2 * t)
    loop_frame = frame + 27 if frame < 49 else min(frame, 98) - 98
    return math.tau * loop_frame / 54, strength


def moving_animation(source, destination, greeting):
    library = unreal.EditorAssetLibrary
    path = destination + "/" + source.get_name()
    if library.does_asset_exist(path):
        return unreal.load_asset(path)
    clip = library.duplicate_asset(source.get_path_name(), path)
    assert clip and clip.get_path_name().startswith(destination + "/")
    opts = unreal.AnimPoseEvaluationOptions()
    opts.evaluation_type = unreal.AnimDataEvalType.RAW
    opts.should_retarget = False
    opts.extract_root_motion = False
    opts.incorporate_root_motion_into_pose = True
    extension = unreal.AnimPoseExtensions
    bones = ("spine_01", "upperarm_l", "upperarm_r", "head")
    keys = {name: ([], [], []) for name in bones}
    white = source.get_name().endswith("Attacker")
    for f in range(unreal.AnimationLibrary.get_num_keys(source)):
        pose = extension.get_anim_pose_at_frame(source, f, opts)
        world = {
            n: extension.get_bone_pose(pose, n, unreal.AnimPoseSpaces.WORLD)
            for n in (*bones, "pelvis")
        }
        local = {
            n: extension.get_bone_pose(pose, n, unreal.AnimPoseSpaces.LOCAL)
            for n in bones
        }
        # All added motion crosses zero at the painted starting pose and the
        # midpoint poster. The second harmonic offsets each athlete's timing.
        phase, strength = idle_phase(f, greeting)
        swing = strength * math.sin(phase)
        echo = strength * math.sin(2 * phase)
        forward = sub(vec(world["head"].translation), vec(world["pelvis"].translation))
        forward = unit((forward[0], forward[1], 0.0))
        lateral = cross((0.0, 0.0, 1.0), forward)
        torso = sub(vec(world["head"].translation), vec(world["spine_01"].translation))
        fore = 0.98 * swing + (0.19 if white else -0.22) * echo
        across = (-0.58 if white else 0.49) * swing + 0.11 * echo
        rise = (0.30 if white else -0.23) * echo
        offset = add(
            add(scale(forward, fore), scale(lateral, across)), (0.0, 0.0, rise)
        )
        torso_turn = align(torso, add(torso, offset))
        for name in bones:
            rotation = quat(world[name].rotation)
            parent = mul(rotation, inv(quat(local[name].rotation)))
            if name == "spine_01":
                desired = mul(torso_turn, rotation)
            elif name == "head":
                # Counter the torso's added rotation to retain the authored gaze.
                desired = mul(inv(torso_turn), rotation)
            else:
                sign = 1 if name.endswith("_l") else -1
                amount = (0.98 if white else -0.92) * sign * swing + (
                    0.23 if sign == 1 else -0.34
                ) * echo
                desired = mul(axis_angle(lateral, amount), rotation)
            keys[name][0].append(local[name].translation)
            keys[name][1].append(unreal.Quat(*unit(mul(inv(parent), desired))))
            keys[name][2].append(local[name].scale3d)
    control = unreal.AnimSequencerController()
    control.set_model(clip.get_editor_property("data_model_interface"))
    control.open_bracket("Add planted breathing and weight shift", False)
    try:
        for name, track in keys.items():
            assert control.set_bone_track_keys(name, *track, False), name
    finally:
        control.close_bracket(False)
    assert library.save_loaded_asset(clip, False)
    return clip


def moving_sequence(source, destination, greeting=False):
    """Duplicate an already fitted idle or greeting as a moving Level Sequence."""
    return duplicate_sequence(source, destination, moving_animation, greeting)
