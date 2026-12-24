"""Restore the foot plants and kneeling support after the final grip and hook fits."""

import numpy as np
import technique_contacts as tc
from fish_hook_support import follow_left_heel, stabilize_fish
from guard_contacts import _ankles, _clear
from kneeling_support import ground_support
from mount_support import (
    fit_mount_cross,
    fit_mount_heels,
    fit_mount_knees,
    settle_mount_heel,
)
from scipy.spatial.transform import Rotation
from technique_contacts import mesh
from technique_holds import fit_legs


def fit_support(paired, src, slug, wardrobe, ref):
    if slug in {"double-leg-takedown", "hook-sweep"}:
        return support_steps(src, slug)
    if slug == "straight-armlock-mount":
        src = fit_mount_knees(paired, src, ref)
        src = fit_mount_heels(paired, src, ref, wardrobe)
    t = np.arange(len(src))
    d = np.zeros((len(src), 2, tc.N, 3))

    def offset(actor, j, x, y, z, a, b, fade=5):
        w = tc.ease(t, a - fade, a) * tc.ease(t, b + fade, b)
        d[:, actor, j] += w[:, None] * [x, y, z]

    if slug == "straight-armlock-mount":
        offset(1, 10, 0, 0, -0.6, 0, 2, 6)
        offset(0, 11, 0, 0, -2.0, 132, 134, 3)
        out = settle_mount_heel(tc.deform(src, d), wardrobe)
        out = _ankles(round_mounted_calves(out, wardrobe), slug, wardrobe)
        return fit_mount_cross(paired, out, ref, wardrobe)
    if slug == "standing-headlock-defense":
        offset(0, 9, 0, 0, -0.35, 87, 88, 3)
        offset(1, 9, 0, 0, -0.45, 108, 108, 3)
        offset(1, 12, 0, 0, -1.8, 60, 60, 2)
        return tc.deform(src, d)
    if slug == "rear-takedown":
        offset(0, 9, 0, 0, -3, 74, 76)
        offset(1, 9, 0, 0, -2.2, 79, 104, 8)
        offset(0, 12, 0, 0, -1.45, 99, 104, 5)
        return tc.deform(src, d)
    if slug == "kimura-guard":
        offset(0, 10, -2.0, -4.0, 0, 10, 11, 3)
        offset(0, 10, 6.0, -1.0, 0, 150, 164, 9)
        offset(0, 9, 2.0, -1.0, 0, 150, 164, 9)
        offset(0, 10, 0, 0, -5.8, 10, 11, 2.3)
        offset(1, 10, 0, 0, -4.4, 16, 17, 4)
        d[:, 0, 10, 2] -= np.interp(t, [142, 150, 154, 161, 164, 171], [0, 5.8, 5, 3.1, 4.6, 0])
        offset(1, 9, 0, 0, -0.45, 152, 156)
        offset(1, 11, 0, 0, -0.9, 175, 177)
        offset(0, 12, 0, 0, -1.45, 13, 13, 2)
        out = tc.deform(src, d)
        for a, b, who in [(7, 23, [0, 1, 2, 3]), (141, 181, [0, 2, 3])]:
            m = out[a : b + 1]
            out[a : b + 1] = _clear(paired, m, [(s, 0, len(m) - 1) for s in who], full=True, lateral=True)
        for actor in range(2):
            out = _ankles(out, slug, wardrobe, actor)
        # Follow the two heels as they separate at the end of the opening hook.
        d.fill(0)
        d[9, 0, 10] = [1.55, 0, 0]
        d[10, 0, 12] = [-5, -6, 0]
        d[:, 0, 10, 2] = -0.1 * tc.ease(t, 10, 12) * tc.ease(t, 14, 12)
        out = _ankles(tc.deform(out, d), slug, wardrobe)
        d.fill(0)
        d[:, 0, 12] = (tc.ease(t, 5, 7) * tc.ease(t, 10, 9))[:, None] * [0, -3.35, -1.5]
        return _ankles(tc.deform(out, d), slug, wardrobe)
    if slug == "americana-armlock":
        offset(0, 9, 0, 0, -5.95, 0, 119)
        offset(0, 9, 0, 0, -4.5, 0, 4, 6)
        offset(0, 9, 0, 0, -1.5, 28, 32)
        offset(0, 11, 0, 0, -11.6, 0, 119)
        offset(0, 11, 0, 0, 0.08, 75, 75, 3)
        offset(0, 11, -9, 3, 0, 0, 119)
        offset(0, 11, -2, 2, 0, 80, 119, 10)
        offset(0, 9, 4, -2, 0, 0, 119)
        offset(0, 11, 0, 1, 0, 10, 13, 4)
        return _ankles(tc.deform(src, d), slug, wardrobe)
    if slug == "purple-omoplata":
        d[:, 0, 10, 2] = -np.interp(t, [158, 159, 160, 163, 167, 168], [0, 1, 3, 6.5, 10, 9])
        offset(0, 12, 0, 0, -0.25, 114, 116, 4)
        d[159:, 0, 10, :2] = [
            [0, 0],
            [0, 0],
            [0, 1],
            [0, 1],
            [1, 2],
            [3, 2],
            [2, 3],
            [4, 3],
            [4, 3],
            [2, 2],
        ]
        d[159:, 0, 12, :2] = [
            [0, 0],
            [0, 4],
            [-1, 6.5],
            [5, 10],
            [6, 12],
            [10, 14],
            [9, 16],
            [14, 19],
            [13, 19],
            [14, 19],
        ]
        offset(0, 12, 0, 0, 0.4, 160, 168, 2)
        offset(0, 11, 7, 2, 0, 168, 168, 8)
        return _ankles(tc.deform(src, d), slug, wardrobe)
    if slug == "elbow-escape-fish-hook":
        out = finish_heel(paired, finish_fish(paired, src, slug), slug, wardrobe)
        out = round_fish_calf(out, wardrobe)
        out = stabilize_fish(paired, out, ref, wardrobe)
        # The partner yields at the knee during the transfer, then adjusts
        # the right foot slightly to maintain the hook against the trouser leg.
        d[:, 1, 11, 2] = -1.9 * tc.ease(t, 106, 110) * tc.ease(t, 114, 110)
        d[:, 1, 12, :2] = (tc.ease(t, 133, 136) * tc.ease(t, 140, 137))[:, None] * [0.26, -0.36]
        out = round_fish_calf(tc.deform(out, d), wardrobe)
        return follow_left_heel(out, ref, wardrobe)
    return finish_ground(paired, src, slug, wardrobe)


