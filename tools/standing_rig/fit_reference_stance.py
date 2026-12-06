"""Relax both shoulder caps with two-link IK that preserves hand pose."""

import json
import math
from pathlib import Path

import unreal


def fitted_jacket(patch_path, output_package, report_path):
    """Create or load the private skeletal-mesh variant for one source jacket."""
    if (
        not output_package.startswith("/Game/AthleticFit_20261117/")
        or ".." in output_package
    ):
        raise ValueError("Choose an AthleticFit variant package for the fitted jacket")
    assets = unreal.EditorAssetLibrary
    if assets.does_asset_exist(output_package):
        return unreal.load_asset(output_package).get_path_name()
    patch_path = Path(patch_path)
    source = json.loads(patch_path.read_text(encoding="utf-8-sig"))["sourceMesh"]
    mesh = unreal.AthleticFitNativeLibrary.create_position_variant(
        unreal.load_asset(source), str(patch_path), output_package, str(report_path)
    )
    if not isinstance(mesh, unreal.SkeletalMesh) or not assets.save_loaded_asset(
        mesh, False
    ):
        raise RuntimeError("Could not create the fitted reference jacket")
    return mesh.get_path_name()


def add(a, b):
    return tuple(x + y for x, y in zip(a, b))


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def scale(a, k):
    return tuple(x * k for x in a)


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def norm(a):
    return math.sqrt(dot(a, a))


def unit(a):
    return scale(a, 1 / norm(a))


def cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def vec(v):
    return (v.x, v.y, v.z)


def quat(q):
    return (q.x, q.y, q.z, q.w)


def inv(q):
    return (-q[0], -q[1], -q[2], q[3])


def mul(a, b):
    v = add(add(scale(b[:3], a[3]), scale(a[:3], b[3])), cross(a[:3], b[:3]))
    return (*v, a[3] * b[3] - dot(a[:3], b[:3]))


def turn(q, v):
    return mul(mul(q, (*v, 0)), inv(q))[:3]


def axis_angle(axis, angle):
    a = math.radians(angle) / 2
    return (*scale(unit(axis), math.sin(a)), math.cos(a))


def align(a, b):
    x, y = unit(a), unit(b)
    return unit((*cross(x, y), 1 + max(-1.0, min(1.0, dot(x, y)))))


def arm_pose(local, world, side, angle, lower, forward):
    names = ["clavicle_" + side, "upperarm_" + side, "lowerarm_" + side, "hand_" + side]
    clav, upper, lower_arm, hand = names
    cp, sp, ep, wp = [vec(world[n].translation) for n in names]
    cr, sr, er, wr = [quat(world[n].rotation) for n in names]
    parent = mul(cr, inv(quat(local[clav].rotation)))
    down = (0.0, 0.0, -1.0)
    drag = add(scale(down, lower), scale(forward, 0.16 * lower))
    cap_turn = axis_angle(cross(sub(sp, cp), down), angle)
    revised_clav = mul(cap_turn, cr)
    shoulder = add(add(cp, drag), turn(cap_turn, sub(sp, cp)))
    reach = norm(sub(wp, shoulder))
    ray = unit(sub(wp, shoulder))
    a, b = norm(sub(ep, sp)), norm(sub(wp, ep))
    assert abs(a - b) < reach < a + b, "Wrist unreachable after shoulder relaxation"
    axial = (a * a - b * b + reach * reach) / (2 * reach)
    pole = unit(sub(sub(ep, shoulder), scale(ray, dot(sub(ep, shoulder), ray))))
    elbow = add(
        add(shoulder, scale(ray, axial)),
        scale(pole, math.sqrt(max(0.0, a * a - axial * axial))),
    )
    upper_global = mul(align(sub(ep, sp), sub(elbow, shoulder)), sr)
    lower_global = mul(align(sub(wp, ep), sub(wp, elbow)), er)
    return {
        clav: (
            add(vec(local[clav].translation), turn(inv(parent), drag)),
            mul(inv(parent), revised_clav),
        ),
        upper: (vec(local[upper].translation), mul(inv(revised_clav), upper_global)),
        lower_arm: (
            vec(local[lower_arm].translation),
            mul(inv(upper_global), lower_global),
        ),
        hand: (vec(local[hand].translation), mul(inv(lower_global), wr)),
    }


