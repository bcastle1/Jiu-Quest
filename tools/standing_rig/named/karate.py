"""Author the paired Karate idle pictured in public/assets/unreal-stances/karate.webp.

Pass the source capture's bodyWorldTransform text for the role being authored.
The reference camera looks down the stage X axis. Y runs between the athletes and Z is up.
The 55th authored key closes the 54-frame loop.
"""
import math
import re

import unreal

from rig_math import add, align, arm_pose, axis_angle, cross, dot, inv, mul, norm, quat, scale, sub, turn, unit, vec


UP = (0., 0., 1.)
SPINE_YAW = {
    "pelvis": 38, "spine_01": 39, "spine_02": 42, "spine_03": 45,
    "spine_04": 48, "spine_05": 50, "neck_01": 32, "neck_02": 17, "head": 7,
}
PARENT = dict(zip(SPINE_YAW, ("root", *list(SPINE_YAW)[:-1])))
for side in ("l", "r"):
    for chain in (("pelvis", "thigh", "calf", "foot"), ("spine_05", "clavicle", "upperarm", "lowerarm", "hand")):
        parent = chain[0]
        for stem in chain[1:]:
            name = f"{stem}_{side}"
            PARENT[name] = parent
            parent = name

KNUCKLES = [f"{finger}_01_{side}" for side in ("l", "r") for finger in ("index", "middle", "pinky")]
EYES = {
    "Attacker": (("L", .468, "Left", .094), ("R", .443, "Left", .446)),
    "Defender": (("L", .754, "Right", .033), ("R", .725, "Left", .318)),
}


class FramePose:
    """Keep original and updated stage-space transforms for one animation frame."""

    def __init__(self, pose, actor_rotation, actor_location, shift):
        get = unreal.AnimPoseExtensions.get_bone_pose
        self.local = {b: get(pose, b, unreal.AnimPoseSpaces.LOCAL) for b in PARENT}
        raw = {b: get(pose, b, unreal.AnimPoseSpaces.WORLD) for b in ("root", *PARENT, *KNUCKLES)}
        self.source_pos = {b: add(actor_location, turn(actor_rotation, vec(t.translation))) for b, t in raw.items()}
        self.source_rot = {b: mul(actor_rotation, quat(t.rotation)) for b, t in raw.items()}
        self.pos = {"root": self.source_pos["root"]}
        self.rot = {"root": self.source_rot["root"]}
        self.shift = shift

    def origin(self, bone):
        parent = PARENT[bone]
        delta = mul(self.rot[parent], inv(self.source_rot[parent]))
        offset = turn(delta, sub(self.source_pos[bone], self.source_pos[parent]))
        origin = add(self.pos[parent], offset)
        return add(origin, self.shift) if bone == "pelvis" else origin

    def place(self, bone, rotation=None):
        parent = PARENT[bone]
        self.pos[bone] = self.origin(bone)
        self.rot[bone] = rotation or mul(mul(self.rot[parent], inv(self.source_rot[parent])), self.source_rot[bone])

    def aim_limb(self, near, middle, end, goal, pole):
        """Bend a two-link chain toward the pole while preserving both segment lengths."""
        source = self.source_pos
        start = self.origin(near)
        ray = unit(sub(goal, start))
        upper = norm(sub(source[middle], source[near]))
        lower = norm(sub(source[end], source[middle]))
        reach = min(upper + lower - .15, max(abs(upper - lower) + .15, norm(sub(goal, start))))
        axial = (upper * upper - lower * lower + reach * reach) / (2 * reach)
        pole_vector = sub(pole, start)
        bend = unit(sub(pole_vector, scale(ray, dot(pole_vector, ray))))
        hinge = add(add(start, scale(ray, axial)), scale(bend, math.sqrt(max(0., upper * upper - axial * axial))))
        tip = add(start, scale(ray, reach))
        self.place(near, mul(align(sub(source[middle], source[near]), sub(hinge, start)), self.source_rot[near]))
        self.place(middle, mul(align(sub(source[end], source[middle]), sub(tip, hinge)), self.source_rot[middle]))

    def pose_hand(self, side, direction):
        hand, forearm = f"hand_{side}", f"lowerarm_{side}"
        self.place(hand)
        forward = unit(direction)
        def hand_axis(vector):
            return turn(mul(self.rot[hand], inv(self.source_rot[hand])), vector)
        knuckles = sub(self.source_pos[f"middle_01_{side}"], self.source_pos[hand])
        self.rot[hand] = mul(align(hand_axis(knuckles), direction), self.rot[hand])
        across = hand_axis(sub(self.source_pos[f"index_01_{side}"], self.source_pos[f"pinky_01_{side}"]))
        normal = unit(sub(across, scale(forward, dot(across, forward))))
        thumb_up = unit(sub(UP, scale(forward, dot(UP, forward))))
        roll = math.degrees(math.atan2(dot(forward, cross(normal, thumb_up)), dot(normal, thumb_up)))
        forearm_axis = unit(sub(self.pos[hand], self.pos[forearm]))
        self.rot[forearm] = mul(axis_angle(forearm_axis, .68 * roll), self.rot[forearm])
        self.rot[hand] = mul(axis_angle(forward, roll), self.rot[hand])

    def keys(self):
        changes = {}
        for bone, parent in PARENT.items():
            basis = mul(mul(self.rot[parent], inv(self.source_rot[parent])),
                        mul(self.source_rot[bone], inv(quat(self.local[bone].rotation))))
            location = vec(self.local[bone].translation)
            if bone == "pelvis":
                location = add(location, turn(inv(basis), self.shift))
            changes[bone] = location, unit(mul(inv(basis), self.rot[bone])), self.local[bone].scale3d
        return changes


