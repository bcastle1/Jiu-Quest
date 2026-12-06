"""One periodic noncontact dance phrase, with one planted foot supporting each step."""

import math
import unreal
from rig_math import add, align, axis_angle, cross, dot, inv, mul, norm, quat, scale, sub, turn, unit, vec
from sambo_rig import chain


def profile(t):
    side = int(t * 4) % 4
    u = t * 4 - math.floor(t * 4)
    ease = u * u * (3 - 2 * u)
    lift = 5.8 * math.sin(math.pi * u) ** 2
    # Return the left foot, step the right foot back, return it, step the left back.
    return [
        (1 - ease, lift) if side == 0 else (ease, lift) if side == 3 else (0.0, 0.0),
        (ease, lift) if side == 1 else (1 - ease, lift) if side == 2 else (0.0, 0.0),
    ]


def vector_transform(world, axis, rotation, shift, bone):
    p = add(add(axis, shift), turn(rotation, sub(vec(world[bone].translation), axis)))
    r = mul(rotation, quat(world[bone].rotation))
    tr = unreal.Transform()
    tr.translation = unreal.Vector(*p)
    tr.rotation = unreal.Quat(*r)
    return tr


def full_pose(loc, w, base, fd, up, donor, t):
    from sambo_rig import arms

    ph = 2 * math.pi * t
    back = math.cos(ph)
    step = profile(t)
    hip = vec(w["pelvis"].translation)
    h0 = vec(base["pelvis"].translation)
    lateral = unit(sub(vec(base["thigh_r"].translation), vec(base["thigh_l"].translation)))
    lat = unit(sub(sub(lateral, scale(up, dot(lateral, up))), scale(fd, dot(lateral, fd))))
    # Highest when the feet meet the base. Shift toward the grounded side before each step.
    rise = add(
        add(
            scale(up, 13.8 + 3.0 * math.sin(ph) ** 2 + 0.5 * math.sin(2 * ph)),
            scale(fd, -1.6 + 5.5 * math.sin(ph) ** 2),
        ),
        scale(lat, 6.3 * back + 1.3 * math.sin(ph)),
    )
    parent = mul(quat(w["pelvis"].rotation), inv(quat(loc["pelvis"].rotation)))
    changed = {
        "pelvis": (
            add(vec(loc["pelvis"].translation), turn(inv(parent), rise)),
            quat(loc["pelvis"].rotation),
        )
    }
    for side, (amount, height) in zip(("l", "r"), step):
        sign = -1 if side == "l" else 1
        thigh, calf, foot, ball = [b + "_" + side for b in ("thigh", "calf", "foot", "ball")]
        flat = dot(sub(vec(base[ball].translation), h0), up)
        toe = add(
            add(add(h0, scale(fd, 35.0 - 63.0 * amount)), scale(lat, sign * (24.0 - 8.0 * amount))),
            scale(up, flat + height),
        )
        offset = sub(vec(w[ball].translation), vec(w[foot].translation))
        dz = -(8.2 + 2.6 * amount + 0.28 * height)
        heading = unit(add(fd, scale(lat, sign * 0.28)))
        target = add(scale(heading, math.sqrt(norm(offset) ** 2 - dz * dz)), scale(up, dz))
        ankle = sub(toe, target)
        frot = mul(align(offset, target), quat(w[foot].rotation))
        # Track both knees toward the current foot heading as the planted leg changes.
        changed.update(
            chain(
                None,
                w,
                loc,
                (thigh, calf, foot),
                add(vec(w[thigh].translation), rise),
                ankle,
                frot,
                pole=add(fd, scale(lat, 0.35 * sign)),
            )
        )
        changed[ball] = (vec(loc[ball].translation), mul(inv(frot), quat(w[ball].rotation)))
    spine = "spine_03"
    origin = vec(w[spine].translation)
    twist = mul(axis_angle(up, -7.5 * back), axis_angle(fd, -4.0 * back))
    sparent = mul(quat(w[spine].rotation), inv(quat(loc[spine].rotation)))
    changed[spine] = (
        vec(loc[spine].translation),
        mul(inv(sparent), mul(twist, quat(w[spine].rotation))),
    )
    arm_names = [
        b + "_" + side for side in ("l", "r") for b in ("clavicle", "upperarm", "lowerarm", "hand")
    ]
    moved = {b: vector_transform(w, origin, twist, rise, b) for b in arm_names}
    for side in ("l", "r"):
        sign = -1 if side == "l" else 1
        lead = 0.5 + 0.5 * sign * back
        h = "hand_" + side
        pos = add(
            add(
                add(add(hip, rise), scale(fd, 4.0 + 56.0 * lead)),
                scale(lat, sign * (23.0 + 3 * lead)),
            ),
            scale(up, 8.0 + 34.0 * lead + 4.0 * math.sin(ph) * sign),
        )
        # Roll the wrists with each counter-swing while retaining the natural finger curl.
        rot = mul(
            axis_angle(fd, sign * (8.0 + 9.0 * lead)),
            quat(DB.get_bone_pose(donor, h, SPACE.WORLD).rotation),
        )
        rot = mul(axis_angle(cross(fd, up), -32.0 * (1.0 - lead)), rot)
        arm = arms(loc, moved, side, fd, up, (0, 0, 0), rot, "neutral", ph, target=pos)
        clav, upper, lower = ("clavicle_" + side, "upperarm_" + side, "lowerarm_" + side)
        parent = mul(quat(moved[clav].rotation), inv(quat(loc[clav].rotation)))
        forearm_rotation = mul(mul(mul(parent, arm[clav][1]), arm[upper][1]), arm[lower][1])
        forearm = unit(turn(forearm_rotation, vec(loc[h].translation)))
        donor_hand = DB.get_bone_pose(donor, h, SPACE.WORLD)
        knuckle = DB.get_bone_pose(donor, "middle_01_" + side, SPACE.WORLD)
        palm_local = turn(
            inv(quat(donor_hand.rotation)), sub(vec(knuckle.translation), vec(donor_hand.translation))
        )
        palm = unit(turn(rot, palm_local))
        bend = math.degrees(math.acos(max(-1.0, min(1.0, dot(palm, forearm)))))
        # Follow the rotating forearm while retaining the original open-palm roll.
        if bend > 40.0:
            rot = mul(axis_angle(cross(palm, forearm), bend - 40.0), rot)
        arm[h] = (arm[h][0], mul(inv(forearm_rotation), rot))
        changed.update(arm)
    neck = "neck_01"
    parent = mul(quat(w[neck].rotation), inv(quat(loc[neck].rotation)))
    counter = mul(inv(mul(twist, parent)), quat(w[neck].rotation))
    return changed, rise, counter


DB = unreal.AnimPoseExtensions
SPACE = unreal.AnimPoseSpaces
