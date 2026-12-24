"""Contact fitting for both phases of the mounted straight arm lock."""

import json
from pathlib import Path

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from guard_contacts import _ankles
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_holds import _groups


def _contacts(paired, cols):
    """Anchor the thigh fold, shin, cuff and sole separately around the loaded knee."""
    b = sc._sections(paired.b, "straight-armlock-mount", legs=True)
    w = np.zeros((134, 4, tc.N))
    for k, sign in enumerate([1, -1]):
        first, *bend, last = tc.LEGS[k]
        w[first, 2, 2 + k] = -1 / (94.12 - 51.2368)
        w[first, 3, 2 + k] = -94.12 * w[first, 2, 2 + k]
        w[bend, 3, k] = 1
        w[last, 2, k] = 1 / (51.2368 - 5.64683)
        w[last, 3, k] = -5.64683 * w[last, 2, k]
        # Let the loaded side of the shin clear the shoulder and the belt.
        w[last, 0, 4 + k] = 0.1
        w[last, 3, 4 + k] = -0.1 * sign * 11.43051
        w[last, 1, 6 + k] = 0.1
        w[last, 3, 6 + k] = 0.1 * 41.45003
        w[last, 2, 8 + k] = -1 / (51.2368 - 5.64683)
        w[last, 3, 8 + k] = 51.2368 / (51.2368 - 5.64683)
        w[last + 1 : last + 3, 3, 8 + k] = 1
        if cols >= 12:
            w[last + 1, 2, 10 + k] = 0.1
            w[last + 1, 3, 10 + k] = -0.564683

    if cols == 13:
        # Let the left instep turn as it clears the other shin.
        w[57, 1, 12] = 0.1
        w[57, 3, 12] = 4.145003
    v = b.v[: b.nv]
    b.weight = np.einsum(
        "vjkq,vk,vj->vq", w[v["joints"]], np.c_[v["position"], np.ones(len(v))], v["weights"]
    )
    leg = np.r_[b.idx["body"][:12], b.idx["leg"], b.idx["coat"][:7]]
    mask = np.isin(b.pairs, leg).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    i, j = b.pairs.T
    return b, w, v, i, j


