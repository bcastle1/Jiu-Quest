"""Four-leg placement around the Fish Hook handoff, measured in Unreal cm."""

import subprocess

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from pack_armbar import ROOT
from scipy import sparse
from technique_holds import _groups


def sleeve_detector(b, slug, first, start):
    """Cache draped sleeves once per frame while only the legs are moving."""
    n = len(start)
    s0 = b.offsets[b.idx["s0"][0]]
    s1 = b.offsets[b.idx["s1"][-1] + 1]
    rest = b.v[s0:s1]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", tc.BEND, slug, str(len(rest)), str(first)],
        input=rest.tobytes() + start.tobytes(),
        cwd=ROOT.parents[1],
        stdout=subprocess.PIPE,
        check=True,
    )
    posed = np.frombuffer(run.stdout, "<f4").reshape(n, 2, len(rest), 3)
    shoulder = start[:, [1, 66]]
    bind = (posed - shoulder[:, :, None, :, 3]) @ np.linalg.inv(shoulder[:, :, :, :3]).transpose(0, 1, 3, 2)
    b.v = b.v.copy()
    panels = b.v.reshape(2, b.nv)[:, s0:s1]
    panels["joints"] = 0
    panels["weights"] = 0
    panels["joints"][:, :, 0] = [[1], [66]]
    panels["weights"][:, :, 0] = 1

    def detect(m):
        hits = []
        for f in range(n):
            panels["position"] = bind[f]
            h = b.detect(m[f : f + 1], refine=4)
            h["f"] = f
            hits.append(h)
        return np.concatenate(hits)

    return detect