def support_steps(src, slug):
    t = np.arange(len(src))
    d = np.zeros((len(src), 2, tc.N, 3))

    def w(start, end, fade=2):
        return tc.ease(t, start - fade, start) * tc.ease(t, end + fade, end)

    if slug == "double-leg-takedown":
        land = w(82, 83, 3)
        settle = tc.ease(t, 128, 130) * tc.ease(t, 131, 130)
        d[:, 0, 9, 2] = -1.35 * land - settle
        d[:, 0, 10, 2] = -1.25 * settle
        d[:, 0, [9, 10], 0] = (0.34 * land - 0.23 * settle)[:, None]
        d[:, 0, [9, 10], 1] = (-0.22 * land + 0.2 * settle)[:, None]
    if slug == "hook-sweep":
        d[:, 0, 12, 2] = -1.5 * w(88, 88)
        d[:, 0, [11, 12], 0] = -0.27 * w(87, 88)[:, None]
    return tc.deform(src, d)


def finish_ground(paired, src, slug, wardrobe):
    if slug == "elevator-sweep":
        for windows, start, end in [
            ([("BRknee", "mat", 67, 89), ("ALfoot", "BRshin", 87, 93)], 67, 93),
            ([("ALknee", "mat", 105, 160)], 105, 160),
        ]:
            src = fit_legs(
                paired,
                src,
                slug,
                windows,
                mobile=[(part, start, end) for part in ("AL", "AR", "BL", "BR")],
                support=0.11,
                reach=26,
                fade=6,
                pull=24,
                guard_fit=True,
            )
    if slug == "double-ankle-sweep":
        return fit_double_ankle(paired, src, slug)
    if slug == "trap-roll-punch-block":
        return round_roll_calves(finish_punch(paired, src, slug), wardrobe)
    if slug == "trap-roll-escape":
        return round_roll_calves(finish_escape(paired, src, slug, wardrobe), wardrobe)
    return src


