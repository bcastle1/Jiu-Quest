"""Preserve RotoEdge guard closures, ground support and timed releases."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_hair import mesh
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation
from technique_holds import fit_legs


def _follow_ankles(src, motion, w, amount, height=0, bias=0.5):
    # Use the source ankle vector to recover which foot crosses on top.
    def span(m):
        return m[:, 57] @ [11.43051, -41.45, 5.64683, 1] - m[:, 62] @ [-11.43051, -41.45, 5.64683, 1]

    diff = gaussian_filter1d(span(motion) - span(src), 1.3, axis=0) * w[:, None] * amount
    move = np.zeros((len(src), 2, tc.N, 3))
    move[:, 0, 10] = diff * bias
    move[:, 0, 12] = diff * (bias - 1)
    move[:, 0, [10, 12], 2] += height * w[:, None]
    move[:, 0, [9, 11]] = move[:, 0, [10, 12]] * 0.2
    return tc.deform(src, move)


def _lock(paired, src, slug, motion):
    t = np.arange(len(src))

    def fit(m, *windows, **opts):
        return fit_legs(
            paired,
            m,
            slug,
            list(windows),
            **dict(
                {
                    "guard_fit": True,
                    "reach": 48,
                    "pull": 35,
                    "fade": 7,
                    "contact_limit": 0.55,
                    "preserve": "all" if slug == "triangle-choke" else "draped",
                },
                **opts,
            ),
        )

    if slug == "rear-naked-choke":
        src = _follow_ankles(src, motion, t * 0 + 1, 0.72, 4)
        return fit(
            src, ("ALfoot", "ARfoot", 0, 119), ("ARshin", "BRthigh", 0, 119), ("ALshin", "BLthigh", 0, 119)
        )
    if slug == "guillotine-choke":
        src = _follow_ankles(src, motion, tc.ease(t, 60, 68), 0.88, 7)
        return fit(
            src,
            ("ALfoot", "ARfoot", 68, 96),
            ("ARshin", "Bwaist", 66, 96),
            ("ALshin", "Bwaist", 66, 96),
            ("BLknee", "mat", 70, 96),
            contact_limit=0.15,
            fade=5,
        )
    if slug == "kimura-guard":
        src = _follow_ankles(src, motion, tc.ease(t, 18, 9), 0.88, 7)
        src = fit(
            src, ("ALfoot", "ARfoot", 0, 10), ("ALshin", "Bwaist", 0, 10), ("ARshin", "Bwaist", 0, 10)
        )
        src = _follow_ankles(src, motion, tc.ease(t, 176, 184), 0.63, 5)
        return fit(
            src,
            ("ALfoot", "ARfoot", 184, 224),
            ("ARshin", "BLthigh", 182, 224),
            ("BRknee", "mat", 184, 224),
            ("BLknee", "mat", 184, 224),
        )
    if slug == "straight-armlock-guard":
        src = _follow_ankles(src, motion, tc.ease(t, 25, 16), 0.72, 7)
        src = fit(
            src, ("ALfoot", "ARfoot", 0, 18), ("ALshin", "Bwaist", 0, 18), ("ARshin", "Bwaist", 0, 18)
        )
        src = _follow_ankles(src, motion, tc.ease(t, 91, 103), 0.85, 5)
        return fit(
            src, ("ALshin", "ARshin", 121, 127), ("ALshin", "Bhead", 95, 127), ("ARshin", "Bchest", 95, 127)
        )
    if slug == "triangle-choke":
        src = fit(src, ("ALfoot", "ARfoot", 0, 80), mobile=[("AR", 0, 87)], fade=8)
        src = _follow_ankles(src, motion, tc.ease(t, 174, 190), 0.54, 2, 0.75)
        return fit(src, ("ALshin", "ARfoot", 189, 256), ("ARshin", "Bchest", 182, 256))
    if slug == "purple-omoplata":
        src = _follow_ankles(src, motion, tc.ease(t, 40, 47), 0.56, 1)
        return fit(src, ("ALfoot", "ARshin", 49, 168), mobile=[("AR", 45, 168)])
    return src


def _clear(paired, m, windows, full=False, shin=False, sole=False, lateral=False):
    # Remove small residual clothing intersections without moving the torso or hands.
    buffer = 0.12 if (full and not sole) or shin else 0.1
    b = sc._sections(paired.b, slug="", legs=True)
    active = np.zeros((len(m), 4))
    for who, first, last in windows:
        t = np.arange(len(m))
        active[:, who] = np.maximum(
            active[:, who], tc.ease(t, first - 4, first) * tc.ease(t, last + 4, last)
        )
    legs = b.idx["leg"].reshape(2, 13)
    feet = b.idx["body"][:12].reshape(2, 6)
    chosen = np.concatenate(
        [np.r_[legs[k % 2], feet[k % 2]] + (k // 2) * b.count for k in np.flatnonzero(active.any(0))]
    )
    if full:
        moving = np.unique(
            [
                i
                for i in range(b.count)
                if np.max(np.abs(b.weight[b.offsets[i] : b.offsets[i + 1], 9:])) > 0.001
            ]
        )
        chosen = np.concatenate([moving + v * b.count for v in set(np.flatnonzero(active.any(0)) // 2)])
    mask = np.isin(b.pairs, chosen).any(1)
    b.actions = [b.actions[id] for id in np.flatnonzero(mask)]
    for k in ["pairs", "margins", "kinds", "panel", "hand"]:
        setattr(b, k, getattr(b, k)[mask])
    b.margins[:] = 1.0
    sel = np.r_[9:13, tc.N + 9 : tc.N + 13]
    adj = np.zeros((len(m), 2, tc.N, 3))
    enabled = np.repeat(active, 2, axis=1)
    out = m
    for step in range(8 if shin else 14 if sole else 12):
        h = b.detect(out, refine=5)
        jac = b.jac(h).reshape(len(h), -1)[:, sel] * enabled[h["f"]]
        gap = h["gap"]
        mag = (jac * jac).sum(1)
        need = (
            np.where(
                b.kinds[h["pair"]] == "mat",
                -2.48,
                np.where(b.hand[h["pair"]], 0.47, buffer) if full else buffer,
            )
            - gap
        )
        live = (mag > (0.005 if full else 0.001)) & (need > 0)
        if not np.any(live):
            break
        idx = np.flatnonzero(live)
        if np.max(need[idx]) < 0.025:
            break
        n = h["n"][idx]
        vec = (jac[idx, :, None] * n[:, None, :]).reshape(len(idx), 24)
        if lateral:
            # Preserve the support height while the hook clears the partner.
            vec.reshape(len(vec), 8, 3)[b.kinds[h["pair"][idx]] != "mat", :, 2] = 0
        f = h["f"][idx]
        rhs = need[idx]
        # take incremental steps so neighboring clearance normals can adjust
        x = np.zeros((len(m), 24))
        scale = (vec * vec).sum(1)
        if lateral:
            scale = np.maximum(0.015, scale)
        for _ in range(8):
            rem = np.maximum(rhs - (vec * x[f]).sum(1), 0)
            high = np.zeros(len(m))
            np.maximum.at(high, f, rem)
            pick = (rem >= high[f]) & (rem > 0.0001)
            x[f[pick]] += vec[pick] * (rem[pick] / scale[pick])[:, None]
        x = x.reshape(len(m), 8, 3)
        x *= np.minimum(1, 2.1 / np.maximum(0.01, np.linalg.norm(x, axis=2)))[:, :, None]
        if step < (6 if shin else 12 if sole else 8 if lateral else 10):
            x = 0.56 * x + 0.44 * gaussian_filter1d(x, 1.0, axis=0)
        adj.reshape(len(m), -1, 3)[:, sel, :] += x * enabled[:, :, None]
        out = tc.deform(m, adj)
    return out


def _plant(paired, src, windows, probe=20):
    from copy import copy

    b = copy(paired.b)
    rows = np.flatnonzero(b.kinds == "mat")
    b.pairs = b.pairs[rows]
    b.actions = [b.actions[i] for i in rows]
    b.margins = np.full(len(rows), probe, "f")
    h = b.detect(src, refine=1)
    d = np.zeros((len(src), 2, tc.N, 3))
    t = np.arange(len(src))
    for a, k, first, last in windows:
        foot = (k % 2) == 0
        s = (k - 9) // 2
        ids = (
            b.idx["body"][6 * s : 6 * s + 6] if foot else b.idx["leg"][13 * s + 4 : 13 * s + 7]
        ) + b.count * a
        sel = np.isin(b.pairs[h["pair"], 0], ids)
        height = np.full(len(src), float(probe))
        np.minimum.at(height, h["f"][sel], h["gap"][sel])
        weight = tc.ease(t, first - 9, first) * tc.ease(t, last + 9, last)
        drop = np.maximum(height + 2.1, 0)
        d[:, a, k, 2] = -weight * np.minimum(drop, gaussian_filter1d(drop, 1.2))
    return tc.deform(src, d)


def _release_hip(src, live):
    t = np.arange(len(src))
    start = 0.06 * tc.ease(t, 4, 0)
    q = start + 0.045 * tc.ease(t, 13, 17) * tc.ease(t, 19, 17)
    m = (src + (live - src) * q[:, None, None, None]).astype("f")
    d = np.zeros((len(m), 2, tc.N, 3))
    for j, i, sign in [(57, 10, 1), (62, 12, -1)]:
        d[:, 0, i] = ((src[:, j] - live[:, j]) @ [11.43051 * sign, -41.45, 5.64683, 1]) * start[:, None]
    return tc.deform(m, d)


def _guard(paired, src, slug, motion):
    m = _lock(paired, src, slug, motion)
    if slug == "kimura-guard":
        return _release_hip(m, src)
    if slug == "rear-naked-choke":
        return _clear(paired, m, [(0, 0, 119), (1, 0, 119)])
    if slug == "guillotine-choke":
        return _clear(paired, m, [(0, 68, 96), (1, 68, 96), (2, 80, 96)], True)
    if slug == "straight-armlock-guard":
        m = _clear(paired, m, [(0, 95, 127), (1, 95, 127)])
        return _plant(paired, m, [(1, 9, 89, 127), (1, 11, 77, 127)])
    if slug == "triangle-choke":
        m = _clear(paired, m, [(0, 180, 256), (1, 180, 256)])
        return _plant(paired, m, [(1, 9, 172, 256), (1, 11, 175, 256)])
    if slug == "purple-omoplata":
        m = _clear(paired, m, [(0, 42, 168), (1, 42, 168)])
        m = _plant(paired, m, [(0, 10, 113, 168)])
        return _clear(paired, m, [(0, 102, 168), (1, 102, 168)], True)
    return m


def _ankles(src, slug, wardrobe, actor=0):
    # Keep the skin edges under the cuff within their stretch limits.
    v, t = mesh(wardrobe, "body")
    out = src.copy()
    for side, j in [(1, 57), (-1, 62)]:
        p = v["position"].astype(float)
        x, _y, z = p.T
        g = (z >= 7.547) & (z <= 15.047) & (side * x > 0)
        e = np.column_stack([t.ravel(), np.roll(t, 1, axis=1).ravel()])
        e = e[g[e].all(1) & (z[e].max(1) > 9.037)]
        a, b = e.T
        dist = np.linalg.norm(p[a] - p[b], axis=1)
        w = (v["weights"] * (v["joints"] == j)).sum(1)
        origin = np.array([side * 11.43051, -41.45003, 5.64683])
        local = (p - origin) * [1.0, 0.35, 0.5]
        field = w[:, None] * local
        delta = field[a] - field[b]
        # Compute the posed seam edges using the original blend weights.
        xyz = np.c_[p, np.ones(len(p))]
        link = {}
        for k in np.unique(v["joints"][e]):
            weight = (v["weights"] * (v["joints"] == k)).sum(1)
            co = xyz * weight[:, None]
            link[k] = (co[a] - co[b]).T
        edges = sum(src[:, 65 * actor + k] @ co for k, co in link.items()).transpose(0, 2, 1)
        limit = np.ones(len(src)) * 1.595
        if slug == "triangle-choke" and j == 62:
            limit[144:] = 1.495
        limit = limit[:, None] * dist
        offset = np.zeros((len(src), 3, 3))
        for _ in range(48):
            current = edges + delta @ offset
            length = np.linalg.norm(current, axis=-1)
            error = (length - limit) / np.maximum(0.001, dist)
            f = np.flatnonzero(error.max(1) > 1e-6)
            if len(f) == 0:
                break
            k = error[f].argmax(1)
            vec = current[f, k] * ((limit[f, k] / length[f, k]) - 1)[:, None]
            offset[f] += (
                delta[k, :, None]
                * vec[:, None, :]
                / np.maximum(1e-6, (delta[k] ** 2).sum(1)[:, None, None])
            )
        basis = offset[:, :3].transpose(0, 2, 1) * [1.0, 0.35, 0.5]
        out[:, 65 * actor + j, :, :3] += basis
        out[:, 65 * actor + j, :, 3] -= basis @ origin
    return out


def _round_shin(src):
    m = src.copy()
    axis = np.array([0.0, 5.14, 45.59])
    axis /= np.linalg.norm(axis)
    shin = m[144:, 61]
    basis = shin[:, :, :3].astype(float)
    area = np.linalg.det(basis) / np.linalg.norm(basis @ axis, axis=-1)
    radial = np.eye(3) - np.outer(axis, axis)
    grow = np.sqrt(np.maximum(1.0, 0.612 / area)) - 1.0
    diff = (basis @ radial) * grow[:, None, None]
    shin[:, :, :3] += diff
    shin[:, :, 3] -= diff @ [-11.43051, -41.45, 5.64683]
    return m


def fit_guard(paired, src, slug, motion, wardrobe):
    out = _guard(paired, src, slug, motion)
    if slug == "triangle-choke":
        out = _clear(paired, _round_shin(out), [(1, 192, 211)], shin=True)
    if slug == "purple-omoplata":
        out = _plant(paired, out, [(0, 12, 75, 168)], probe=45)
        out = _clear(paired, out, [(0, 65, 168), (1, 65, 168)], full=True, sole=True)
    if slug in {
        "triangle-choke",
        "rear-naked-choke",
        "straight-armlock-guard",
        "purple-omoplata",
        "guillotine-choke",
    }:
        out = _ankles(out, slug, wardrobe)
    if slug == "purple-omoplata":
        d = np.zeros((len(out), 2, tc.N, 3))
        d[:, 0, 12, 2] = 1.35 * tc.ease(np.arange(len(out)), 163, 168)
        out = tc.deform(out, d)
        # Keep the right sole on the mat as the left foot folds over the
        # shin. Let the left ankle follow partway to clear the jacket.
        d.fill(0)
        d[-5:, 0, 12, 2] = [-0.17, -0.63, -2.25, -3.34, 0]
        d[-5:, 0, 10, 2] = 0.7 * d[-5:, 0, 12, 2]
        # Settle the right knee in the final pose without stretching the hem.
        d[-1, 0, 11] = [1.365, -2.851, -1.791]
        out = tc.deform(out, d)
    if slug == "guillotine-choke":
        # Let the thigh clear the supporting hand without moving the hooked foot.
        d = np.zeros((len(src), 2, tc.N, 3))
        d[:, 0, 9] = tc.ease(np.arange(len(src)), 90, 95)[:, None] * [2.0, -4.0, 2.0]
        out = tc.deform(out, d)
    return out


def fit_kimura_open(paired, src, motion, wardrobe):
    """Keep the opening hook below the partner's heels until the legs unwind."""
    m = src[:18]
    t = np.arange(len(m))
    w = tc.ease(t, 18, 10)
    d = np.zeros((len(t), 2, tc.N, 3))
    for k, side in enumerate((1, -1)):
        ankle = 57 + k * 5
        pt = [side * 11.43051, -41.45003, 5.64683, 1.0]
        target = motion[:18, ankle] @ pt
        other = m[:, ankle + 65] @ pt
        shift = other - motion[:18, ankle + 65] @ pt
        goal = target.copy()
        goal[:, 0] = (target[:, 0] + shift[:, 0] * 0.68) * 0.5 + (-11 if k == 0 else 2)
        goal[:, 1] = -65 + (target[:, 1] + 55) * 0.5
        goal[:, 2] = target[:, 2] + 1.0
        # Wrap the lead's legs around the outside of the grounded heels.
        delta = goal - m[:, ankle] @ pt
        d[:, 0, 10 + k * 2] = delta * w[:, None]
        d[:, 0, 9 + k * 2] = w[:, None] * [1.8 * side, -6.0, -2.0]
    d[:, 1, [10, 12], 1] = 14 * tc.ease(t, 18, 9)[:, None]
    mid = tc.deform(m, d)
    mid = fit_legs(
        paired,
        mid,
        "kimura-guard",
        [("ALfoot", "ARfoot", 0, 10), ("ARfoot", "mat", 0, 12), ("ALfoot", "mat", 0, 12)],
        guard_fit=True,
        fade=6,
        reach=36,
        pull=42,
        preserve="draped",
        mobile=[("BL", 0, 12), ("BR", 0, 12)],
        contact_limit=0.55,
    )
    m = _ankles(mid, "kimura-guard", wardrobe)
    d = np.zeros((18, 2, tc.N, 3))
    d[:, 0, [10, 12], 2] = -4.2 * tc.ease(t, 15, 11)[:, None]
    d[:, 0, [10, 12], 1] = -3 * tc.ease(t, 16, 11)[:, None]
    d[:, 0, 10, 0] = 2.25 * tc.ease(t, 14, 10)
    d[:, 0, 12, 0] = -2.25 * tc.ease(t, 14, 10)
    mid = tc.deform(m, d)
    mid = _clear(paired, mid, [(0, 0, 14), (1, 0, 14), (2, 0, 14), (3, 0, 14)], full=True)
    m = _ankles(mid, "kimura-guard", wardrobe)

    # Roll around each ankle, keeping the crossing at the insteps until
    # frame ten. The original take opens the feet from eleven onward.
    roll = tc.ease(t, 13, 9)
    for joint, side, angles in [(57, 1, [0, 0, 0.06]), (62, -1, [0.20, 0.01, -0.15])]:
        p = m[:, joint] @ [side * 11.430514603853226, -41.45003259181976, 5.646827816963196, 1.0]

        def rotate(rotvec):
            a = m[:, joint : joint + 2].astype(float)
            a[:, :, :, 3] -= p[:, None]
            a = Rotation.from_rotvec(rotvec).as_matrix()[:, None] @ a
            a[:, :, :, 3] += p[:, None]
            m[:, joint : joint + 2] = a

        rotate(roll[:, None] * angles)
        if joint == 57:
            angle = np.exp(-0.5 * ((t[:, None] - [0, 5, 10]) / 0.72) ** 2) @ [0.032, 0.032, 0.085]
            angle[13:] = 0
            rotate(angle[:, None] * [0, 0, 1])
    m = _ankles(_ankles(m, "kimura-guard", wardrobe), "kimura-guard", wardrobe, actor=1)
    # Maintain the last toe contact without driving the pant cuffs together.
    d.fill(0)
    d[:, 0, 12] = np.exp(-0.5 * ((t - 10) / 0.45) ** 2)[:, None] * [-0.48, -0.33, 0.18]
    out = src.copy()
    out[:18] = _ankles(tc.deform(m, d), "kimura-guard", wardrobe)
    return out
