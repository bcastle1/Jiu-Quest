"""Raise the Sambo pelvis and reposition both legs and hands in actor space."""

import re
import math
from rig_math import (
    add,
    align,
    axis_angle,
    cross,
    dot,
    inv,
    mul,
    norm,
    quat,
    scale,
    sub,
    turn,
    unit,
    vec,
)


def scene_basis(row):
    values = [float(v) for v in re.findall(r"[XYZW]=(-?[\d.]+)", row["bodyWorldTransform"])]
    basis = tuple(values[:4])
    j = row["worldJoints"]
    f = sub(j["head"], j["pelvis"])
    fd = unit((f[0], f[1], 0.0))
    return turn(inv(basis), fd), turn(inv(basis), (0, 0, 1))


def chain(pos, world, loc, bones, start, end, target_end_rotation, pole=None):
    a, b, c = bones
    p0, p1, p2 = (vec(world[n].translation) for n in bones)
    r0, r1, r2 = (quat(world[n].rotation) for n in bones)
    ray = unit(sub(end, start))
    d = norm(sub(end, start))
    la = norm(sub(p1, p0))
    lb = norm(sub(p2, p1))
    assert abs(la - lb) < d < la + lb, (bones, la, lb, d)
    pole = sub(p1, p0) if pole is None else pole
    pole = unit(sub(pole, scale(ray, dot(pole, ray))))
    contact = (la * la - lb * lb + d * d) / (2 * d)
    bend = add(add(start, scale(ray, contact)), scale(pole, math.sqrt(la * la - contact * contact)))
    g0 = mul(align(sub(p1, p0), sub(bend, start)), r0)
    g1 = mul(align(sub(p2, p1), sub(end, bend)), r1)
    parent = mul(r0, inv(quat(loc[a].rotation)))
    return {
        a: (vec(loc[a].translation), mul(inv(parent), g0)),
        b: (vec(loc[b].translation), mul(inv(g0), g1)),
        c: (vec(loc[c].translation), mul(inv(g1), target_end_rotation)),
    }


def lower_body(loc, w, forward, up, phase=0.0):
    hip = "pelvis"
    parent = mul(quat(w[hip].rotation), inv(quat(loc[hip].rotation)))
    rise = add(
        scale(up, 16.5 + 0.95 * math.sin(phase)),
        scale(forward, 1.0 + 1.25 * math.sin(phase)),
    )
    out = {hip: (add(vec(loc[hip].translation), turn(inv(parent), rise)), quat(loc[hip].rotation))}
    for side in ("l", "r"):
        trail = side == "l"
        thigh, shin, foot, ball = [b + "_" + side for b in ("thigh", "calf", "foot", "ball")]
        f = vec(w[foot].translation)
        toe = vec(w[ball].translation)
        r = quat(w[foot].rotation)
        if trail:
            # Plant the toes and pivot the foot until the trailing heel hovers
            # just above the mat. The photographed rear foot has a little heel lift.
            offset = sub(toe, f)
            hz = sub(offset, scale(up, dot(offset, up)))
            hz = unit(add(hz, scale(forward, 2.0)))
            dz = -10.5
            target = add(scale(hz, math.sqrt(norm(offset) ** 2 - dz**2)), scale(up, dz))
            targettoe = add(toe, scale(forward, -19.0))
            ankle = sub(targettoe, target)
            frot = mul(align(offset, target), r)
        else:
            ankle = add(f, scale(forward, 9.0))
            frot = r
        # Keep each knee in the natural outward/forward plane of that leg.
        out.update(
            chain(
                None, w, loc, (thigh, shin, foot), add(vec(w[thigh].translation), rise), ankle, frot
            )
        )
        if trail:
            out[ball] = (vec(loc[ball].translation), mul(inv(frot), quat(w[ball].rotation)))
    return out, rise


def arms(loc, w, side, fd, up, rise, donor_hand, kind, phase=0.0, target=None):
    # Solve from relaxed shoulders to the separated hand targets. The lead
    # hand travels farther forward and upward than the hand nearer the chest.
    clav, upper, lower, hand = [
        n + "_" + side for n in ("clavicle", "upperarm", "lowerarm", "hand")
    ]
    cp, sp, ep, wp = [vec(w[n].translation) for n in (clav, upper, lower, hand)]
    cr = quat(w[clav].rotation)
    oldparent = mul(cr, inv(quat(loc[clav].rotation)))
    drag = add(scale(up, -1.25), scale(fd, 0.2))
    rot = axis_angle(cross(sub(sp, cp), scale(up, -1)), 17.0)
    gcl = mul(rot, cr)
    shoulder = add(add(add(cp, rise), drag), turn(rot, sub(sp, cp)))
    lead = side == "r"
    if kind == "sambo":
        shift = add(scale(up, 18.0 if lead else 12.0), scale(fd, -7.0 if lead else -19.0))
    else:
        shift = add(scale(fd, -9.0), scale(up, -3.0))
    # Two out-of-phase hand pulses share exactly the same loop endpoints.
    pulse = math.sin(phase) if lead else -0.65 * math.sin(phase) + 0.35 * math.sin(2 * phase)
    shift = add(shift, add(scale(fd, 1.6 * pulse), scale(up, 0.9 * pulse)))
    wrist = target if target is not None else add(add(wp, rise), shift)
    out = {
        clav: (
            add(vec(loc[clav].translation), turn(inv(oldparent), drag)),
            mul(inv(oldparent), gcl),
        )
    }
    rest = chain(None, w, loc, (upper, lower, hand), shoulder, wrist, donor_hand)
    old_parent = mul(quat(w[upper].rotation), inv(quat(loc[upper].rotation)))
    p, q = rest[upper]
    rest[upper] = (p, mul(inv(gcl), mul(old_parent, q)))
    out.update(rest)
    return out