def fit_double_ankle(paired, src, slug):
    src = fit_legs(
        paired,
        src,
        slug,
        [("ALfoot", "mat", 81, 90), ("ARfoot", "mat", 75, 94)],
        mobile=[("AL", 75, 94), ("AR", 75, 94)],
        support=0.11,
        reach=26,
        fade=6,
        pull=24,
        guard_fit=True,
    )
    d = np.zeros((len(src), 2, tc.N, 3))
    t = np.arange(len(src))
    d[:, 0, 10, 2] = -0.36 * tc.ease(t, 69, 72) * tc.ease(t, 75, 72) - 2.25 * tc.ease(
        t, 145, 153
    ) * tc.ease(t, 165, 156)
    # Keep the rear knee outside the belt and bring the lead knee back
    # towards its hip as the weight settles after the sweep.
    for side, (a, shift, spread, push) in enumerate([(166, 10.7, -0.95, 4.0), (158, 10.8, 0.75, 1.0)]):
        sign = 1 - 2 * side
        leg = 55 + 5 * side
        top = src[:, leg] @ [sign * 11.43, -36.3, 94.12, 1]
        knee = src[:, leg + 1] @ [sign * 11.43, -36.31, 51.2368, 1]
        w = tc.ease(t, a - 7, a)
        down = w * np.clip(knee[:, 2] - shift, 0, 16)
        axis = knee[:, :2] - top[:, :2]
        u = axis / np.maximum(0.01, np.linalg.norm(axis, axis=1, keepdims=True))
        moved = d[:, 0, 9 + 2 * side]
        moved[:, 2] = -down
        moved[:, :2] = spread * down[:, None] * u
        moved[:, 1] += push * w
    return tc.deform(src, d)


def finish_punch(paired, src, slug):
    posts = [
        ("BLknee", "mat", 102, 134),
        ("BRknee", "mat", 102, 153),
        ("ALfoot", "BRfoot", 110, 129),
        ("ARfoot", "BLfoot", 110, 138),
        ("ALfoot", "mat", 114, 153),
        ("ARfoot", "mat", 117, 144),
        ("ALknee", "mat", 158, 167),
        ("ARknee", "mat", 162, 167),
        ("ALfoot", "ARfoot", 164, 167),
    ]
    src = fit_legs(
        paired,
        src,
        slug,
        posts,
        support=1.1,
        release_support=True,
        reach=28,
        fade=6,
        pull=29,
        contact_limit=0.82,
        guard_fit=True,
    )
    out = ground_support(
        paired,
        src,
        slug,
        1,
        [(0, 0, 134), (1, 0, 153)],
        posts[2:4],
        height=0.2,
        shape=1.9,
        pressure=0.07,
        gain=24.0,
    )
    # Keep the hem on its existing path through the double foot trap.
    t = np.arange(len(src))
    w = tc.ease(t, 102, 110) * tc.ease(t, 131, 125)
    out[:, 120] += (src[:, 120] - out[:, 120]) * w[:, None, None]
    return out


def finish_escape(paired, src, slug, wardrobe):
    hook = [("ALshin", "BRfoot", 73, 79)]
    src = ground_support(
        paired, src, slug, 1, [(0, 0, 66), (1, 0, 79)], hook, height=1.0, pressure=0.10, shape=1.65
    )
    out = ground_support(
        paired, src, slug, 1, [(0, 67, 75)], hook, height=0.2, pressure=0.1, shape=1.5, foot=0
    )
    # Follow the leg at the top of the ankle during the roll to preserve
    # the join between the trouser opening and foot.
    delta = (out[:, 121] - src[:, 121]) @ [11.43051, -41.45, 9.65, 1]
    t = np.arange(len(src))
    w = tc.ease(t, 71, 75) * tc.ease(t, 81, 77)
    out[:, 122:124, :, 3] += w[:, None, None] * (
        delta[:, None] - (out[:, 122:124, :, 3] - src[:, 122:124, :, 3])
    )
    # The lead lands on the left knee immediately after freeing the foot.
    # Let the partner shift sideways as the shin passes the cuff.
    d = np.zeros((len(src), 2, tc.N, 3))
    d[:, 0, 9, 2] = -6.4 * tc.ease(t, 83, 87) * tc.ease(t, 89, 87)
    out = tc.deform(out, d)
    out[82:93] = _clear(paired, out[82:93], [(leg, 2, 7) for leg in (0, 2, 3)], full=True, lateral=True)
    out = _ankles(_ankles(out, slug, wardrobe), slug, wardrobe, actor=1)
    # Anchor the shin at the knee and follow the rolling ankle at the cuff.
    # Only the partner's left foot rolls across the top of the opening.
    joint = [11.43051, -41.45003, 5.64683, 1.0]
    shift = (out[:, 122].astype(float) - out[:, 121].astype(float)) @ joint
    shift[np.linalg.norm(shift, axis=1) < 0.001] = 0
    out[:, 121, :, 2] -= shift / (51.23683 - 5.64683)
    out[:, 121, :, 3] += shift * (51.23683 / (51.23683 - 5.64683))
    return _ankles(out, slug, wardrobe, actor=1)


