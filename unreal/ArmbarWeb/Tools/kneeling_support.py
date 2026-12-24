"""Fit the supporting leg while the partner turns beneath it."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from scipy import sparse
from technique_holds import _groups


def ground_support(
    paired,
    src,
    slug,
    actor,
    windows,
    holds=(),
    height=0.0,
    fade=7,
    pressure=0.15,
    gain=30.0,
    shape=2.4,
    foot=None,
    paired_heel=False,
):
    # Fish Hook lets the trapped shin give sideways as the heel rolls.
    if paired_heel:
        assert actor == 0 and foot == 0 and slug == "elbow-escape-fish-hook"
    first = max(0, min(a for _, a, z in windows) - fade)
    last = min(len(src), max(z for _, a, z in windows) + fade + 1)
    start = src[first:last]
    n = len(start)
    t = np.arange(n)
    time = t + first
    r = slice(65 * actor, 65 * actor + 65)
    b = sc._sections(paired.b, slug, legs=True)
    w = np.zeros((134, 4, tc.N))
    for k, sign in enumerate([1, -1]):
        root, *bend, tip = tc.LEGS[k]
        w[root, 2, 2 + k] = -1 / (94.12 - 51.2368)
        w[root, 3, 2 + k] = -94.12 * w[root, 2, 2 + k]
        w[bend, 3, k] = 1
        hinge = 9.047 if paired_heel else 5.64683
        w[tip, 2, k] = 1 / (51.2368 - hinge)
        w[tip, 3, k] = -hinge * w[tip, 2, k]
        # Let the loaded side of the shin clear the shoulder and the belt.
        w[tip, 0, 4 + k] = 0.1
        w[tip, 3, 4 + k] = -0.1 * sign * 11.43051
        w[tip, 1, 6 + k] = 0.1
        w[tip, 3, 6 + k] = 0.1 * 41.45003
        w[tip, 2, 8 + k] = -1 / (51.2368 - hinge)
        w[tip, 3, 8 + k] = 51.2368 / (51.2368 - hinge)

        w[tip + 1 : tip + 3, 3, 8 + k] = 1
    cols = 14 if paired_heel else 10
    v = b.v[: b.nv]
    b.weight = np.einsum(
        "vjkq,vk,vj->vq", w[v["joints"]], np.c_[v["position"], np.ones(len(v))], v["weights"]
    )
    leg = np.r_[b.idx["body"][:12], b.idx["leg"], b.idx["coat"][:7]]
    targets = np.r_[leg, leg + b.count] if paired_heel else leg + b.count * actor
    mask = np.isin(b.pairs, targets).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    i, j = b.pairs.T
    nearby = []
    for limb, other, a, z in holds:
        l = _groups(b, limb)
        o = _groups(b, other)
        act = (np.isin(i, l) & np.isin(j, o)) | (np.isin(i, o) & np.isin(j, l))
        b.margins[act] = 9.0
        nearby.append((act, a, z))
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
        if foot == k:
            sole = (
                (v["position"][:, 2] < 9) & (v["position"][:, 1] < -38)
                if paired_heel
                else v["position"][:, 2] < 12
            )
            cols0 = np.flatnonzero((v["position"][:, 0] * sign > 0) & sole)
            c = tc.skin(v[cols0])
        lo = tc.posed(c, start[:, r])[:, :, 2].min(0)
        weight = np.zeros(n)
        for side, a, z in windows:
            if side == k:
                weight = np.maximum(weight, tc.ease(time, a - fade, a) * tc.ease(time, z + fade, z))
        goal = lo + weight * np.minimum(height - lo, 0)
        groups.append((c, cols0, goal, weight))
    sel = (
        np.r_[np.arange(10), tc.N + np.array([1, 5, 7, 9])]
        if paired_heel
        else actor * tc.N + np.arange(cols)
    )
    link = sparse.kron(sparse.eye(n), np.kron(np.eye(tc.N * 2)[:, sel], np.eye(3)), format="csc")
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    weights = (
        [3.0, 3.0, 5.0, 5.0, 22, 22, 22, 22, 15, 15, 5.0, 22, 22, 5.0]
        if paired_heel
        else [1.0, 1.0, 2.0, 2.0, 16, 16, 16, 16, 15, 15]
    )
    reg = np.diag(np.repeat(weights, 3))
    reg[24, 24] = reg[25, 25] = reg[27, 27] = reg[28, 28] = 600
    if foot is not None:
        reg[26 + foot * 3, 26 + foot * 3] = 1.0
        reg[24 + foot * 3, 24 + foot * 3] = reg[25 + foot * 3, 25 + foot * 3] = 4.0
    if paired_heel:
        reg[32, 32] = reg[41, 41] = 500
    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            reg += 4 * np.outer(a, a)
    endfade = 1 - np.maximum(groups[0][3], groups[1][3])
    cost = sparse.kron(eye, reg) + sparse.kron(
        18 * vel.T @ vel + 175 * acc.T @ acc + sparse.diags(10000 * endfade**5), sparse.eye(cols * 3)
    )
    x = np.zeros(n * cols * 3)

    def deform(x):
        d = x.reshape(n, cols, 3)
        out = start.copy()
        out[:, r] = start[:, r] + np.einsum("jkq,fqi->fjik", w[:65, :, :10], d[:, :10], optimize=True)
        if paired_heel:
            out[:, 65:130] = start[:, 65:130] + np.einsum(
                "jkq,fqi->fjik", w[:65, :, [1, 5, 7, 9]], d[:, 10:], optimize=True
            )
        return out

    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    for step in range(18 if paired_heel else 16):
        m = deform(x)
        h = b.detect(m, refine=4)
        if step >= 4 or step == 0:
            dr = tc.draped(b, m, slug, first)
            h = np.concatenate((h[raw[h["pair"]]], dr))
        jac = b.jac(h)
        active = jac.reshape(len(h), -1)[:, sel] if paired_heel else jac[:, actor, :]
        on = np.max(abs(active), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = sc._Rows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]
        if not step:
            np.minimum.at(base_gap, (f, p), gap - 0.002)
        margin = base_gap[f, p]
        if paired_heel:
            margin = np.where(b.kinds[p] == "pair", np.maximum(0.095, margin), margin)
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        for on, a, z in nearby:
            keep = np.flatnonzero(on[p] & (time[f] >= a) & (time[f] <= z))
            ids = keep[gap[keep].argsort()]
            keys = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[keys], jac[keys], -h["n"][keys], gap[keys] - (0.43 if paired_heel else 0.76), 0.35)
            loss.add(f[keys], jac[keys], h["n"][keys], 0.18 - gap[keys], 9.0)
        d = x.reshape(n, cols, 3)
        for k, (c, cols0, goal, weight) in enumerate(groups):
            z = tc.posed(c, m[:, r])[:, :, 2]
            pick = z.argmin(0)
            low = z[pick, t]

            j0 = np.zeros((n, 2, tc.N))
            j0[:, actor] = b.weight[cols0[pick]]
            loss.add(t, j0, np.array([[0, 0, 1]]), goal - low, gain)
            rows.add(t, j0, np.array([[0, 0, 1]]), -2.38 - low, 2.0)
            active = weight >= 1
            rows.add(
                t[active], j0[active], np.array([[0, 0, -1]]), low[active] - (goal[active] + 0.23), pressure
            )
            normal = np.zeros((n, 2, tc.N))
            normal[:, actor, k + 8] = 1
            for sign, cap in [(-1, 1.18), (1, 20.0 if foot == k else 0.04)]:
                rows.add(t, normal, np.array([[0, 0, sign]]), -cap - d[:, k + 8, 2] * sign, 1.0)
            # Bound changes to the original joint thickness.
            bounds = [(k + 4, shape), (k + 6, shape)]
            if paired_heel:
                bounds.extend([(k, 4.0), (k + 2, 4.0), (k + 8, 7.0)])

            for col, limit in bounds:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 2, tc.N))
                unit[:, actor, col] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, 1.0)

        if paired_heel:
            # Limit shin length, and keep the partner’s hooked leg at the original height.
            knee = np.array([11.43051, -36.31002, 51.23683, 1.0])
            ankle = np.array([11.43051, -41.45003, 5.64683, 1.0])
            vec = m[:, 57] @ ankle - m[:, 56] @ knee
            length = np.maximum(0.0001, np.linalg.norm(vec, axis=1))
            axis = vec / length[:, None]
            unit = np.zeros((n, 2, tc.N))
            unit[:, 0] = ankle @ w[57] - knee @ w[56]
            rows.add(t, unit, -axis, length - 54.7, 1.6)
            loss.add(t, unit, axis, 46 - length, 3.0)
            for col, limit in [(10, 3.0), (11, 1.3), (12, 1.3), (13, 4.0)]:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 2, tc.N))
                unit[:, 1, sel[col] - tc.N] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, 2.0)
                if col in (10, 13):
                    for sign in (-1, 1):
                        rows.add(t, unit, np.array([[0, 0, sign]]), -0.22 - sign * motion[:, 2], 2.0)
        if step >= 10 and np.max(margin - gap) < 0.02:
            break
        change = tc.advance(cost, x, rows, loss, min(11, step + 1)) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(np.minimum(1, 4 / np.maximum(0.01, size)), cols * 3)
    out = src.copy()
    out[first:last] = m
    if first:
        out[first] = src[first]
    if last < len(src):
        out[last - 1] = src[last - 1]
    return out