def fit_mount_knees(paired, src, ref):
    # Convert apparel and body support planes to a displacement basis for
    # each knee, with secondary anchors relieving the loaded thigh.
    n = 154
    start = src[:n]
    t = np.arange(n)
    cols = 10
    b, w, v, i, j = _contacts(paired, cols)
    waist = np.isin(i, _groups(b, "ALshin")) & np.isin(j, _groups(b, "Bwaist"))
    b.margins[waist] = 9.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.2
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    # Select actual trouser vertices in the knee region. Tracking section
    # minima alone lets a planted lower cuff hide a high knee.
    groups = []
    for k, sign in enumerate((1, -1)):
        cols0 = np.flatnonzero(
            (v["position"][:, 0] * sign > 0)
            & (v["position"][:, 2] > 38)
            & (v["position"][:, 2] < 65)
            & (
                np.any(v["joints"] == (28 + 24 * k), axis=1)
                | np.any(v["joints"] == 56 + 5 * k, axis=1)
                | np.any(v["joints"] == 55 + 5 * k, axis=1)
            )
        )
        cells = v[cols0]
        c = tc.skin(cells)
        rawz = tc.posed(c, ref[:n, :65])[:, :, 2].min(0)
        lo = tc.posed(c, start[:, :65])[:, :, 2].min(0)
        weight = tc.ease(t, 153, 144) if k == 0 else tc.ease(t, 144, 136)
        goal = lo + weight * np.minimum(np.maximum(rawz, -1.85) - lo, 0)
        groups.append((c, cols0, goal, lo))
    link = sparse.kron(sparse.eye(n), sparse.eye(tc.D, cols * 3), format="csc")
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([1.0, 1.0, 2.0, 2.0, 16, 16, 16, 16, 15, 15], 3))
    reg[24, 24] = reg[25, 25] = reg[27, 27] = reg[28, 28] = 600
    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            reg += 4 * np.outer(a, a)
    fade = tc.ease(t, 144, 153)
    cost = sparse.kron(eye, reg) + sparse.kron(
        18 * vel.T @ vel + 175 * acc.T @ acc + sparse.diags(600 * fade**3), sparse.eye(cols * 3)
    )
    x = np.zeros(n * cols * 3)

    def deform(x):
        d = x.reshape(n, cols, 3)
        out = start.copy()
        out[:, :65] = start[:, :65] + np.einsum("jkq,fqi->fjik", w[:65, :, :cols], d, optimize=True)
        return out

    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    for step in range(16):
        m = deform(x)
        h = b.detect(m, refine=4)
        if step >= 4 or step == 0:
            dr = tc.draped(b, m, "straight-armlock-mount")
            h = np.concatenate((h[raw[h["pair"]]], dr))
        jac = b.jac(h)
        on = np.max(abs(jac[:, 0, :]), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = sc._Rows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]
        if not step:
            np.minimum.at(base_gap, (f, p), gap - 0.002)
        margin = base_gap[f, p]
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        keep = np.flatnonzero(waist[p] & (f <= 120))
        ids = keep[gap[keep].argsort()]
        keys = ids[np.unique(f[ids], return_index=True)[1]]
        rows.add(f[keys], jac[keys], -h["n"][keys], gap[keys] - 1.35, 0.3)
        loss.add(f[keys], jac[keys], h["n"][keys], 0.2 - gap[keys], 10.0)
        d = x.reshape(n, cols, 3)
        for k, (c, cols0, goal, lo) in enumerate(groups):
            z = tc.posed(c, m[:, :65])[:, :, 2]
            pick = z.argmin(0)
            low = z[pick, t]
            j0 = np.zeros((n, 2, tc.N))
            j0[:, 0] = b.weight[cols0[pick]]
            loss.add(t, j0, np.array([[0, 0, 1]]), goal - low, 21.0)
            rows.add(t, j0, np.array([[0, 0, 1]]), -2.38 - low, 2.0)
            active = goal < -1.0
            rows.add(
                t[active], j0[active], np.array([[0, 0, -1]]), low[active] - (goal[active] + 0.23), 0.08
            )
            normal = np.zeros((n, 2, tc.N))
            normal[:, 0, k + 8] = 1
            for sign, cap in [(-1, 1.18), (1, 0.04)]:
                rows.add(t, normal, np.array([[0, 0, sign]]), -cap - d[:, k + 8, 2] * sign, 1.0)
            # Bound changes to the original joint thickness.
            for col, limit in [(k + 4, 2.6), (k + 6, 2.6)]:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 2, tc.N))
                unit[:, 0, col] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, 1.0)
        if step >= 10 and np.max(margin - gap) < 0.02:
            break
        change = tc.advance(cost, x, rows, loss, min(11, step + 1)) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(np.minimum(1, 4 / np.maximum(0.01, size)), cols * 3)
    out = src.copy()
    out[:n] = m
    # The inner knee fold rises for one frame as the weight moves across.
    # Settle the fold without moving either ankle or the thigh.
    out[126:129, 59, 2, 3] -= [0.12, 0.44, 0.12]
    return out