def finish_fish_points(src):
    t = np.arange(len(src))
    d = np.zeros((len(src), 2, tc.N, 3))
    d[:, 0, 9, 2] = -0.34 * tc.ease(t, 46, 49) * tc.ease(t, 53, 50)
    d[:, 1, 9, 2] = -0.68 * tc.ease(t, 179, 183) * tc.ease(t, 187, 183)
    d[:, 1, 12, 2] = -1.12 * tc.ease(t, 69, 72) * tc.ease(t, 76, 73)
    out = tc.deform(src, d)
    w = 0.021 * tc.ease(t, 72, 75) * tc.ease(t, 79, 76)
    first = out[:, 117] @ [-11.4305, -36.31, 51.2368, 1.0]
    joints = [113, 117, 129]
    local = out[:, joints].astype(float)
    local[:, :, :, 3] -= first[:, None, :]
    out[:, joints] -= w[:, None, None, None] * local
    return out


def support_fish(paired, src, slug):
    knees = [(0, 0, 121), (1, 0, 76), (1, 108, 111), (0, 161, 173)]
    hooks = [("ARfoot", "BRshin", 58, 75), ("ALfoot", "BRshin", 106, 185)]
    src = ground_support(paired, src, slug, 1, knees, hooks)
    src = ground_support(paired, src, slug, 1, [(1, 219, 249)])
    src = ground_support(paired, src, slug, 1, [(1, 309, 323)])
    return src


def flex_toes(src, w):
    axis = -np.column_stack([src[:, 57, 1, 1], -src[:, 57, 0, 1], np.zeros(len(src))])
    axis = axis / np.maximum(0.1, np.linalg.norm(axis, axis=1, keepdims=True))
    loc = src[:, 57] @ [11.43, -41.45, 9.047, 1]
    rot = Rotation.from_rotvec(axis * w[:, None]).as_matrix()
    old = src[:, 57:59].astype(float)
    old[:, :, :, 3] -= loc[:, None]
    change = rot[:, None] @ old
    change[:, :, :, 3] += loc[:, None]
    out = src.copy()
    out[:, 57:59] = change
    return out


def trim_fish(src, k, a):
    t = np.arange(len(src))
    d = np.zeros((len(src), 2, tc.N, 3))
    d[:, 0, 9, 2] = -k * tc.ease(t, 103, 106) * tc.ease(t, 110, 107)
    return flex_toes(tc.deform(src, d), a * tc.ease(t, 108, 110) * tc.ease(t, 113, 111))


def finish_fish(paired, src, slug):
    src = finish_fish_points(support_fish(paired, src, slug))
    t = np.arange(len(src))
    d = np.zeros((len(src), 2, tc.N, 3))
    d[:, 0, 9, 2] = -0.95 * tc.ease(t, 53, 56) * tc.ease(t, 66, 63)
    src = tc.deform(src, d)
    # Keep the hook as the toes turn down. Dropping the whole ankle
    # here pushes the trapped shin through the partner's trousers.
    w = tc.ease(t, 102, 115) * tc.ease(t, 213, 203)
    src = flex_toes(src, 0.52 * w)
    src = fit_legs(
        paired,
        src,
        slug,
        [("ALfoot", "mat", 110, 203), ("ALfoot", "BRshin", 106, 185)],
        support=0.07,
        reach=26,
        fade=5,
        pull=21,
        contact_limit=0.5,
        guard_fit=True,
        preserve="draped",
        mobile=[("AL", 101, 213), ("BR", 106, 185)],
    )
    return trim_fish(src, 1.2, 0.04)