def karate_frame(frame, weight, origin, heights):
    for bone, angle in SPINE_YAW.items():
        twist = 1.7 * weight if bone.startswith("spine") else .5 * weight if bone == "pelvis" else 0.
        frame.place(bone, mul(axis_angle(UP, angle + twist), frame.source_rot[bone]))
    for side in ("l", "r"):
        front = side == "l"
        ankle = (origin[0] + (-8 if front else 9), origin[1] + (-52 if front else 57), heights[side])
        knee = add(origin, (-2, -79, 0) if front else (20, 8, 0))
        foot = f"foot_{side}"
        frame.aim_limb(f"thigh_{side}", f"calf_{side}", foot, ankle, knee)
        frame.place(foot, mul(axis_angle(UP, 7 if front else 58), frame.source_rot[foot]))
    for side in ("l", "r"):
        front = side == "l"
        clavicle, upper, elbow, hand = (f"{stem}_{side}" for stem in ("clavicle", "upperarm", "lowerarm", "hand"))
        chest = axis_angle(UP, 50)
        cap = turn(chest, sub(frame.source_pos[upper], frame.source_pos[clavicle]))
        drop = axis_angle(cross(cap, (0., 0., -1.)), 11)
        frame.place(clavicle, mul(drop, mul(chest, frame.source_rot[clavicle])))
        wrist = add(frame.pos["pelvis"], (-8, -67 - 1.8 * weight, 36 + .85 * weight)
                    if front else (23, 6 + .75 * weight, 16 + .35 * weight))
        pole = add(frame.pos["pelvis"], (-35, -34, 31) if front else (27, 30, 26))
        frame.aim_limb(upper, elbow, hand, wrist, pole)
        frame.pose_hand(side, (2., -14., 6.) if front else (3., -14., 3.))
    return frame.keys()