def _sleeve_detector(b, src, start, frames):
    lo, hi = int(frames[0]), int(frames[-1]) + 1
    # Cache the unchanged arms only. Every leg pass tests the bent sleeve.
    import subprocess

    from pack_armbar import ROOT

    first = b.offsets[b.idx["s0"][0]]
    end = b.offsets[b.idx["s1"][-1] + 1]
    rest = b.v[first:end]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", tc.BEND, "straight-armlock-mount", str(len(rest)), str(lo)],
        input=rest.tobytes() + src[lo:hi].tobytes(),
        cwd=ROOT.parents[1],
        stdout=subprocess.PIPE,
        check=True,
    )
    posed = np.frombuffer(run.stdout, "<f4").reshape(-1, 2, len(rest), 3)[frames - lo]
    shoulder = start[:, [1, 66]]
    bind = (posed - shoulder[:, :, None, :, 3]) @ np.linalg.inv(shoulder[:, :, :, :3]).transpose(0, 1, 3, 2)
    b.v = b.v.copy()
    panels = b.v.reshape(2, b.nv)[:, first:end]
    panels["joints"] = 0
    panels["weights"] = 0
    panels["joints"][:, :, 0] = [[1], [66]]
    panels["weights"][:, :, 0] = 1

    def detect(m):
        hits = []
        for f in range(len(m)):
            panels["position"] = bind[f]
            h = b.detect(m[f : f + 1], refine=3)
            h["f"] = f
            hits.append(h)
        return np.concatenate(hits)

    return detect


