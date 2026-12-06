"""Author a Sumo take with Unreal Python, using the original paired sequence.

Call bake() on each original animation. Supply its actual role's capture state
after sequence rebinding, the figure holding Sumo, and a new Unreal asset path.
The opponent-side take rebinds the original Attacker track to the navy athlete.
The input rig and optional ready-hands donor use the same MetaHuman skeleton.
"""
import math
import re

import unreal

from rig_math import add, align, arm_pose, axis_angle, cross, dot, inv, mul, norm, quat, scale, sub, turn, unit, vec
from sambo_rig import chain


NECK = ("neck_01", "neck_02", "head")
SPINE = ("spine_01", "spine_02", "spine_03", "spine_04", "spine_05")
ARMS = tuple(f"{bone}_{side}" for side in "lr" for bone in ("clavicle", "upperarm", "lowerarm", "hand"))
LEGS = tuple(f"{bone}_{side}" for side in "lr" for bone in ("thigh", "calf", "foot"))
FINGERS = tuple(f"{bone}_{joint:02d}_{side}" for side in "lr"
                for bone in ("thumb", "index", "middle", "ring", "pinky") for joint in (1, 2, 3))
POSE = unreal.AnimPoseExtensions
SPACE = unreal.AnimPoseSpaces


def reject_axis(delta, axis):
    return sub(delta, scale(axis, dot(delta, axis)))


def parent_rotation(local, world, bone):
    return mul(quat(world[bone].rotation), inv(quat(local[bone].rotation)))


def rotated_local(local, world, bone, delta):
    parent = parent_rotation(local, world, bone)
    return mul(inv(parent), mul(delta, quat(world[bone].rotation)))


def axes(actor_state):
    """Express the facing direction, floor normal and fixed side-camera direction in rig space."""
    fields = re.findall(r"[XYZW]=(-?[\d.]+)", actor_state["bodyWorldTransform"])
    world_to_rig = inv(tuple(float(number) for number in fields[:4]))
    joints = actor_state["worldJoints"]
    direction = sub(joints["head"], joints["pelvis"])
    forward = unit((direction[0], direction[1], 0))
    return tuple(turn(world_to_rig, v) for v in (forward, (0, 0, 1), (1, 0, 0)))


def shape_sumo(local, world, donor_pose, forward_hint, up, yaw, phase):
    def position(bone):
        return vec(world[bone].translation)

    def rotation(bone):
        return quat(world[bone].rotation)

    def local_position(bone):
        return vec(local[bone].translation)

    def parent(bone):
        return parent_rotation(local, world, bone)

    lateral = unit(reject_axis(sub(position("thigh_l"), position("thigh_r")), up))
    forward = unit(reject_axis(reject_axis(forward_hint, lateral), up))
    pivot = axis_angle(up, yaw)
    base_rise = add(scale(up, 10), scale(forward, 1.5))
    sway = add(scale(lateral, 2.4 * math.sin(phase)), scale(up, 0.83 * (1 - math.cos(phase))))
    sway = add(sway, scale(forward, 0.45 * math.sin(phase)))
    rise = add(base_rise, sway)
    pivot_compensation = sub(sway, turn(inv(pivot), sway))
    changed = {"pelvis": (
        add(local_position("pelvis"), turn(inv(parent("pelvis")), rise)),
        rotated_local(local, world, "pelvis", pivot),
    )}

    # Spread the forward curve through the ribs. The shoulders follow the sum
    # of these offsets, so the arms solve from the same shirt silhouette.
    offsets = (0.4, 1.1, 1.65, 1.8, 1.65)
    bow = turn(inv(pivot), forward)
    for bone, amount in zip(SPINE, offsets):
        shift = turn(inv(parent(bone)), scale(bow, amount))
        changed[bone] = add(local_position(bone), shift), quat(local[bone].rotation)
    shoulder_shift = add(rise, scale(bow, sum(offsets)))

    for side, sign in (("l", 1), ("r", -1)):
        outward = scale(lateral, sign)
        thigh, shin, foot, ball = [f"{b}_{side}" for b in ("thigh", "calf", "foot", "ball")]
        original_toes = sub(position(ball), position(foot))
        toe_height = dot(original_toes, up)
        foot_axis = unit(add(scale(forward, 0.78), scale(outward, 0.62)))
        sole_length = math.sqrt(norm(original_toes) ** 2 - toe_height ** 2)
        toes = add(scale(foot_axis, sole_length), scale(up, toe_height))
        ankle = add(add(position(foot), scale(outward, 6.5)), scale(forward, 2.5 * sign))
        ankle = add(ankle, pivot_compensation)
        leg_pole = add(scale(outward, 35), scale(forward, 21))
        foot_rotation = mul(align(original_toes, toes), rotation(foot))
        changed.update(chain(None, world, local, (thigh, shin, foot), add(position(thigh), rise),
                             ankle, foot_rotation, leg_pole))

        clav, upper, fore, hand = [f"{b}_{side}" for b in ("clavicle", "upperarm", "lowerarm", "hand")]
        drag = add(scale(up, -1.1), scale(forward, 0.5))
        upper_offset = sub(position(upper), position(clav))
        cap = axis_angle(cross(upper_offset, scale(up, -1)), 13)
        clav_rotation = mul(cap, rotation(clav))
        shoulder = add(add(add(position(clav), shoulder_shift), drag), turn(cap, upper_offset))
        changed[clav] = (
            add(local_position(clav), turn(inv(parent(clav)), drag)),
            mul(inv(parent(clav)), clav_rotation),
        )
        wrist = add(add(position("pelvis"), rise), scale(outward, 21 + 1.4 * sign))
        wrist = add(wrist, scale(forward, 23 + 0.8 * sign * math.sin(phase)))
        wrist = add(wrist, scale(up, 2 + 1.4 * sign))
        finger_axis = sub(position("middle_01_" + side), position(hand))
        lowered_fingers = unit(add(add(scale(up, -0.74), scale(forward, 0.44)), scale(outward, -0.36)))
        hand_rotation = mul(align(finger_axis, lowered_fingers), rotation(hand))
        elbow_pole = add(add(scale(outward, 15), scale(forward, -9)), scale(up, -17))
        arm = chain(None, world, local, (upper, fore, hand), shoulder, wrist, hand_rotation, elbow_pole)
        origin, relative = arm[upper]
        arm[upper] = origin, mul(inv(clav_rotation), mul(parent(upper), relative))
        changed.update(arm)
    for bone in FINGERS:
        donor = POSE.get_bone_pose(donor_pose, bone, SPACE.LOCAL)
        changed[bone] = local_position(bone), quat(donor.rotation)
    return changed