def fit_segment(paired, src, ref, wardrobe, *, closing):
    """Fit knee and ankle targets over time with cloth, mat and partner constraints.

    The final pass solves the blue legs against the already crossed white legs.
    The extra frames on either side of the plant provide a fixed boundary for
    the velocity and acceleration penalties.
    """
    if closing:
        first, end, steps, pull, angle, balance = 203, 323, 25, 3.8, 0.5, 0.92
    else:
        first, end, steps, pull, angle, balance = 0, 111, 26, 3.8, 0.5, 0.92
    slug = "elbow-escape-fish-hook"
    frames = np.arange(first, end + 1)
    n = len(frames)
    t = np.arange(n)
    start = src[frames]
    b = sc._sections(paired.b, slug, legs=True)
    ids = np.r_[b.idx["leg"], b.idx["body"][:12], b.idx["coat"][:7]]
    mask = np.isin(b.pairs % b.count, ids).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    mat = b.kinds == "mat"
    b.margins[mat] = 0.35
    i, j = b.pairs.T
    locks = []
    for u, v, lo, hi, g in [
        ("ARfoot", "BRshin", 58, 75, 0.62),
        ("ALfoot", "BRshin", 106, 185, 0.66),
        ("ALshin", "Bwaist", 275, 323, 0.68),
        ("ARshin", "Bwaist", 275, 323, 0.68),
        ("ALfoot", "ARfoot", 275, 323, 0.36),
    ]:
        if hi < first or lo > end:
            continue
        keep = np.isin(i, _groups(b, u)) & np.isin(j, _groups(b, v))
        b.margins[keep] = 5.0
        locks.append((keep, lo, hi, g))
    detect = sleeve_detector(b, slug, first, start)
    w = tc.anchors()[:65].copy()
    w[:, :, :9] = 0
    # Independent knee and ankle displacement. Preserve lengths and local thickness.
    goal = np.zeros((n, 2, 4, 3))
    solids = []
    seams = []
    rings = []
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
        for actor in (0, 1):
            for j, pt, slot in [(shin, knee, kt), (shin + 1, ankle, kt + 1)]:
                goal[:, actor, slot] = (ref[frames, j + 65 * actor] - start[:, j + 65 * actor]) @ pt
        if closing:
            goal[:, 0, kt : kt + 2] = 0
        # The initial dressed palette raised the knees to clear the mat.
        # Bias the guides back towards the delivered kneeling pose.
        kz = ref[frames, 65 + shin, 2] @ knee
        goal[:, 1, kt, 2] -= (5.6 if not leg else 6.4) * tc.ease(kz, 18.0, 10.0)
        if not leg:
            goal[:, 0, kt, 2] -= 5.0 * tc.ease(ref[frames, shin, 2] @ knee, 18.0, 10.0)
        for part in (root, shin):
            solids.append((part, hip if part == root else knee, knee if part == root else ankle))
        for cloth, z0, j, minimum in [
            ("pants", 32, shin, 14.35),
            ("pants", 59, root, 17.12),
            ("pants", 73, root, 19.12),
        ]:
            v, _ = tc.mesh(wardrobe, cloth)
            x, y, z = v["position"].T
            a = v[(x * sign > 0) & (z >= z0) & (z < z0 + 4)]
            c = tc.skin(a)
            bands.append((j, c, c @ w.reshape(-1, tc.N), minimum))
        pos = v["position"]
        band = v[(pos[:, 0] * sign > 0) & (abs(pos[:, 2] - 51.2368) < 1.8)]
        c = tc.skin(band)
        r = np.linalg.norm(band["position"] - knee[:3], axis=1)
        rings.append(
            (
                c,
                c @ w.reshape(-1, tc.N) - knee @ w[shin],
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
    contour = []
    v, _ = tc.mesh(wardrobe, "pants")
    px, py, pz = v["position"].T
    for sign in [1, -1]:
        for center in (24, 34, 61):
            part = v[(px * sign > 0) & (abs(pz - center) < 1.55)]
            coeff = tc.skin(part)
            bw = coeff @ w.reshape(-1, tc.N)
            xyz = part["position"].astype(float)
            sigma = np.linalg.svd(xyz - xyz.mean(0), compute_uv=False)[1]
            contour.append((coeff, bw - bw.mean(0), sigma * 0.72))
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
                for a in [0, 1]:
                    basez = tc.posed(coeff, start[:, 65 * a : 65 * a + 65])[:, :, 2].min(0)
                    refz = tc.posed(coeff, ref[frames, 65 * a : 65 * a + 65])[:, :, 2].min(0)
                    limit0 = np.maximum(basez, np.minimum(basez + 0.35, np.maximum(refz, 0.0) + 1.85))
                    fr = np.flatnonzero((refz < 3.4) | (basez < 2.5))
                    if len(fr):
                        floor.append((a, fr, coeff, bw, limit0))
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    ease = tc.ease(frames, 110, 104) if not closing else tc.ease(frames, 203, 216)
    cols = np.r_[9:13, 0:6]
    extra = np.diag(np.repeat([1.0, 1.0, 1.0, 1.0, 1.5, 1.5, 18.0, 18.0, 18.0, 18.0] * 2, 3))
    cost = sparse.kron(
        (vel.T @ vel * 26 + acc.T @ acc * 210) + sparse.diags(1e6 * (1 - ease) ** 6),
        sparse.eye(60),
        format="csc",
    ) + sparse.kron(eye, extra)
    base_v = b.v[: b.nv].copy()
    base_v["joints"][base_v["joints"] >= 65] = 0
    b.weight = tc.skin(base_v) @ w.reshape(-1, tc.N)
    mask = np.r_[cols, tc.N + cols]
    link = sparse.kron(eye, np.kron(np.eye(2 * tc.N)[:, mask], np.eye(3)), format="csc")
    x = np.zeros(n * 60)
    if closing:
        link = link @ sparse.kron(eye, sparse.diags([0.0] * 30 + [1.0] * 30), format="csc")
    base = np.full((n, len(b.actions)), 0.14)
    base[:, mat] = -2.43
    contacts = []

    def J(actor, wt):
        a = np.zeros((len(wt), 2, tc.N))
        a[:, actor] = wt
        return a

    for step in range(steps):
        d = x.reshape(n, 2, 10, 3)
        m = start.copy()
        for a in [0, 1]:
            m[:, 65 * a : 65 * a + 65] += np.einsum("jkq,fqi->fjik", w[:, :, cols], d[:, a], optimize=True)
        h = detect(m)
        jac = b.jac(h)
        valid = np.abs(jac[:, :, cols]).max((1, 2)) > 1.0e-6
        h, jac = h[valid], jac[valid]
        f, p, gap = h["f"], h["pair"], h["gap"]
        if not step:
            np.minimum.at(base, (f, p), gap - 0.001)
            g = base.copy()
            if not closing:
                target = locks[0][0]
                g[:, target] = np.maximum(g[:, target], 0.21)
            g[:, mat] = np.maximum(g[:, mat], -2.59)
            for slots in (b.idx["leg"][:8], b.idx["leg"][13:21], b.idx["body"][:6], b.idx["body"][6:12]):
                for a in (0, 1):
                    sel = mat & np.isin(i, slots + a * b.count)
                    minimum = np.full(n, 100.0)
                    take = np.flatnonzero(sel[p])
                    np.minimum.at(minimum, f[take], gap[take])
                    contacts.append((sel, minimum))
        rows, loss = sc._Rows(link), sc._Rows(link)
        short = g[f, p] - gap
        sel = short > -0.9
        rows.add(f[sel], jac[sel], h["n"][sel], short[sel], 4.0)
        for filt, lo, hi, target in locks:
            take = np.flatnonzero(filt[p] & (frames[f] >= lo) & (frames[f] <= hi))
            ids = take[gap[take].argsort()]
            k = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[k], jac[k], -h["n"][k], gap[k] - target, 2.0)
            loss.add(f[k], jac[k], h["n"][k], 0.22 - gap[k], 10.0)
        for filt, goalz in contacts:
            take = np.flatnonzero(filt[p] & (goalz[f] < 0.3))
            ids = take[gap[take].argsort()]
            k = ids[np.unique(f[ids], return_index=True)[1]]
            rows.add(f[k], jac[k], -h["n"][k], gap[k] - goalz[f[k]] - 0.18, 2.0)
        for a, fr, coeff, bw, bound in floor:
            v = tc.posed(coeff, m[:, 65 * a : 65 * a + 65])[:, :, 2]
            bottom = v.argmin(0)
            rows.add(
                fr, J(a, bw[bottom[fr]]), np.array([[0.0, 0.0, -1.0]]), v[bottom[fr], fr] - bound[fr], 4.0
            )
        for a in [0, 1]:
            for slot in range(6):
                vector = d[:, a, 4 + slot]
                dist = np.maximum(np.linalg.norm(vector, axis=1), 0.001)
                ctrl = J(a, np.broadcast_to(np.eye(tc.N)[slot], (n, tc.N)))
                rows.add(t, ctrl, -vector / dist[:, None], dist - (6.0 if slot < 2 else 2.4), 1.4)
            region = m[:, 65 * a : 65 * a + 65]
            for slot in range(4):
                unit = J(a, np.broadcast_to(np.eye(tc.N)[9 + slot], (n, tc.N)))
                offset = d[:, a, slot]
                r = np.maximum(np.linalg.norm(offset, axis=1), 0.001)
                rows.add(t, unit, -offset / r[:, None], r - 23.0, 0.8)
                err = goal[:, a, slot] - offset
                for q in range(3):
                    target = err[:, q]
                    weight = pull * ease
                    loss.add(t, unit, np.eye(3)[q : q + 1], target, weight)
                if slot % 2 == 0:
                    other = J(a, np.broadcast_to(np.eye(tc.N)[10 + slot], (n, tc.N)))
                    diff = goal[:, a, slot + 1] - d[:, a, slot + 1]
                    for q in range(3):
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
            for coeff, bw, minWidth in contour:
                y = tc.posed(coeff, region).transpose(1, 0, 2)
                y -= y.mean(1, keepdims=True)
                # Smallest radial singular value of the trouser cross-section.
                eig, U = np.linalg.eigh(y.transpose(0, 2, 1) @ y)
                radial = U[:, :, 1]
                sigma = np.sqrt(np.maximum(0.001, eig[:, 1]))
                proj = np.einsum("fvi,fi->fv", y, radial) / sigma[:, None]
                rows.add(t, J(a, proj @ bw), radial, minWidth - sigma, 1.1)
            for part, origin, tip in solids:
                start0 = region[:, part] @ origin
                end0 = region[:, part] @ tip
                vec = end0 - start0
                dist = np.maximum(np.linalg.norm(vec, axis=1), 0.001)
                ww = (tip - origin) @ w[part]
                j = J(a, np.broadcast_to(ww, (n, tc.N)))
                rows.add(
                    t,
                    j,
                    vec / dist[:, None],
                    np.minimum(34.0, np.linalg.norm(start[:, part + 65 * a] @ (tip - origin), axis=1))
                    - dist,
                    1.25,
                )
                rows.add(
                    t,
                    j,
                    -vec / dist[:, None],
                    dist
                    - np.maximum(53.0, np.linalg.norm(start[:, part + 65 * a] @ (tip - origin), axis=1)),
                    1.25,
                )
                mat0 = region[:, part, :, :3].astype(float)
                axis = np.cross(mat0[:, :, 0], mat0[:, :, 1])
                volume = (axis * mat0[:, :, 2]).sum(1)
                ratio = np.linalg.det(start[:, part + 65 * a, :, :3])
                grad = J(a, np.broadcast_to(w[part, 2], (n, tc.N)))
                rows.add(t, grad, axis, np.minimum(ratio - 0.005, 0.65) - volume, 8.0)
                rows.add(t, grad, -axis, volume - np.maximum(ratio + 0.005, 1.22), 8.0)
            for j, c, bw, low in bands:
                axis = tc.unit(region[:, j, :, 1].astype(float))
                verts = tc.posed(c, region)
                coords = np.einsum("vfi,fi->vf", verts, axis)
                high, near = coords.argmax(0), coords.argmin(0)
                rows.add(t, J(a, bw[high] - bw[near]), axis, low - np.ptp(coords, axis=0), 3.0)
            for c, bw, j, pivot, r, ratio in rings:
                delta = tc.posed(c, region) - (region[:, j] @ pivot)[None]
                dist = np.linalg.norm(delta, axis=2)
                for direction, threshold in ((1, ratio), (-1, np.full_like(r, 1.239))):
                    violation = direction * (r[:, None] * threshold[:, None] - dist)
                    sel, fr = np.nonzero(violation > -0.2)
                    rows.add(
                        fr,
                        J(a, bw[sel]),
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
                    J(a, bw[sel]),
                    -delta[sel, fr] / np.maximum(0.01, dist[sel, fr, None]),
                    dist[sel, fr] - 1.585 * length[sel],
                    5.0,
                )
        if step + 1 == steps:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step - 4))) - x
        size = np.linalg.norm(change.reshape(n, 20, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(1, (1.85 if step < 11 else 0.88 if step < 17 else 0.36) / np.maximum(0.01, size)), 60
        )
    out = src.copy()
    if not closing:
        out[:end] = m[:-1]
    else:
        out[first + 1 :] = m[1:]
    return out