def fit_mount_heels(paired, src, ref, wardrobe):
    # Convert apparel and body support planes to a displacement basis for
    # each knee, with secondary anchors relieving the loaded thigh.
    frames = np.arange(168, 310)
    n = len(frames)
    start = src[frames]
    t = np.arange(n)
    cols = 12
    b, w, v, i, j = _contacts(paired, cols)
    holds = [
        np.isin(i, _groups(b, a)) & np.isin(j, _groups(b, z))
        for a, z in [("ALshin", "Bhead"), ("ARshin", "Bchest")]
    ]
    b.margins[holds[0] | holds[1]] = 12.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.2
    # Plant the foot as it passes the far shoulder.
    groups = []
    for k, sign in enumerate((1, -1)):
        cols0 = np.r_[b.offsets[b.idx["body"][6 * k]] : b.offsets[b.idx["body"][6 * k + 5] + 1]]
        cells = v[cols0]
        c = tc.skin(cells)
        rawz = tc.posed(c, ref[frames, :65])[:, :, 2].min(0)
        lo = tc.posed(c, start[:, :65])[:, :, 2].min(0)
        weight = tc.ease(frames, 168, 179) * tc.ease(frames, 309, 297)
        goal = lo + weight * np.minimum(np.maximum(rawz, -1.85) - lo, 0)
        groups.append((c, cols0, goal, lo))
    link = sparse.kron(sparse.eye(n), sparse.eye(tc.D, cols * 3), format="csc")
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([1.0, 1.0, 2.0, 2.0, 16, 16, 16, 16, 1.0, 1.0, 34.0, 34.0], 3))

    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            reg += 20 * np.outer(a, a)
    fade = 1 - weight
    cost = sparse.kron(eye, reg) + sparse.kron(
        18 * vel.T @ vel + 175 * acc.T @ acc + sparse.diags(600 * fade**3), sparse.eye(cols * 3)
    )
    seams = []
    for k, side in enumerate([1, -1]):
        bv, tri = tc.mesh(wardrobe, "body")
        xyz = bv["position"].astype(float)
        z = xyz[:, 2]
        g = (z >= 7.547) & (z <= 15.047) & (xyz[:, 0] * side > 0)
        e = np.column_stack([tri.ravel(), np.roll(tri, 1, axis=1).ravel()])
        e = np.unique(np.sort(e[g[e].all(1) & (z[e].max(1) > 9.037)], axis=1), axis=0)
        ids, ix = np.unique(e, return_inverse=True)
        c = tc.skin(bv[ids])
        c0 = tc.posed(c, start[:, :65]).transpose(1, 0, 2)
        u = bv[ids]
        bw = np.einsum(
            "vjkq,vk,vj->vq", w[u["joints"]], np.c_[u["position"], np.ones(len(u))], u["weights"]
        )
        aa, bb = ix.reshape(-1, 2).T
        rest = np.linalg.norm(xyz[e[:, 0]] - xyz[e[:, 1]], axis=1)
        seams.append(
            ((c0[:, aa] - c0[:, bb]) / rest[None, :, None], (bw[aa] - bw[bb])[:, :cols] / rest[:, None])
        )
    x = np.zeros(n * cols * 3)

    def deform(x):
        d = x.reshape(n, cols, 3)
        out = start.copy()
        out[:, :65] = start[:, :65] + np.einsum("jkq,fqi->fjik", w[:65, :, :cols], d, optimize=True)
        return out

    detect = _sleeve_detector(b, src, start, frames)
    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    for step in range(26):
        m = deform(x)
        h = detect(m)
        jac = b.jac(h)
        on = np.max(abs(jac[:, 0, :]), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = sc._Rows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]
        if not step:
            np.minimum.at(base_gap, (f, p), gap - 0.002)
        margin = base_gap[f, p]
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        for matched in holds:
            keep = np.flatnonzero(matched[p] & (frames[f] >= 187) & (frames[f] <= 296))
            ids = keep[gap[keep].argsort()]
            keys = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[keys], jac[keys], -h["n"][keys], gap[keys] - 0.82, 0.45)
            loss.add(f[keys], jac[keys], h["n"][keys], 0.2 - gap[keys], 13.0)
        d = x.reshape(n, cols, 3)
        for k, (c, cols0, goal, lo) in enumerate(groups):
            z = tc.posed(c, m[:, :65])[:, :, 2]
            pick = z.argmin(0)
            low = z[pick, t]

            j0 = np.zeros((n, 2, tc.N))
            j0[:, 0] = b.weight[cols0[pick]]
            loss.add(t, j0, np.array([[0, 0, 1]]), goal - low, 21.0)
            rows.add(t, j0, np.array([[0, 0, 1]]), -2.38 - low, 2.0)
            active = weight > 0.9
            rows.add(
                t[active],
                j0[active],
                np.array([[0, 0, -1]]),
                low[active] - (goal[active] + 0.88),
                (0.42 if step < 16 else 0.12),
            )
            sign = (1, -1)[k]
            hip = m[:, 55 + 5 * k] @ [sign * 11.43, -36.3, 94.12, 1]
            knee = m[:, 56 + 5 * k] @ [sign * 11.43, -41.45, 51.2368, 1]
            foot = m[:, 57 + 5 * k] @ [sign * 11.43, -41.45, 5.64683, 1]
            unit = np.zeros((n, 2, tc.N))
            unit[:, 0, k] = 1
            unit[:, 0, k + 2] = -1
            offset = d[:, k] - d[:, k + 2]
            norm = np.maximum(0.0001, np.linalg.norm(offset, axis=1))
            rows.add(t, unit, -offset / norm[:, None], norm - 12.0, (0.15 if step < 15 else 0.02))
            for segment, start2, end, length in [(knee - hip, None, k, 56), (foot - knee, k, 8 + k, 62)]:
                basis = np.zeros((n, 2, tc.N))
                basis[:, 0, end] = 1
                if start2 is not None:
                    basis[:, 0, start2] = -1
                r = np.linalg.norm(segment, axis=1)
                rows.add(t, basis, -segment / r[:, None], r - length, (0.4 if step < 15 else 0.05))
                rows.add(t, basis, segment / r[:, None], 33 - r, 1.25)
                loss.add(t, basis, segment / r[:, None], 45.0 - r, 1.2)
            s0, s1 = seams[k]
            edges = s0 + s1 @ d
            r = np.linalg.norm(edges, axis=-1)
            a0, b0 = np.where(r > 1.51)
            norms = np.zeros((len(a0), 2, tc.N))
            norms[:, 0, :cols] = s1[b0]
            rows.add(a0, norms, -edges[a0, b0] / r[a0, b0, None], r[a0, b0] - 1.59, 8.0)
            # Bound changes to the original joint thickness.
            for col, limit in [(k + 4, 2.6), (k + 6, 2.6), (k + 10, 2.5)]:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 2, tc.N))
                unit[:, 0, col] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, (0.7 if step < 15 else 0.12))
        if step >= 18 and np.max(margin - gap) < 0.02:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step - 4))) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(1, (4 if step < 13 else (1.7 if step < 18 else 0.68)) / np.maximum(0.01, size)),
            cols * 3,
        )
    out = src.copy()
    out[frames] = m
    return _mount_sole(out, wardrobe)


