"""Relax both shoulder caps with two-link IK that preserves hand pose."""

import math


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
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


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
    clav, upper, lower_arm, hand = names = [
        "clavicle_" + side,
        "upperarm_" + side,
        "lowerarm_" + side,
        "hand_" + side,
    ]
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
        add(shoulder, scale(ray, axial)), scale(pole, math.sqrt(max(0.0, a * a - axial * axial)))
    )
    upper_global = mul(align(sub(ep, sp), sub(elbow, shoulder)), sr)
    lower_global = mul(align(sub(wp, ep), sub(wp, elbow)), er)
    return {
        clav: (
            add(vec(local[clav].translation), turn(inv(parent), drag)),
            mul(inv(parent), revised_clav),
        ),
        upper: (vec(local[upper].translation), mul(inv(revised_clav), upper_global)),
        lower_arm: (vec(local[lower_arm].translation), mul(inv(upper_global), lower_global)),
        hand: (vec(local[hand].translation), mul(inv(lower_global), wr)),
    }