def shape_partner(local, world, forward):
    changed = {}
    for side in "lr":
        for strength in (1, 0.8, 0.6, 0.4, 0.2, 0):
            try:
                arm = arm_pose(local, world, side, 20 * strength, 1.35 * strength, forward)
                changed.update(arm)
                break
            except AssertionError:
                if strength == 0:
                    raise
    return changed


def bake(source, destination, actor_state, *, selected, opponent_take, ready_hands=None):
    """Return a new animation asset. The caller supplies an unused destination path."""
    assets = unreal.EditorAssetLibrary
    if assets.does_asset_exist(destination):
        raise ValueError(f"Destination already exists: {destination}")
    opts = unreal.AnimPoseEvaluationOptions()
    opts.evaluation_type = unreal.AnimDataEvalType.RAW
    opts.should_retarget = False
    opts.extract_root_motion = False
    opts.incorporate_root_motion_into_pose = True
    out = assets.duplicate_asset(source.get_path_name(), destination)
    assert out
    if selected and ready_hands is None:
        ready_hands = unreal.load_asset("/Game/CodexHands_20261115_v1/AS_ReadyHands_Attacker")
    frames = unreal.AnimationLibrary.get_num_keys(source)
    track_bones = ARMS + NECK + (("pelvis",) + SPINE + LEGS + FINGERS if selected else ())
    keys = {bone: ([], [], []) for bone in track_bones}
    forward, up, camera = axes(actor_state)
    yaw = 53 if dot(cross(forward, camera), up) > 0 else -53

    for frame in range(frames):
        pose = POSE.get_anim_pose_at_frame(source, frame, opts)
        local = {b: POSE.get_bone_pose(pose, b, SPACE.LOCAL) for b in track_bones}
        extra = ("pelvis", "thigh_l", "thigh_r", "foot_l", "foot_r", "ball_l", "ball_r")
        world = {b: POSE.get_bone_pose(pose, b, SPACE.WORLD) for b in set(track_bones + extra)}
        if selected:
            donor_frame = frame % unreal.AnimationLibrary.get_num_keys(ready_hands)
            donor_pose = POSE.get_anim_pose_at_frame(ready_hands, donor_frame, opts)
            changed = shape_sumo(local, world, donor_pose, forward, up, yaw, frame * 2 * math.pi / 54)
        else:
            changed = shape_partner(local, world, forward)
        previous = 0
        for index, (bone, offset) in enumerate(zip(NECK, (3.1, 1.2, 0))):
            shift = turn(inv(parent_rotation(local, world, bone)), scale(forward, previous - offset))
            position = add(vec(local[bone].translation), shift)
            counter = -yaw * (0.34, 0.20, 0.39)[index] if selected else 0
            pitch = (1, 1, 0)[index] if selected else (2, 2, 3)[index]
            neck_turn = mul(axis_angle(up, counter), axis_angle(cross(forward, scale(up, -1)), pitch))
            changed[bone] = position, rotated_local(local, world, bone, neck_turn)
            previous = offset
        assert changed.keys() == keys.keys()
        for bone, (position, orientation) in changed.items():
            keys[bone][0].append(unreal.Vector(*position))
            keys[bone][1].append(unreal.Quat(*unit(orientation)))
            keys[bone][2].append(local[bone].scale3d)

    ctrl = unreal.AnimSequencerController()
    ctrl.set_model(out.get_editor_property("data_model_interface"))
    ctrl.open_bracket("Fit Sumo Base to the standing reference", False)
    try:
        for bone, tracks in keys.items():
            assert ctrl.set_bone_track_keys(bone, *tracks, False), bone
    finally:
        ctrl.close_bracket(False)
    for index, eye in enumerate("LR"):
        if opponent_take:
            horizontal = "Right"
            lateral = ((0.58, 0.15) if selected else (0.42, 0.02))[index]
            vertical = ((0.79, 0.77) if selected else (0.37, 0.35))[index]
        else:
            horizontal = "Left"
            lateral = ((0.21, 0.60) if selected else (0.14, 0.52))[index]
            vertical = (0.79, 0.77)[index] if selected else 0.43
        for axis, amount in (("Up", vertical), (horizontal, lateral)):
            curve = "CTRL_expressions_eyeLook" + axis + eye
            unreal.AnimationLibrary.add_curve(out, curve, unreal.RawCurveTrackTypes.RCT_FLOAT, False)
            unreal.AnimationLibrary.add_float_curve_keys(out, curve, [f / 30 for f in range(frames)], [amount] * frames)
    assert assets.save_loaded_asset(out, False)
    return out