def _mount_sole(out, wardrobe):
    # Roll the instep down as the weight transfers, before the feet lift.
    out = out.copy()
    f = np.arange(268, 286)
    w = tc.ease(f, 268, 276) * tc.ease(f, 285, 279)
    p = out[f, 57] @ [11.43051, -41.45003, 5.64683, 1]
    toe = out[f, 57] @ [14.31, -35.87, -1.26, 1]
    axis = np.cross(toe - p, [0, 0, -1])
    axis /= np.linalg.norm(axis, axis=1)[:, None]
    r = Rotation.from_rotvec(axis * (0.138 * w)[:, None]).as_matrix()
    v = out[f, 57:59].copy()
    v[:, :, :, 3] -= p[:, None]
    v = r[:, None] @ v
    v[:, :, :, 3] += p[:, None]
    out[f, 57:59] = v
    out[f] = _ankles(out[f], "straight-armlock-mount", wardrobe)
    return out


def settle_mount_heel(src, wardrobe):
    # The ball of the foot stays planted while the heel rolls down.
    t = np.arange(len(src))
    w = tc.ease(t, 120, 125) * tc.ease(t, 134, 130)
    out = src.copy()
    d = np.zeros((len(src), 2, 13, 3))
    d[:, 0, 12, 2] = -0.83 * w
    out = tc.deform(src, d)
    joint = 62
    p = out[:, joint] @ [-11.43, -41.45, 5.647, 1]
    toe = out[:, joint] @ [-11.43, -24.0, -2.0, 1]
    axis = tc.unit(np.cross(toe - p, [0.0, 0.0, 1.0]))
    rot = Rotation.from_rotvec(axis * (0.055 * w)[:, None]).as_matrix()
    v = out[:, 62:64].astype(float)
    v[:, :, :, 3] -= p[:, None]
    v = rot[:, None] @ v
    v[:, :, :, 3] += p[:, None]
    out[121:134, 62:64] = v[121:134]
    out[121:134] = _ankles(out[121:134], "straight-armlock-mount", wardrobe)
    return out


