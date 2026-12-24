"""Fit the Fish Hook return to closed guard after the planted shin transfer."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from fish_hook_tracks import sleeve_detector
from scipy import sparse
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
from technique_holds import _groups


class _GuardRows(sc._Rows):
    def build(self, size):
        j, d = super().build(size)
        if hasattr(self, "more"):
            k, g = zip(*self.more)
            j = sparse.vstack((j, *k), format="csc")
            d = np.concatenate((d, *g))
        return j, d


def _cross_guard(paired, src, ref, wardrobe):
    """Fit the two white legs as a pair, with the left ankle crossing above the right."""
    first = 203
    end = 323
    angle = 1.2
    pull = 4.0
    balance = 0.94
    limit = 23.0
    steps = 31
    rise = 21.0
    back = -10.0
    wrap = 11.0
    above = 10.0
    approach_end = 214
    soft = 0.1
    brake = 0.025
    top = 8.0
    tilt = 3.5
    gap_goal = 0.4
    cross_goal = 2.45
    tube = 14.38
    smooth = 0.21
    body = 0.67
    pre = 0.23
    slug = "elbow-escape-fish-hook"
    frames = np.arange(first, end + 1)
    n = len(frames)
    t = np.arange(n)
    source = src[frames]
    start = source.copy()
    # Cross high over the hips with the left ankle above and outside.
    appear = tc.ease(frames, 203, approach_end)
    shift = np.c_[np.zeros(n), np.full(n, back), np.full(n, rise)]
    for leg, sign in enumerate((1, -1)):
        thigh, *bends, shin = tc.LEGS[leg]
        knee = np.array([sign * 11.43051, -36.31002, 51.23683, 1.0])
        ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1.0])
        target = ref[frames, shin + 1] @ ankle
        target_knee = ref[frames, shin] @ knee
        lift = appear
        desired = target + shift
        desired[:, 1] += sign * 0.5 * (wrap - 6.0)
        desired[:, 2] += sign * 0.5 * (above - 5.0)
        if leg == 0:
            v = tc.ease(frames, 249, 271)
            desired += (1.0 - v[:, None]) * np.array([-7.0, -4.0, -7.0])
        else:
            lift = tc.ease(frames, 253, 274)
        foot = source[:, shin + 1] @ ankle
        delta = (desired - foot) * lift[:, None]
        orient = source[:, shin + 1 : shin + 3] + lift[:, None, None, None] * (
            ref[frames, shin + 1 : shin + 3] - source[:, shin + 1 : shin + 3]
        )
        orient[:, :, :, 3] += (foot + delta - orient[:, 0] @ ankle)[:, None]
        start[:, shin + 1 : shin + 3] = orient
        center = source[:, shin] @ knee
        bump = np.array([-3.0, 2.0, top] if not leg else [7.0, 1.0, top * 0.8])
        goal = target_knee + bump
        move = (goal - center) * lift[:, None]
        start[:, :, :, 3][:, bends] += move[:, None]
        root_move = move * 0.48
        start[:, thigh, :, 2] -= root_move / (94.12 - 51.23683)
        start[:, thigh, :, 3] += root_move * 94.12 / (94.12 - 51.23683)
        bone = source[:, shin].copy()
        bone[:, :, :2] += lift[:, None, None] * (ref[frames, shin, :, :2] - source[:, shin, :, :2])
        bone[:, :, 2] += ((center + move) - (foot + delta) - bone @ (knee - ankle)) / (knee[2] - ankle[2])
        bone[:, :, 3] += foot + delta - bone @ ankle
        start[:, shin] = bone
    # Keep leg and jacket contacts, including contact between the two ankles.
    b = sc._sections(paired.b, slug, legs=True)
    ids = np.r_[b.idx["leg"], b.idx["body"][:12], b.idx["coat"][:7]]
    mask = np.isin(b.pairs, ids).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    mat = b.kinds == "mat"
    b.margins[mat] = 0.35
    i, j = b.pairs.T
    locks = []
    for u, v, lo, hi, g in [
        ("ALshin", "Bwaist", 275, 323, 0.68),
        ("ARshin", "Bwaist", 275, 323, 0.68),
        ("ALfoot", "ARfoot", 275, 323, 0.36),
    ]:
        keep = np.isin(i, _groups(b, u)) & np.isin(j, _groups(b, v))
        b.margins[keep] = 19.0
        locks.append((keep, lo, hi, g))
    detect = sleeve_detector(b, slug, first, start)
    w = tc.anchors()[:65].copy()
    w[:, :, :9] = 0
    foot_pivot = np.array([11.43051, -41.45003, 5.64683])
    w[57:59, :3, 6:9] = np.eye(3) * 0.1
    w[57:59, 3, 6:9] = -foot_pivot * 0.1
    origin0 = start[:, 57] @ np.r_[foot_pivot, 1.0]
    # Independent knee and ankle displacement. Preserve lengths and local thickness.
    goal = np.zeros((n, 4, 3))
    solids = []
    seams = []
    knees = []
    bands = []
    for leg, sign in enumerate([1, -1]):
        root, *bend, shin = tc.LEGS[leg]
        hip = np.array([sign * 11.43051, -36.3, 94.12, 1])
        knee = np.array([sign * 11.43051, -36.31002, 51.23683, 1])
        ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1])
        kt = leg * 2
        w[root, :, leg] = w[root, :, 9 + kt]
        for col, center in [(0, sign * 11.43051), (1, -41.45003)]:
            w[shin, col, 2 + kt + col] = 0.1
            w[shin, 3, 2 + kt + col] = -0.1 * center
        w[shin, 2, 3 + kt] = -0.1 * 5.14001 / (51.23683 - 5.64683)
        w[shin, 3, 3 + kt] -= 5.64683 * w[shin, 2, 3 + kt]
        for j, pt, slot in [(shin, knee, kt), (shin + 1, ankle, kt + 1)]:
            goal[:, slot] = (ref[frames, j] - start[:, j]) @ pt
        for part in (root, shin):
            solids.append(
                (
                    part,
                    hip if part == root else knee,
                    knee if part == root else ankle,
                )
            )
        for z0, j, minimum in [
            (32, shin, 14.12),
            (59, root, 17.12),
            (73, root, 19.12),
        ]:
            v, _ = tc.mesh(wardrobe, "pants")
            x, y, z = v["position"].T
            a = v[(x * sign > 0) & (z >= z0) & (z < z0 + 4)]
            c = tc.skin(a)
            bands.append((j, c, c @ w.reshape(-1, tc.N), minimum))
        pos = v["position"]
        band = v[(pos[:, 0] * sign > 0) & (abs(pos[:, 2] - 51.2368) < 1.8)]
        c = tc.skin(band)
        r = np.linalg.norm(band["position"] - knee[:3], axis=1)
        knees.append(
            (
                c,
                c @ w.reshape(-1, tc.N) - knee @ w[bend[1]],
                bend[1],
                knee,
                r,
                np.where(band["position"][:, 1] > -32.81, 0.905, 0.575),
            )
        )
        v, tri = tc.mesh(wardrobe, "body")
        p = v["position"].astype(float)
        cut = (p[:, 0] * sign > 0) & (p[:, 2] > 7.5469) & (p[:, 2] < 15.0471)
        e = np.column_stack([tri.ravel(), np.roll(tri, 1, axis=1).ravel()])
        e = np.unique(np.sort(e[cut[e].all(1) & (p[e, 2].max(1) > 9.037)], axis=1), axis=0)
        a, z = e.T
        c = tc.skin(v[a]) - tc.skin(v[z])
        seams.append((c, c @ w.reshape(-1, tc.N), np.linalg.norm(p[a] - p[z], axis=1)))
    # Preserve the minor radius of each calf as well as its front-to-back depth.
    calves = []
    v, _ = tc.mesh(wardrobe, "pants")
    a0 = v["position"]
    for sn in [1, -1]:
        band = v[(a0[:, 0] * sn > 0) & (abs(a0[:, 2] - 30) < 2.5)]
        rest = band["position"].astype(float)
        thickness = np.linalg.svd(rest - rest.mean(0), compute_uv=False)[1]
        sides = tc.skin(band)
        calves.append((sides, sides @ w.reshape(-1, tc.N), thickness))
    feet = []
    v, tri = tc.mesh(wardrobe, "body")
    p = v["position"][tri].mean(1)
    for sign in (1, -1):
        cells = v[np.unique(tri[(p[:, 0] * sign > 0) & (p[:, 2] < 50)])]
        ca = tc.skin(cells)
        feet.append((ca, ca @ w.reshape(-1, tc.N)))
    floor = []
    for meshname in ("pants", "body"):
        v, tri = tc.mesh(wardrobe, meshname)
        x, y, z = v["position"][tri].mean(1).T
        for sign in [1, -1]:
            tests = (
                [(z > 38) & (z < 65)]
                if meshname == "pants"
                else [(z > -15) & (z < 25), (z < 9) & (y < -38)]
            )
            for mask0 in tests:
                shape0 = v[np.unique(tri[(x * sign > 0) & mask0])]
                coeff = tc.skin(shape0)
                bw = coeff @ w.reshape(-1, tc.N)
                basez = tc.posed(coeff, source[:, :65])[:, :, 2].min(0)
                refz = tc.posed(coeff, ref[frames, :65])[:, :, 2].min(0)
                limit0 = np.maximum(basez, np.minimum(basez + 0.35, np.maximum(refz, 0.0) + 1.85))
                fr = np.flatnonzero((refz < 3.4) | (basez < 2.5))
                if len(fr):
                    floor.append((fr, coeff, bw, limit0))
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    ease = tc.ease(frames, 203, 213)
    cols = np.r_[9:13, 0:6]
    extra = np.diag(np.repeat([1.0, 1.0, 1.0, 1.0, 3.0, 3.0, 25.0, 25.0, 25.0, 25.0, 32.0], 3))
    cost = sparse.kron(
        (vel.T @ vel * 26 + acc.T @ acc * 210) + sparse.diags(1e6 * (1 - ease) ** 6),
        sparse.eye(33),
        format="csc",
    ) + sparse.kron(eye, extra)
    base_v = b.v[: b.nv].copy()
    base_v["joints"][base_v["joints"] >= 65] = 0
    b.weight = tc.skin(base_v) @ w.reshape(-1, tc.N)
    map0 = np.zeros((n, tc.D, 33))
    map0[:, :, :30] = np.kron(np.eye(2 * tc.N)[:, cols], np.eye(3))
    a0 = start[:, 57, :, :3].astype(float)
    x = np.zeros(n * 33)
    speeds = sparse.kron(vel, np.kron(np.eye(11)[:4], np.eye(3)), format="csc")
    strength = np.repeat(smooth * tc.ease(frames[1:], 204, 215), 12)
    speedrow = sparse.diags(strength) @ speeds
    base = np.full((n, len(b.actions)), 0.14)
    base[:, mat] = -2.43

    def lead_weights(wt):
        a = np.zeros((len(wt), 2, tc.N))
        a[:, 0] = wt
        return a

    # Each frame has ten 3D blend controls and a three-axis left heel rotation.
    # Keep the partner fixed while testing both fighters for collisions.
    for step in range(steps):
        d = x.reshape(n, 11, 3)
        m = start.copy()
        m[:, :65] += np.einsum("jkq,fqi->fjik", w[:, :, cols], d[:, :10], optimize=True)
        vec = d[:, 10] / 10.0
        rot = Rotation.from_rotvec(vec).as_matrix()
        m[:, 57:59, :, :3] = rot[:, None] @ start[:, 57:59, :, :3]
        m[:, 57:59, :, 3] = (
            (rot[:, None] @ (start[:, 57:59, :, 3] - origin0[:, None])[:, :, :, None])[:, :, :, 0]
            + origin0[:, None]
            + d[:, None, 1]
        )
        for j0 in range(3):
            d0 = Rotation.from_rotvec(vec + 1.0e-6 * np.eye(3)[j0]).as_matrix()
            map0[:, 18:27, 30 + j0] = 1.0e6 * ((d0 - rot) @ a0).transpose(0, 2, 1).reshape(n, 9)
        ff, rr, cc = np.nonzero(map0)
        link = sparse.csc_matrix(
            (map0[ff, rr, cc], (ff * tc.D + rr, ff * 33 + cc)), shape=(n * tc.D, n * 33)
        )
        h = detect(m)
        jac = b.jac(h)
        valid = np.abs(jac[:, :1, :]).max((1, 2)) > 1.0e-6
        h, jac = h[valid], jac[valid]
        f, p, gap = h["f"], h["pair"], h["gap"]
        if not step:
            init = detect(source)
            np.minimum.at(base, (init["f"], init["pair"]), init["gap"] - 0.001)
            base[:, b.kinds == "cross"] = 0.235
            g = base.copy()
            g[:, mat] = np.maximum(g[:, mat], -2.59)
        rows, loss = _GuardRows(link), sc._Rows(link)
        speedtarget = np.diff(goal - d[:, :4], axis=0).ravel()
        rows.more = [
            (speedrow, strength * (speedtarget - 1.05)),
            (-speedrow, strength * (-speedtarget - 1.05)),
        ]
        rotation = d[:, 10]
        turn = np.maximum(1.0e-6, np.linalg.norm(rotation, axis=1))
        coeff = sparse.csc_matrix(
            (
                -rotation.ravel() / np.repeat(turn, 3),
                (np.repeat(t, 3), (t[:, None] * 33 + 30 + np.arange(3)).ravel()),
            ),
            shape=(n, n * 33),
        )
        rows.more.append((coeff, turn - 3.75))
        short = g[f, p] - gap
        sel = short > -0.9
        rows.add(f[sel], jac[sel], h["n"][sel], short[sel], 5.5)
        for filt, lo, hi, target in locks:
            take = np.flatnonzero(filt[p] & (frames[f] >= lo) & (frames[f] <= hi))
            ids = take[gap[take].argsort()]
            k = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[k], jac[k], -h["n"][k], gap[k] - target, 2.0)
            loss.add(f[k], jac[k], h["n"][k], 0.22 - gap[k], 10.0)
        for fr, coeff, bw, bound in floor:
            v = tc.posed(coeff, m[:, :65])[:, :, 2]
            bottom = v.argmin(0)
            rows.add(
                fr,
                lead_weights(bw[bottom[fr]]),
                np.array([[0.0, 0.0, -1.0]]),
                v[bottom[fr], fr] - bound[fr],
                4.0,
            )
        # Keep the delivered ankle ordering once the right leg wraps underneath.
        fc = np.flatnonzero(frames >= 275)
        ankle_ctrl = lead_weights(np.broadcast_to(np.eye(tc.N)[10] - np.eye(tc.N)[12], (n, tc.N)))
        left = m[:, 57] @ [11.43051, -41.45003, 5.64683, 1.0]
        right = m[:, 62] @ [-11.43051, -41.45003, 5.64683, 1.0]
        delta = left - right
        ref_delta = ref[frames, 57] @ [11.43051, -41.45003, 5.64683, 1.0] - ref[frames, 62] @ [
            -11.43051,
            -41.45003,
            5.64683,
            1.0,
        ]
        # Check exposed vertices separately from the trouser cuffs.
        if step >= 3:
            aa, bb = [tc.posed(c, m[fc, :65]).transpose(1, 0, 2) for c, _ in feet]
            pairs = []
            for f0, va, vb in zip(fc, aa, bb):
                g0, b0 = cKDTree(vb).query(va)
                ai = g0.argmin()
                bi = b0[ai]
                if g0[ai] > 0.48:
                    pairs.append((f0, ai, bi, (va[ai] - vb[bi]) / g0[ai], g0[ai]))
            if pairs:
                fr, ai, bi, axis, distance = map(np.asarray, zip(*pairs))
                gu = lead_weights(feet[0][1][ai] - feet[1][1][bi])
                rows.add(fr, gu, -axis, distance - gap_goal, 6.0)
        before = np.flatnonzero((frames >= 257) & (frames < 275))
        for ax in range(3):
            dx = np.eye(3)[ax : ax + 1]
            target = ref_delta[:, ax]
            guide = target if ax == 0 else target + 4.0
            prior = pre * tc.ease(frames[before], 257, 269)
            amount = (guide - delta[:, ax])[before]
            for side in (-1, 1):
                rows.add(
                    before, ankle_ctrl[before], side * dx, side * amount - (1.75 if ax == 0 else 3.2), prior
                )
            rows.add(
                fc,
                ankle_ctrl[fc],
                dx,
                ((target - cross_goal if ax == 0 else np.full(n, 3.8)) - delta[:, ax])[fc],
                0.8,
            )
            rows.add(fc, ankle_ctrl[fc], -dx, (delta[:, ax] - guide - 4.0)[fc], 0.5)
            loss.add(fc, ankle_ctrl[fc], dx, (guide - delta[:, ax])[fc], 12.0)
        for slot in range(6):
            vector = d[:, 4 + slot]
            dist = np.maximum(np.linalg.norm(vector, axis=1), 0.001)
            ctrl = lead_weights(np.broadcast_to(np.eye(tc.N)[slot], (n, tc.N)))
            rows.add(t, ctrl, -vector / dist[:, None], dist - (10.0 if slot < 2 else 2.4), 1.4)
        region = m[:, :65]
        for slot in range(4):
            unit = lead_weights(np.broadcast_to(np.eye(tc.N)[9 + slot], (n, tc.N)))
            offset = d[:, slot]
            r = np.maximum(np.linalg.norm(offset, axis=1), 0.001)
            rows.add(t, unit, -offset / r[:, None], r - limit, 0.8)
            err = goal[:, slot] - offset
            track = soft * ease * (max(brake, 1 - (step - 10) * 0.17))
            for q in range(3):
                target = err[:, q]
                for sign in (-1, 1):
                    rows.add(t, unit, sign * np.eye(3)[q : q + 1], sign * target - 0.15, track)
                weight = pull * ease
                loss.add(t, unit, np.eye(3)[q : q + 1], target, weight)
            if slot % 2 == 0:
                other = lead_weights(np.broadcast_to(np.eye(tc.N)[10 + slot], (n, tc.N)))
                diff = goal[:, slot + 1] - d[:, slot + 1]
                j0 = 56 + slot * 5 // 2
                sn = 1.0 - slot
                axis0 = ref[frames, j0] @ [sn * 11.43051, -36.31002, 51.23683, 1.0] - ref[
                    frames, j0 + 1
                ] @ [sn * 11.43051, -41.45003, 5.64683, 1.0]
                axis0 = tc.unit(axis0)
                for q in range(3):
                    across = np.cross(axis0, np.eye(3)[q])
                    target0 = ((err - diff) * across).sum(1)
                    for sign in (-1, 1):
                        rows.add(t, unit - other, sign * across, sign * target0 - 0.3, track * tilt)
                    for sign in (-1, 1):
                        rows.add(
                            t,
                            unit - other,
                            sign * np.eye(3)[q : q + 1],
                            sign * (err[:, q] - diff[:, q]) - 0.15,
                            track * angle,
                        )
                    loss.add(
                        t,
                        unit - other,
                        np.eye(3)[q : q + 1],
                        err[:, q] - diff[:, q],
                        angle * pull * ease,
                    )
                    loss.add(
                        t,
                        unit + other,
                        np.eye(3)[q : q + 1],
                        err[:, q] + diff[:, q],
                        balance * pull * ease,
                    )
        # Bound leg length and volume while bending the knees around the waist.
        for part, origin, tip in solids:
            start0 = region[:, part] @ origin
            end0 = region[:, part] @ tip
            vec = end0 - start0
            dist = np.maximum(np.linalg.norm(vec, axis=1), 0.001)
            ww = (tip - origin) @ w[part]
            j = lead_weights(np.broadcast_to(ww, (n, tc.N)))
            rows.add(
                t,
                j,
                vec / dist[:, None],
                np.minimum(34.0, np.linalg.norm(source[:, part] @ (tip - origin), axis=1)) - dist,
                1.25,
            )
            rows.add(
                t,
                j,
                -vec / dist[:, None],
                dist - np.maximum(53.0, np.linalg.norm(source[:, part] @ (tip - origin), axis=1)),
                1.25,
            )
            mat0 = region[:, part, :, :3].astype(float)
            axis = np.cross(mat0[:, :, 0], mat0[:, :, 1])
            volume = (axis * mat0[:, :, 2]).sum(1)
            ratio = np.linalg.det(source[:, part, :, :3])
            grad = lead_weights(np.broadcast_to(w[part, 2], (n, tc.N)))
            rows.add(t, grad, axis, np.minimum(ratio - 0.005, 0.54) - volume, 8.0)
            rows.add(t, grad, -axis, volume - np.maximum(ratio + 0.005, 1.22), 8.0)
        for c, bw, radius in calves:
            xyz = tc.posed(c, region).transpose(1, 0, 2)
            u, s0, vh = np.linalg.svd(xyz - xyz.mean(1, keepdims=True), full_matrices=False)
            gap0 = body * radius - s0[:, 1]
            sel = np.flatnonzero(gap0 > -0.4)
            if len(sel):
                rows.add(sel, lead_weights(u[sel, :, 1] @ bw), vh[sel, 1], gap0[sel], 1.5)
        for j, c, bw, low in bands:
            axis = tc.unit(region[:, j, :, 1].astype(float))
            xyz = tc.posed(c, region)
            coords = np.einsum("vfi,fi->vf", xyz, axis)
            far, near = coords.argmax(0), coords.argmin(0)
            depth = coords[far, t] - coords[near, t]
            if j in (56, 61):
                circ = np.einsum("fq,fi->fqi", bw[far] - bw[near], axis)
                circ[:, 3 if j == 56 else 5] += (
                    0.1
                    * (xyz[far, t] - xyz[near, t] - depth[:, None] * axis)
                    / np.maximum(0.3, np.linalg.norm(region[:, j, :, 1], axis=1, keepdims=True))
                )
                q0 = sparse.csc_matrix(
                    (
                        5.0 * circ[:, cols].ravel(),
                        (np.repeat(t, 30), (t[:, None] * 33 + np.arange(30)).ravel()),
                    ),
                    shape=(n, n * 33),
                )
                rows.more.append((q0, 5.0 * (tube - depth)))
            else:
                rows.add(t, lead_weights(bw[far] - bw[near]), axis, low - depth, 3.0)
        for c, bw, j, pivot, r, ratio in knees:
            delta = tc.posed(c, region) - (region[:, j] @ pivot)[None]
            dist = np.linalg.norm(delta, axis=2)
            for direction, threshold in ((1, ratio), (-1, np.full_like(r, 1.239))):
                violation = direction * (r[:, None] * threshold[:, None] - dist)
                sel, fr = np.nonzero(violation > -0.2)
                rows.add(
                    fr,
                    lead_weights(bw[sel]),
                    direction * delta[sel, fr] / np.maximum(0.01, dist[sel, fr, None]),
                    violation[sel, fr],
                    4.0,
                )
        for c, bw, length in seams:
            delta = tc.posed(c, region)
            dist = np.linalg.norm(delta, axis=2)
            sel, fr = np.nonzero(dist > 1.52 * length[:, None])
            rows.add(
                fr,
                lead_weights(bw[sel]),
                -delta[sel, fr] / np.maximum(0.01, dist[sel, fr, None]),
                dist[sel, fr] - 1.585 * length[sel],
                5.0,
            )
        if step + 1 == steps:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step - 2))) - x
        size = np.linalg.norm(change.reshape(n, 11, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(
                1,
                (
                    2.8
                    if step < 8
                    else 1.5
                    if step < 14
                    else 0.6
                    if step < 20
                    else 0.27
                    if step < 24
                    else 0.12
                    if step < steps - 4
                    else 0.047
                )
                / np.maximum(0.01, size),
            ),
            33,
        )
    out = src.copy()
    out[first + 1 :] = m[1:]
    return out


def _settle_ankle(src, wardrobe):
    # Restore the thickness on the outer side of each calf. Hold the
    # cloth away from the belt as the ankle closes over the other foot.
    out = src.copy()
    pants, _ = tc.mesh(wardrobe, "pants")
    x, _, z = pants["position"].T
    for sign, joint in [(1, 56), (-1, 61)]:
        band = tc.skin(pants[(x * sign > 0) & (z >= 32) & (z < 36)])
        shin = out[204:, joint]
        for _ in range(6):
            axis = tc.unit(shin[:, :, 1].astype(float))
            v = tc.posed(band, out[204:, :65])
            depth = np.ptp(np.einsum("vfi,fi->vf", v, axis), axis=0)
            expand = axis * np.maximum(0, 14.03 - depth)[:, None] / 14.0
            shin[:, :, 1] += expand
            shin[:, :, 3] += 47.0 * expand

    # Measure the heel against the skin beneath the ankle opening.
    # Tibia weights vary across that seam. Only the foot and toe move.
    v, tri = tc.mesh(wardrobe, "body")
    mid = v["position"][tri].mean(1)
    left, right = [
        tc.skin(v[np.unique(tri[(sign * mid[:, 0] > 0) & (mid[:, 2] < 50)])]) for sign in (1, -1)
    ]
    left_points = tc.posed(left, out[275:, :65]).transpose(1, 0, 2)
    right_points = tc.posed(right, out[275:, :65]).transpose(1, 0, 2)
    shifts = np.zeros((len(left_points), 3))
    blend = right[:, 62 * 4 + 3].toarray().ravel() + right[:, 63 * 4 + 3].toarray().ravel()
    axis = np.array([0.09, 0.23, 1.0])
    steps = np.arange(0.0, 5.01, 0.075)
    motion = steps[None, :, None] * blend[:, None, None] * axis[None, None]
    for frame, (a, b) in enumerate(zip(left_points, right_points)):
        _, nearest = cKDTree(a).query(b)
        delta = a[nearest] - b
        gaps = np.linalg.norm(delta[:, None, :] - motion, axis=2).min(0)
        close = np.flatnonzero(gaps < 0.52)
        shifts[frame] = steps[close[0] if len(close) else gaps.argmin()] * axis
    out[275:, 62:64, :, 3] += shifts[:, None]
    out[272:275, 62:64, :, 3] += np.array([0.14, 0.4, 0.74])[:, None, None] * shifts[0]
    return out


def fit_guard(paired, src, ref, wardrobe):
    """Return a full take with both of the lead's legs wrapped in closed guard."""
    return _settle_ankle(_cross_guard(paired, src, ref, wardrobe), wardrobe)