def corrected_animation(source, output_folder, greeting):
    dest = output_folder + "/" + source.get_name()
    a = unreal.EditorAssetLibrary
    if a.does_asset_exist(dest):
        return unreal.load_asset(dest)
    clip = a.duplicate_asset(source.get_path_name(), dest)
    assert clip and clip.get_path_name().startswith(output_folder + "/")
    options = unreal.AnimPoseEvaluationOptions()
    options.evaluation_type = unreal.AnimDataEvalType.RAW
    options.should_retarget = False
    options.extract_root_motion = False
    options.incorporate_root_motion_into_pose = True
    ext = unreal.AnimPoseExtensions
    names = [
        n + "_" + side
        for side in ("l", "r")
        for n in ("clavicle", "upperarm", "lowerarm", "hand")
    ]
    necks = ["neck_01", "neck_02", "head"]
    keys = {n: ([], [], []) for n in [*names, *necks]}
    frames = unreal.AnimationLibrary.get_num_keys(source)
    angle, lower = 21.0, 1.5
    curve_weights = []
    for f in range(frames):
        pose = ext.get_anim_pose_at_frame(source, f, options)

        loc = {n: ext.get_bone_pose(pose, n, unreal.AnimPoseSpaces.LOCAL) for n in keys}
        world = {
            n: ext.get_bone_pose(pose, n, unreal.AnimPoseSpaces.WORLD)
            for n in [*keys, "pelvis"]
        }
        forward = sub(vec(world["head"].translation), vec(world["pelvis"].translation))
        forward = unit((forward[0], forward[1], 0.0))
        u = max(0.0, min(1.0, min(f, frames - 2 - f) / 19.0))
        weight = (1 - u * u * (3 - 2 * u)) if greeting else 1
        curve_weights.append(weight)
        changed = (
            {}
            if weight == 0
            else {
                n: p
                for side in ("l", "r")
                for n, p in arm_pose(
                    loc, world, side, angle * weight, lower * weight, forward
                ).items()
            }
        )
        prior = 0.0
        for n, offset in zip(necks, [3.65, 1.5, 0.0]):
            # Lean the rear neck from its lowered origin toward the unchanged
            # hairline. The compensating head key keeps eyes and hair aligned.
            parent = mul(quat(world[n].rotation), inv(quat(loc[n].rotation)))
            local_offset = turn(inv(parent), scale(forward, (prior - offset) * weight))
            changed[n] = (
                add(vec(loc[n].translation), local_offset),
                quat(loc[n].rotation),
            )
            prior = offset
        n = "head"
        original_world = quat(world[n].rotation)
        parent = mul(original_world, inv(quat(loc[n].rotation)))
        pitch = axis_angle(cross(forward, (0.0, 0.0, -1.0)), 5.5 * weight)
        # Use the midpoint of the original DNA eye pivots as the pivot.
        # Eye height and horizontal alignment survive the subtle nod.
        eyes = turn(original_world, (6.562, 9.115, 0.018))
        move = turn(inv(parent), sub(eyes, turn(pitch, eyes)))
        changed[n] = (
            add(changed[n][0], move),
            mul(inv(parent), mul(pitch, original_world)),
        )
        for n in keys:
            pos, rot = changed.get(n, (vec(loc[n].translation), quat(loc[n].rotation)))
            keys[n][0].append(unreal.Vector(*pos))
            keys[n][1].append(unreal.Quat(*unit(rot)))
            keys[n][2].append(loc[n].scale3d)
    ctrl = unreal.AnimSequencerController()
    ctrl.set_model(clip.get_editor_property("data_model_interface"))
    ctrl.open_bracket("Relax shoulder caps and maintain the original wrists", False)
    try:
        for n, tracks in keys.items():
            assert ctrl.set_bone_track_keys(n, *tracks, False), n
    finally:
        ctrl.close_bracket(False)
    role = source.get_name().rsplit("_", 1)[-1]
    controls = {
        "Attacker": {"UpL": 0.718, "UpR": 0.70, "RightL": 0.425},
        "Defender": {"UpL": 0.851, "UpR": 0.83, "RightL": 0.695, "RightR": 0.233},
    }[role]
    times = [i / 30 for i in range(frames)]
    for name, amount in controls.items():
        curve = "CTRL_expressions_eyeLook" + name
        unreal.AnimationLibrary.add_curve(
            clip, curve, unreal.RawCurveTrackTypes.RCT_FLOAT, False
        )
        unreal.AnimationLibrary.add_float_curve_keys(
            clip, curve, times, [amount * w for w in curve_weights]
        )
    assert a.save_loaded_asset(clip, False)
    return clip


def duplicate_sequence(source, output_folder, build_animation, greeting):
    """Duplicate both bindings before assigning edited animation clips."""
    if (
        not output_folder.startswith("/Game/")
        or ".." in output_folder
        or source.startswith(output_folder + "/")
    ):
        raise ValueError("Choose a separate /Game folder for the fitted sequences")
    a = unreal.EditorAssetLibrary
    path = output_folder + "/" + source.split("/")[-1]
    seq = (
        unreal.load_asset(path)
        if a.does_asset_exist(path)
        else a.duplicate_asset(source, path)
    )
    assert seq and seq.get_path_name().startswith(output_folder + "/")
    sections = {"Attacker": [], "Defender": []}
    for bind in seq.get_bindings():
        for track in bind.get_tracks():
            if not isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                continue
            for section in track.get_sections():
                p = section.get_editor_property("params")
                if not p.animation:
                    continue
                role = p.animation.get_name().rsplit("_", 1)[-1]
                sections[role].append((section, p))
    modified = False
    for role, tracks in sections.items():
        starts = sorted(section.get_start_frame() for section, _ in tracks)
        if (greeting and starts != [0, 1, 98]) or (not greeting and len(tracks) != 1):
            raise ValueError(
                f"Unexpected {role} animation sections on {source}: {starts}"
            )
        for section, params in tracks:
            # The greeting has a one-frame bookend at each end. Its section
            # offsets already select idle frame 27 at entry and frame 0 at exit.
            endpoint = greeting and section.get_start_frame() in (0, 98)
            if endpoint:
                animation = unreal.load_asset(
                    output_folder + "/AS_StandingReference_" + role
                )
                if not animation:
                    raise ValueError(
                        "Build the fitted idle sequence before its greeting"
                    )
            elif params.animation.get_path_name().startswith(output_folder + "/"):
                continue
            else:
                animation = build_animation(params.animation, output_folder, greeting)
            if params.animation != animation:
                params.animation = animation
                section.set_editor_property("params", params)
                modified = True
    if modified:
        assert a.save_loaded_asset(seq, False)
    return path


def sequence_for(source, output_folder, greeting=False):
    """Fit the shoulders, collar line, head tilt and eye direction for both actors."""
    return duplicate_sequence(source, output_folder, corrected_animation, greeting)