def partner_frame(pose):
    arms = [stem + "_" + s for s in ("l", "r") for stem in ("clavicle", "upperarm", "lowerarm", "hand")]
    neck = ("neck_01", "neck_02", "head")
    get = unreal.AnimPoseExtensions.get_bone_pose
    local = {b: get(pose, b, unreal.AnimPoseSpaces.LOCAL) for b in (*arms, *neck)}
    world = {b: get(pose, b, unreal.AnimPoseSpaces.WORLD) for b in (*local, "pelvis")}
    direction = sub(vec(world["head"].translation), vec(world["pelvis"].translation))
    forward = unit((direction[0], direction[1], 0.))
    change = {}
    for side in ("l", "r"):
        for amount in (1., .85, .7, .55, .4, .25, 0.):
            try:
                change.update(arm_pose(local, world, side, 21 * amount, 1.5 * amount, forward))
                break
            except AssertionError:
                if not amount:
                    raise
    previous = 0.
    for bone, offset in zip(neck, (3.65, 1.5, 0.)):
        rotation = quat(world[bone].rotation)
        local_rot = quat(local[bone].rotation)
        parent = mul(rotation, inv(local_rot))
        location = add(vec(local[bone].translation), turn(inv(parent), scale(forward, previous - offset)))
        if bone == "head":
            pitch = axis_angle(cross(forward, (0., 0., -1.)), 9.)
            eyes = turn(rotation, (6.562, 9.115, .018))
            location = add(location, turn(inv(parent), sub(eyes, turn(pitch, eyes))))
            local_rot = mul(inv(parent), mul(pitch, rotation))
        change[bone] = location, local_rot
        previous = offset
    return {bone: (loc, rot, local[bone].scale3d) for bone, (loc, rot) in change.items()}


def pose_karate(source, destination, actor_transform, *, role="Attacker"):
    """Return a private duplicate with the card pose and partner-directed eye curves."""
    if role not in EYES:
        raise ValueError(f"Unknown participant {role}")
    assets = unreal.EditorAssetLibrary
    if assets.does_asset_exist(destination):
        raise ValueError(f"Choose a fresh Karate output package or reuse the saved result: {destination}")
    values = tuple(map(float, re.findall(r"[XYZW]=(-?[\d.]+)", actor_transform)))
    if len(values) != 10 or tuple(values[7:]) != (1., 1., 1.):
        raise ValueError("The Karate authoring frame requires a unit-scale Unreal bodyWorldTransform")
    actor_rotation, actor_location = unit(values[:4]), values[4:7]
    options = unreal.AnimPoseEvaluationOptions()
    options.evaluation_type = unreal.AnimDataEvalType.RAW
    options.should_retarget = False
    options.extract_root_motion = False
    options.incorporate_root_motion_into_pose = True
    count = unreal.AnimationLibrary.get_num_keys(source)
    if count != 55:
        raise ValueError(f"Expected the 55-key loop source, got {count}")
    tracks = {}
    for index in range(count):
        pose = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, index, options)
        if role == "Attacker":
            phase = 2 * math.pi * index / (count - 1)
            weight = math.sin(phase)
            shift = (.4 * weight, -1.85 * weight, 2.5 - weight - .3 * (1 - math.cos(phase)))
            frame = FramePose(pose, actor_rotation, actor_location, shift)
            if index == 0:
                origin = frame.source_pos["pelvis"]
                heights = {s: frame.source_pos["foot_" + s][2] for s in ("l", "r")}
            changes = karate_frame(frame, weight, origin, heights)
        else:
            changes = partner_frame(pose)
        for bone, (loc, rot, size) in changes.items():
            locations, rotations, scales = tracks.setdefault(bone, ([], [], []))
            locations.append(unreal.Vector(*loc))
            rotations.append(unreal.Quat(*unit(rot)))
            scales.append(size)
    clip = assets.duplicate_asset(source.get_path_name(), destination)
    if not clip:
        raise RuntimeError(f"Could not duplicate Karate animation into {destination}")
    ctrl = unreal.AnimSequencerController()
    ctrl.set_model(clip.get_editor_property("data_model_interface"))
    ctrl.open_bracket("Match full-body Karate stance to fighter card", False)
    try:
        for bone, keys in tracks.items():
            if not ctrl.set_bone_track_keys(bone, *keys, False):
                raise RuntimeError(f"Could not key {bone}")
    finally:
        ctrl.close_bracket(False)
    times = [i / 30 for i in range(count)]
    for side, up, horizontal_axis, amount in EYES[role]:
        for direction, weight in (("Up", up), (horizontal_axis, amount)):
            curve = "CTRL_expressions_eyeLook" + direction + side
            unreal.AnimationLibrary.add_curve(clip, curve, unreal.RawCurveTrackTypes.RCT_FLOAT, False)
            unreal.AnimationLibrary.add_float_curve_keys(clip, curve, times, [weight] * count)
    if not assets.save_loaded_asset(clip, False):
        raise RuntimeError(f"Could not save {destination}")
    return clip