def fit_mount_cross(paired, src, ref, wardrobe):
    """Fit the mounted armbar pass and release against the unmodified FBX tail."""
    # The Maya retarget smoothed the last part of the pass. Use the two
    # original RotoEdge shin, foot and toe tracks mapped onto this rig.
    # Local skinning matrices are in Unreal centimetres, starting at frame 307.
    tail = json.loads(Path(__file__).with_name("mount_crossover.json").read_text())
    ref = ref.copy()
    for joint, matrices in tail.items():
        ref[307:, int(joint)] = np.asarray(matrices, dtype=ref.dtype).reshape(14, 3, 4)
    frames = np.arange(281, 321)
    n = len(frames)
    start = src[frames]
    # Restore the delivered roll and toe direction about each ankle.
    foot_mix = tc.ease(frames, 302, 310)
    for k, sign in enumerate([1, -1]):
        bone = 57 + 5 * k
        anchor = np.array([sign * 11.43051, -41.45003, 5.64683, 1])
        delta = start[:, bone] @ anchor - ref[frames, bone] @ anchor
        lifted = ref[frames, bone : bone + 2]
        lifted[:, :, :, 3] += delta[:, None, :]
        start[:, bone : bone + 2] += foot_mix[:, None, None, None] * (lifted - start[:, bone : bone + 2])
    t = np.arange(n)
    cols = 13
    b, w, v, i, j = _contacts(paired, cols)
    holds = [
        np.isin(i, _groups(b, a)) & np.isin(j, _groups(b, z))
        for a, z in [
            ("ALshin", "ARshin"),
            ("ARshin", "Bchest"),
            ("ALshin", "ARfoot"),
            ("ALshin", "Bhead"),
            ("ALfoot", "ARshin"),
        ]
    ]
    b.margins[holds[0] | holds[1] | holds[2] | holds[3] | holds[4]] = 12.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.2
    # Match both the heel and whole-foot envelopes and aim for the vendor ankle path.
    groups = []
    weight = tc.ease(frames, 281, 290)
    bv, tri = tc.mesh(wardrobe, "body")
    centre = bv["position"][tri].mean(axis=1)
    for k, sign in enumerate((1, -1)):
        ids = np.unique(tri[(sign * centre[:, 0] > 0) & (centre[:, 2] < 9) & (centre[:, 1] < -38)])
        cells = bv[ids]
        bw = np.einsum(
            "vjkq,vk,vj->vq",
            w[cells["joints"]],
            np.c_[cells["position"], np.ones(len(cells))],
            cells["weights"],
        )
        c = tc.skin(cells)
        rawz = tc.posed(c, ref[frames, :65])[:, :, 2].min(0)
        lo = tc.posed(c, start[:, :65])[:, :, 2].min(0)
        goal = lo + weight * (rawz - lo)
        cols0 = np.r_[b.offsets[b.idx["body"][6 * k]] : b.offsets[b.idx["body"][6 * k + 5] + 1]]
        full = tc.skin(v[cols0])
        floor = tc.posed(full, ref[frames, :65])[:, :, 2].min(0)
        now = tc.posed(full, start[:, :65])[:, :, 2].min(0)
        floor = now + weight * (floor - now)
        if k == 0:
            floor[-1] = max(floor[-1], 3.09)
        groups.append((c, bw, goal, full, b.weight[cols0], floor))
    link = sparse.kron(sparse.eye(n), sparse.eye(tc.D, cols * 3), format="csc")
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([1.0, 1.0, 2.0, 2.0, 60, 60, 60, 60, 1.0, 1.0, 60.0, 60.0, 48.0], 3))

    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            reg += 20 * np.outer(a, a)
    fade = 1 - weight
    cost = sparse.kron(eye, reg) + sparse.kron(
        18 * vel.T @ vel + 175 * acc.T @ acc + sparse.diags(600 * fade**3), sparse.eye(cols * 3)
    )
    seams = []
    for k, side in enumerate([1, -1]):
        bv, tri = tc.mesh(wardrobe, "body")
        xyz = bv["position"].astype(float)
        z = xyz[:, 2]
        g = (z >= 7.547) & (z <= 15.047) & (xyz[:, 0] * side > 0)
        e = np.column_stack([tri.ravel(), np.roll(tri, 1, axis=1).ravel()])
        e = np.unique(np.sort(e[g[e].all(1) & (z[e].max(1) > 9.037)], axis=1), axis=0)
        ids, ix = np.unique(e, return_inverse=True)
        c = tc.skin(bv[ids])
        c0 = tc.posed(c, start[:, :65]).transpose(1, 0, 2)
        u = bv[ids]
        bw = np.einsum(
            "vjkq,vk,vj->vq", w[u["joints"]], np.c_[u["position"], np.ones(len(u))], u["weights"]
        )
        aa, bb = ix.reshape(-1, 2).T
        rest = np.linalg.norm(xyz[e[:, 0]] - xyz[e[:, 1]], axis=1)
        seams.append(
            ((c0[:, aa] - c0[:, bb]) / rest[None, :, None], (bw[aa] - bw[bb])[:, :cols] / rest[:, None])
        )
    depths = []
    pv, _ = tc.mesh(wardrobe, "pants")
    for k, sign in enumerate((1, -1)):
        for z, joint, minimum in ((32, 56 + 5 * k, 14.0), (59, 55 + 5 * k, 17.0), (73, 55 + 5 * k, 19.0)):
            px = pv["position"]
            u = pv[(px[:, 0] * sign > 0) & (px[:, 2] >= z) & (px[:, 2] < z + 4)]
            bw = np.einsum(
                "vjkq,vk,vj->vq", w[u["joints"]], np.c_[u["position"], np.ones(len(u))], u["weights"]
            )
            depths.append((joint, tc.skin(u), bw, minimum + 0.045))
    x = np.zeros(n * cols * 3)

    def deform(x):
        d = x.reshape(n, cols, 3)
        out = start.copy()
        out[:, :65] = start[:, :65] + np.einsum("jkq,fqi->fjik", w[:65, :, :cols], d, optimize=True)
        return out

    detect = _sleeve_detector(b, src, start, frames)
    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    for step in range(26):
        m = deform(x)
        h = detect(m)
        jac = b.jac(h)
        on = np.max(abs(jac[:, 0, :]), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = sc._Rows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]
        if not step:
            np.minimum.at(base_gap, (f, p), np.where(frames[f] <= 302, gap - 0.002, 0.12))
        margin = base_gap[f, p]
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        # The right foot clears the opposite shin as the left one passes underneath.
        for matched, l, r0 in (
            (holds[0], 307, 313),
            (holds[1], 281, 303),
            (holds[3], 281, 300),
            (holds[4], 309, 311),
        ):
            keep = np.flatnonzero(matched[p] & (frames[f] >= l) & (frames[f] <= r0))
            ids = keep[gap[keep].argsort()]
            keys = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[keys], jac[keys], -h["n"][keys], gap[keys] - 0.48, 0.55)
            loss.add(f[keys], jac[keys], h["n"][keys], 0.2 - gap[keys], 12.0)
        d = x.reshape(n, cols, 3)
        for joint, skin, wt, minimum in depths:
            v3 = tc.posed(skin, m[:, :65]).transpose(1, 0, 2)
            direction = m[:, joint, :, 1].astype(float)
            direction /= np.linalg.norm(direction, axis=1)[:, None]
            project = np.sum(v3 * direction[:, None], axis=2)
            basis = np.zeros((n, 2, tc.N))
            basis[:, 0] = wt[project.argmax(1)] - wt[project.argmin(1)]
            rows.add(t, basis, direction, minimum - np.ptp(project, axis=1), 3.0)
        base0 = np.array([11.43051, -41.45003, 5.64683, 1])
        base1 = np.array([-11.43051, -41.45003, 5.64683, 1])
        sep = lambda a: a[:, 57] @ base0 - a[:, 62] @ base1
        desired = sep(start) + weight[:, None] * (sep(ref[frames]) - sep(start))
        unit = np.zeros((n, 2, tc.N))
        unit[:, 0, 8] = 1
        unit[:, 0, 9] = -1
        for a in range(3):
            loss.add(t, unit, np.eye(3)[a : a + 1], (desired - sep(m))[:, a], 13.0)
        # On the way under, the left ankle passes behind the right one.
        axis = m[:, 55] @ [11.43, -36.31, 94.12, 1] - m[:, 60] @ [-11.43, -36.31, 94.12, 1]
        axis[:, 2] = 0
        axis /= np.linalg.norm(axis, axis=1)[:, None]
        lat = (axis * sep(m)).sum(1)
        for f0, x0 in [(310, 8.0), (311, 3.7), (312, -0.5), (313, -4.1)]:
            I = frames == f0
            loss.add(t[I], unit[I], axis[I], x0 - lat[I], 8.0)
        I = frames == 312
        rows.add(t[I], unit[I], -axis[I], lat[I] + 0.26, 1.0)
        dist = np.linalg.norm(sep(m), axis=1)
        for f0, minimum in [(310, 17.75), (311, 18.15), (312, 19.5)]:
            I = frames == f0
            rows.add(t[I], unit[I], sep(m)[I] / dist[I, None], minimum - dist[I], 1.0)
        for k, (c, bw, goal, full, wfull, floor) in enumerate(groups):
            for skin, wt, tgt, stiff, limit in [(c, bw, goal, 35.0, 0.07), (full, wfull, floor, 11.0, 2.0)]:
                z = tc.posed(skin, m[:, :65])[:, :, 2]
                pick = z.argmin(0)
                low = z[pick, t]
                j0 = np.zeros((n, 2, tc.N))
                j0[:, 0] = wt[pick]
                loss.add(t, j0, np.array([[0, 0, 1]]), tgt - low, stiff)
                for sign in (1, -1):
                    rows.add(t, j0, np.array([[0, 0, sign]]), sign * (tgt - low) - limit, 1.6)
                if k == 0:
                    rows.add(t[-1:], j0[-1:], np.array([[0, 0, 1]]), 3.07 - low[-1:], 4.0)
            sign = (1, -1)[k]
            for joint, co, key, strength in [
                (57 + k * 5, [sign * 11.43051, -41.45003, 5.64683, 1], 8 + k, 9.0),
                (56 + k * 5, [sign * 11.43051, -36.31, 51.2368, 1], k, 2.5),
            ]:
                target = (ref[frames, joint] @ co - start[:, joint] @ co) * weight[:, None]
                ctl = np.zeros((n, 2, tc.N))
                ctl[:, 0, key] = 1
                for axis in range(3):
                    loss.add(
                        t, ctl, np.eye(3)[axis : axis + 1], target[:, axis] - d[:, key, axis], strength
                    )

            hip = m[:, 55 + 5 * k] @ [sign * 11.43, -36.3, 94.12, 1]
            knee = m[:, 56 + 5 * k] @ [sign * 11.43, -36.31, 51.2368, 1]
            foot = m[:, 57 + 5 * k] @ [sign * 11.43, -41.45, 5.64683, 1]
            unit = np.zeros((n, 2, tc.N))
            unit[:, 0, k] = 1
            unit[:, 0, k + 2] = -1
            offset = d[:, k] - d[:, k + 2]
            norm = np.maximum(0.0001, np.linalg.norm(offset, axis=1))
            rows.add(t, unit, -offset / norm[:, None], norm - 12.0, (0.15 if step < 15 else 0.02))
            for segment, start2, end, length in [(knee - hip, None, k, 56), (foot - knee, k, 8 + k, 62)]:
                basis = np.zeros((n, 2, tc.N))
                basis[:, 0, end] = 1
                if start2 is not None:
                    basis[:, 0, start2] = -1
                r = np.linalg.norm(segment, axis=1)
                rows.add(t, basis, -segment / r[:, None], r - length, (0.4 if step < 15 else 0.05))
                rows.add(t, basis, segment / r[:, None], 33 - r, 1.25)
                loss.add(t, basis, segment / r[:, None], 45.0 - r, 1.2)
            s0, s1 = seams[k]
            edges = s0 + s1 @ d
            r = np.linalg.norm(edges, axis=-1)
            a0, b0 = np.where(r > 1.51)
            norms = np.zeros((len(a0), 2, tc.N))
            norms[:, 0, :cols] = s1[b0]
            rows.add(a0, norms, -edges[a0, b0] / r[a0, b0, None], r[a0, b0] - 1.59, 8.0)
            # Bound changes to the original joint thickness.
            for col, limit in [(k + 4, 2.6), (k + 6, 2.6), (k + 10, 2.5)]:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 2, tc.N))
                unit[:, 0, col] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, (0.7 if step < 15 else 0.12))

        if step >= 17 and np.max(margin - gap) < 0.02:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step))) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(1, (3.5 if step < 10 else (0.8 if step < 14 else 0.22)) / np.maximum(0.01, size)),
            cols * 3,
        )
    out = src.copy()
    out[frames] = m
    return out