def finish_heel(paired, src, slug, wardrobe):
    t = np.arange(len(src))
    w = tc.ease(t, 105, 112) * tc.ease(t, 209, 203)
    posed = flex_toes(src, -0.23 * w)
    out = ground_support(
        paired,
        posed,
        slug,
        0,
        [(0, 111, 203)],
        [("ALfoot", "BRshin", 106, 185)],
        height=1.25,
        foot=0,
        pressure=0.13,
        shape=1.1,
        paired_heel=True,
    )
    out = _ankles(out, slug, wardrobe)
    # Release pressure in the transfer and where the heel rolls beside
    # the other ankle. Keep the shin hook throughout.
    w = np.zeros(len(src))
    for a, b, fade, weight in [
        (103, 113, 4, 1.0),
        (124, 130, 3, 1.0),
        (134, 137, 4, 0.26),
        (152, 154, 4, 0.26),
    ]:
        w = np.maximum(w, weight * tc.ease(t, a - fade, a) * tc.ease(t, b + fade, b))
    return (out + w[:, None, None, None] * (src - out)).astype("f")


def round_mounted_calves(src, wardrobe):
    # Expand away from the jacket and belt. Measure the response of the
    # skinned trouser band before expanding to keep the contact side fixed.
    origin = -50.0
    v, _ = mesh(wardrobe, "pants")
    out = src.copy()
    for j, side in [(56, 1), (61, -1)]:
        x, y, z = v["position"].T
        band = v[(x * side > 0) & (z >= 32) & (z < 36)]
        sel = tc.skin(band)
        axis = tc.unit(src[:, j, :, 1].astype(float))

        def depth():
            h = tc.posed(sel, out[:, :65])
            return np.ptp(np.einsum("pfi,fi->pf", h, axis), axis=0)

        d = depth()
        h = out[:, j]
        old = h.copy()
        h[:, :, 1] += axis * 0.1
        h[:, :, 3] -= axis * (0.1 * origin)
        scale = (depth() - d) / 0.1
        delta = (np.maximum(0.0, 14.018 - d) / np.maximum(scale, 5.0))[:, None] * axis
        h[:, :, 1] = old[:, :, 1] + delta
        h[:, :, 3] = old[:, :, 3] - delta * origin
    return out


def round_roll_calves(src, wardrobe):
    # Restore the clothed depth along the shin's local y direction.
    out = src.copy()
    pants, _ = mesh(wardrobe, "pants")
    x, _, z = pants["position"].T
    for side, j in [(1, 56), (-1, 61)]:
        v = pants[(side * x > 0) & (z >= 32) & (z < 36)]
        c = np.c_[v["position"], np.ones(len(v))]
        u = (v["weights"] * (v["joints"] == j)).sum(1)
        m = out[:, 65:]
        axis = m[:, j, :, 1].astype(float)
        axis /= np.linalg.norm(axis, axis=1)[:, None]
        pos = np.einsum("fpkij,pj,pk,fi->fp", m[:, v["joints"]], c, v["weights"], axis)
        i = np.arange(len(m))
        hi, lo = pos.argmax(1), pos.argmin(1)
        deficit = np.maximum(0.0, 14.015 - (pos[i, hi] - pos[i, lo]))
        profile = u * (c[:, 1] + 41.45003)
        delta = axis * (deficit / (profile[hi] - profile[lo]))[:, None]
        m[:, j, :, 1] += delta
        m[:, j, :, 3] += delta * 41.45003
    return out


def round_fish_calf(src, wardrobe):
    # The shin hook compresses the partner's right trouser leg. Restore its
    # thickness away from the trapped edge, leaving the foot and knee fixed.
    v, _ = mesh(wardrobe, "pants")
    pos = v["position"]
    band = pos[(pos[:, 0] < 0) & (pos[:, 2] >= 32) & (pos[:, 2] < 36)]
    p = np.column_stack([band, np.ones(len(band))])
    out = src.copy()
    shin = out[:, 126]
    axis = shin[:, :, 1].astype(float)
    axis /= np.linalg.norm(axis, axis=1, keepdims=True)
    scale = np.zeros(len(src))
    for _ in range(5):
        points = np.einsum("fjd,rd->frj", shin, p)
        width = np.ptp(np.einsum("frj,fj->fr", points, axis), axis=1)
        scale += np.maximum(0, 14.015 - width) / 14.0
        change = axis * scale[:, None]
        shin[:, :, 1] = src[:, 126, :, 1] + change
        shin[:, :, 3] = src[:, 126, :, 3] + 47.5 * change
    return out
