"""Keep Fish Hook leg placement and pressure close to RotoEdge on dressed athletes."""

import subprocess

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from pack_armbar import ROOT
from scipy import sparse

_SLUG = "elbow-escape-fish-hook"
_CONTROLS = 15


def _controls(source, ref, frames, weight):
    """Map the two moving legs to a shared set of translation and roll controls."""
    start = source.copy()
    # Per frame, solve two knee translations, two thigh pivots, the
    # four calf basis corrections, both ankles, three foot roll controls
    # and two corrections for the fabric over the bent knees.
    w = np.zeros((134, 4, tc.D // 3))
    anchors = []
    for k, sign in enumerate([1, -1]):
        first, *bend, last = tc.LEGS[k]
        hip = np.array([sign * 11.43051, -36.3, 94.12, 1])
        knee = np.array([sign * 11.43051, -36.31, 51.2368, 1])
        ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1])
        toe = np.array([sign * 11.43051, -27.23005, -1.48317, 1])
        anchors.append((hip, knee, ankle, toe))
        if k == 0:
            # Restore the lead foot's delivered rotation around its current ankle.
            foot = slice(last + 1, last + 3)
            ref0 = ref[frames, foot].copy()
            ref0[:, :, :, 3] += (source[:, last + 1] @ ankle - ref[frames, last + 1] @ ankle)[:, None]
            blend = np.minimum(weight, tc.ease(frames, 110, 112))
            start[:, foot] += blend[:, None, None, None] * (ref0 - start[:, foot]) * 0.92
        w[first, 2, 2 + k] = -1 / (94.12 - 51.2368)
        w[first, 3, 2 + k] = -94.12 * w[first, 2, 2 + k]
        w[bend, 3, k] = 1
        w[bend, 3, 13 + k] = 1
        w[last, 2, k] = 1 / (51.2368 - 5.64683)
        w[last, 3, k] = -5.64683 * w[last, 2, k]
        w[last, 0, 4 + k] = 0.1
        w[last, 3, 4 + k] = -0.1 * sign * 11.43051
        w[last, 1, 6 + k] = 0.1
        w[last, 3, 6 + k] = 0.1 * 41.45003
        w[last, 2, 8 + k] = -1 / (51.2368 - 5.64683)
        w[last, 3, 8 + k] = 51.2368 / (51.2368 - 5.64683)
        w[last + 1 : last + 3, 3, 8 + k] = 1
        w[last + 1, 2, 10 + k] = 0.1
        w[last + 1, 3, 10 + k] = -0.564683
    w[57, 1, 12] = 0.1
    w[57, 3, 12] = 4.145003

    per_actor = np.zeros((2, 134, 4, tc.D // 3))
    for k in (0, 1):
        joints = np.r_[tc.LEGS[k], 57 + 5 * k, 58 + 5 * k]
        per_actor[k, joints] = w[joints]

    def basis(a, c):
        return np.einsum(
            "vjkq,vk,vj->vq", per_actor[a][c["joints"]], np.c_[c["position"], np.ones(len(c))], c["weights"]
        )

    return start, w, anchors, per_actor, basis


def _contact_geometry(paired, src, start, frames):
    """Restrict collision checks to moving panels, keeping the fitted sleeves."""
    from technique_holds import _groups

    b = sc._sections(paired.b, _SLUG, legs=True)
    leg = np.r_[
        b.idx["body"][:6],
        b.idx["leg"][:13],
        b.idx["coat"][:7],
        b.count + b.idx["body"][6:12],
        b.count + b.idx["leg"][13:],
        b.count + b.idx["coat"][:7],
    ]
    mask = np.isin(b.pairs, leg).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    i, j = b.pairs.T
    hook = np.isin(i, _groups(b, "ALfoot")) & np.isin(j, _groups(b, "BRshin"))
    contact = np.isin(i, _groups(b, "ALshin")) & np.isin(j, _groups(b, "BRshin"))
    away = np.isin(i, _groups(b, "ARfoot")) & np.isin(j, _groups(b, "BRshin"))
    b.margins[hook | away | contact] = 19.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.2

    # Cache the unchanged arms only. Every leg pass tests the bent sleeve.
    first = b.offsets[b.idx["s0"][0]]
    end = b.offsets[b.idx["s1"][-1] + 1]
    rest = b.v[first:end]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", tc.BEND, _SLUG, str(len(rest)), "100"],
        input=rest.tobytes() + src[100:211].tobytes(),
        cwd=ROOT.parents[1],
        stdout=subprocess.PIPE,
        check=True,
    )
    posed = np.frombuffer(run.stdout, "<f4").reshape(-1, 2, len(rest), 3)[frames - 100]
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

    return b, hook, contact, away, mat, detect


def _cloth_bands(wardrobe, start, ref, frames, basis, anchors):
    """Precompute cuff seams, pant depth, silhouette, and bend measurements."""
    n = len(frames)
    cols = _CONTROLS
    bv, tri = tc.mesh(wardrobe, "body")
    seams = []
    for k, side in enumerate((1, -1)):
        xyz = bv["position"].astype(float)
        z = xyz[:, 2]
        g = (z >= 7.547) & (z <= 15.047) & (xyz[:, 0] * side > 0)
        e = np.column_stack([tri.ravel(), np.roll(tri, 1, axis=1).ravel()])
        e = np.unique(np.sort(e[g[e].all(1) & (z[e].max(1) > 9.037)], axis=1), axis=0)
        ids, ix = np.unique(e, return_inverse=True)
        c = tc.skin(bv[ids])
        c0 = tc.posed(c, start[:, 65 * k : 65 * k + 65]).transpose(1, 0, 2)
        u = bv[ids]
        bw = basis(k, u)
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
            bw = basis(k, u)
            depths.append((k, joint, tc.skin(u), bw, minimum + 0.12))
    # Use the dressed knee and calf centreline as a second target.
    shells = []
    for k in range(2):
        for centre in (22.0, 33.0, 43.0, 51.0):
            cells = pv[
                (pv["position"][:, 0] * (1 - 2 * k) > 0) & (abs(pv["position"][:, 2] - centre) < 3.0)
            ]
            skin = tc.skin(cells)
            base = (
                tc.posed(skin, ref[frames, 65 * k : 65 * k + 65])
                - tc.posed(skin, start[:, 65 * k : 65 * k + 65])
            ).mean(axis=0)
            if k:
                base[:, 2] -= 1.5 + (centre - 5.64) / 45.59 * (6.2 - 4.1 * tc.ease(frames, 179, 189))
            else:
                base[:, 2] += 0.55
            shell = np.zeros((n, 1, tc.D // 3))
            shell[:, 0] = basis(k, cells).mean(axis=0)
            shells.append((shell, base))
    # Preserve both principal widths of the cross section through each calf.
    shape = []
    for k in range(2):
        for centre in (30.0, 40.0):
            cells = pv[
                (pv["position"][:, 0] * (1 - 2 * k) > 0) & (abs(pv["position"][:, 2] - centre) < 2.5)
            ]
            skin = tc.skin(cells)
            p0 = tc.posed(skin, start[:, 65 * k : 65 * k + 65]).transpose(1, 0, 2)
            wt = basis(k, cells)[:, :cols]
            rest = cells["position"].astype(float)
            s = np.linalg.svd(rest - rest.mean(0), compute_uv=False)
            shape.append((p0 - p0.mean(axis=1, keepdims=True), wt - wt.mean(0), s))
    rings = []
    for k, (_, knee, _, _) in enumerate(anchors):
        box = pv["position"]
        band = pv[(box[:, 0] * (1 - 2 * k) > 0) & (abs(box[:, 2] - 51.2368) < 1.8)]
        wt = basis(k, band)
        wt[:, k] -= 1
        wt[:, 13 + k] -= 1
        r = np.linalg.norm(band["position"] - knee[:3], axis=1)
        rings.append((tc.skin(band), wt, knee, r, np.where(band["position"][:, 1] > -32.81, 0.905, 0.575)))

    return seams, depths, shells, shape, rings


class _ContactRows(sc._Rows):
    """Keep each transformed lower leg and foot right-handed."""

    def __init__(self, link):
        super().__init__(link)
        self.det_rows = []

    def determinant(self, basis, xf, minimum):
        n = len(xf)
        cols = _CONTROLS
        t = np.arange(n)
        # Derivative of local volume along each control axis.
        c = np.cross(np.roll(xf, -1, axis=2), np.roll(xf, 1, axis=2), axis=1)
        jac = np.einsum("fij,jk->fki", c, basis[:3, :cols], optimize=True).reshape(n, cols * 3)
        self.det_rows.append(
            (
                sparse.csc_matrix(
                    (jac.ravel(), (np.repeat(t, cols * 3), np.arange(n * cols * 3))),
                    shape=(n, n * cols * 3),
                ),
                minimum - np.linalg.det(xf),
            )
        )

    def build(self, size):
        a, b = super().build(size)
        x, y = zip(*self.det_rows)
        return sparse.vstack([a, 8 * sparse.vstack(x)]).tocsc(), np.r_[b, 8 * np.concatenate(y)]


def fit_plant(paired, src, ref, wardrobe):
    """Match RotoEdge's paired knee and ankle tracks with dressed calves.

    src supplies the validated contact fit. ref is the floor-mapped
    delivery before any clothing separation. Only the left lead and
    right partner leg channels from transfer through release can move.
    """
    frames = np.arange(109, 209)
    n = len(frames)
    t = np.arange(n)
    source = src[frames]
    weight = tc.ease(frames, 109, 111) * tc.ease(frames, 208, 202)

    cols = _CONTROLS
    start, w, anchors, per_actor, basis = _controls(source, ref, frames, weight)
    b, hook, contact, away, mat, detect = _contact_geometry(paired, src, start, frames)
    v = paired.b.v[: b.nv]
    weights = np.vstack([basis(0, v), basis(1, v), np.zeros((1, tc.D // 3))])
    seams, depths, shells, shape, rings = _cloth_bands(wardrobe, start, ref, frames, basis, anchors)

    # Compare the lowest heel vertex against the same surface in the delivery.
    bv, tri = tc.mesh(wardrobe, "body")
    centre = bv["position"][tri].mean(axis=1)
    cells = bv[np.unique(tri[(centre[:, 0] > 0) & (centre[:, 2] < 9) & (centre[:, 1] < -38)])]
    bw = basis(0, cells)
    c = tc.skin(cells)
    rawz = tc.posed(c, ref[frames, :65])[:, :, 2].min(0)
    lo = tc.posed(c, source[:, :65])[:, :, 2].min(0)
    effect = tc.ease(frames, 107, 111) * tc.ease(frames, 210, 203)
    goal = lo + effect * (rawz - lo)
    height = (c, bw, goal)
    link = sparse.kron(sparse.eye(n), sparse.eye(tc.D, cols * 3), format="csc")
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(
        np.repeat([1.0, 1.0, 2.0, 2.0, 36, 36, 36, 36, 2.0, 1.0, 80.0, 80.0, 110.0, 16.0, 16.0], 3)
    )
    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            a += np.eye(cols * 3)[39 + k * 3 + d]
            reg += 0.9 * np.outer(a, a)
    fade = 1 - weight
    cost = sparse.kron(eye, reg) + sparse.kron(
        (50 * vel.T @ vel + 520 * acc.T @ acc) + sparse.diags(9.0e3 * fade**4), sparse.eye(cols * 3)
    )

    x = np.zeros(n * cols * 3)

    def deform(x):
        d = x.reshape(n, cols, 3)
        out = start.copy()
        for a in (0, 1):
            r = slice(a * 65, a * 65 + 65)
            out[:, r] = start[:, r] + np.einsum(
                "jkq,fqi->fjik", per_actor[a, :65, :, :cols], d, optimize=True
            )
        return out

    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    original = detect(source)
    np.minimum.at(base_gap, (original["f"], original["pair"]), original["gap"] - 0.002)

    for step in range(27):
        m = deform(x)
        h = detect(m)
        jac = np.zeros((len(h), 1, tc.D // 3))
        jac[:, 0] = weights[h["a"]] - weights[h["b"]]
        on = np.max(abs(jac[:, 0, :]), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = _ContactRows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]

        margin = base_gap[f, p]
        clearance = contact[p] & (frames[f] >= 204)
        margin[clearance] = np.maximum(margin[clearance], 1.54)
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        take = np.flatnonzero(hook[p] & (frames[f] >= 106) & (frames[f] <= 195))
        ids = take[gap[take].argsort()]
        keys = ids[np.unique(f[ids], return_index=True)[1]]
        rows.add(
            f[keys],
            jac[keys],
            -h["n"][keys],
            gap[keys] - 0.50 - 0.55 * tc.ease(frames[f[keys]], 185, 188),
            0.95,
        )
        loss.add(
            f[keys],
            jac[keys],
            h["n"][keys],
            0.25 + 0.15 * tc.ease(frames[f[keys]], 185, 188) - gap[keys],
            10.0,
        )
        # Keep pressure on the cuff until the slide off the shin.
        near = np.flatnonzero(contact[p] & (frames[f] >= 173) & (frames[f] <= 203))
        near = near[gap[near].argsort()]
        near = near[np.unique(f[near], return_index=True)[1]]
        rows.add(f[near], jac[near], -h["n"][near], gap[near] - 0.73, 0.5)
        ids = np.flatnonzero(away[p] & (frames[f] >= 112) & (frames[f] <= 118))
        rows.add(f[ids], jac[ids], h["n"][ids], 15.6 - gap[ids], 1.5)
        d = x.reshape(n, cols, 3)
        for p0, wt, rest in shape:
            u, s, v3 = np.linalg.svd(p0 + wt @ d, full_matrices=False)
            # Differentiate each principal width with respect to the
            # registered leg controls. Ease out at the end of the solve
            # so final corrections can clear cloth and foot surfaces.
            for axis, minimum in enumerate((0.95, 0.71)):
                jshape = np.zeros((n, 1, tc.D // 3))
                jshape[:, 0, :cols] = u[:, :, axis] @ wt
                goal = minimum * rest[axis] - s[:, axis]
                rows.add(
                    t,
                    jshape,
                    v3[:, axis],
                    goal,
                    0.29 * weight * np.clip((19 - step) / 7, 0.0, 1.0) * tc.ease(frames, 110, 114),
                )
                loss.add(
                    t,
                    jshape,
                    v3[:, axis],
                    (0.97 if axis == 0 else 0.76) * rest[axis] - s[:, axis],
                    0.88 * weight,
                )
                if not axis:
                    rows.add(t, jshape, -v3[:, axis], s[:, axis] - 1.14 * rest[axis], 0.20 * weight)
        for shell, base in shells:
            delta = base - shell[0, 0, :cols] @ d
            for axis in range(3):
                loss.add(t, shell, np.eye(3)[axis : axis + 1], delta[:, axis], 4.5 * weight)
        for role, joint, skin, wt, minimum in depths:
            r = slice(role * 65, role * 65 + 65)
            v3 = tc.posed(skin, m[:, r]).transpose(1, 0, 2)
            direction = m[:, joint + 65 * role, :, 1].astype(float)
            direction /= np.linalg.norm(direction, axis=1)[:, None]
            project = np.sum(v3 * direction[:, None], axis=2)
            j0 = np.zeros((n, 1, tc.D // 3))
            j0[:, 0] = wt[project.argmax(1)] - wt[project.argmin(1)]
            rows.add(t, j0, direction, minimum - np.ptp(project, axis=1), 3.0)
        c, bw, goal = height
        z = tc.posed(c, m[:, :65])[:, :, 2]
        pick = z.argmin(0)
        low = z[pick, t]
        j0 = np.zeros((n, 1, tc.D // 3))
        j0[:, 0] = bw[pick]
        loss.add(t, j0, np.array([[0, 0, 1]]), goal - low, 30.0 * effect)
        active = (frames >= 111) & (frames <= 203)
        for sign in (1, -1):
            rows.add(
                t[active], j0[active], np.array([[0, 0, sign]]), sign * (goal - low)[active] - 0.04, 4.0
            )
        for k, (hip0, kne, ank, toe) in enumerate(anchors):
            sh = m[:, 56 + 70 * k, :, :3].astype(float)
            rows.determinant(w[56 + 5 * k], sh, 0.345)
            rows.determinant(w[57 + 5 * k], m[:, 57 + 70 * k, :, :3].astype(float), 0.65)
            skin, wt, piv, r, ratio = rings[k]
            delta = tc.posed(skin, m[:, 65 * k : 65 * k + 65]) - (m[:, 65 * k + 28 + 24 * k] @ piv)[None]
            length = np.linalg.norm(delta, axis=2)
            for direction, threshold in ((1, ratio), (-1, np.full_like(r, 1.243))):
                violation = direction * (r[:, None] * threshold[:, None] - length)
                sel, fr = np.nonzero(violation > -0.28)
                J = np.zeros((len(fr), 1, tc.D // 3))
                J[:, 0] = wt[sel]
                rows.add(
                    fr,
                    J,
                    direction * delta[sel, fr] / np.maximum(0.01, length[sel, fr, None]),
                    violation[sel, fr],
                    4.0,
                )
            th = 55 + 70 * k
            hip = m[:, th] @ hip0
            knee = m[:, th + 1] @ kne
            foot = m[:, th + 2] @ ank
            for j, co, stiff in [
                (th + 2, ank, 62.0 if not k else 28.0),
                (th + 3, toe, 14.0 if not k else 4.0),
                (th + 1, kne, 32.0 if not k else 35.0),
            ]:
                ctl = np.zeros((n, 1, tc.D // 3))
                ctl[:, 0] = co @ w[j - 65 * k]
                target = ref[frames, j] @ co
                error = target - m[:, j] @ co
                for axis in range(3):
                    # Recover the recorded knee and planted ankle heights
                    # from the pre-contact take after the floor remap.
                    if not k and axis == 2 and j == 56:
                        error[:, axis] += 0.44
                    if not k and axis == 2 and j in (57, 58):
                        error[:, axis] += tc.ease(frames, 114, 123) * tc.ease(frames, 204, 202) * 0.69
                    p0 = 0.0 if (k and axis == 2) else 1.0
                    loss.add(t, ctl, np.eye(3)[axis : axis + 1], error[:, axis], stiff * p0 * weight)
                    if j in (57, 58) and axis != 2:
                        f0 = np.flatnonzero(frames == 110)
                        for sign in (1, -1):
                            rows.add(
                                f0,
                                ctl[f0],
                                sign * np.eye(3)[axis : axis + 1],
                                sign * error[f0, axis] - 0.66,
                                4.0,
                            )
                    if j == 57 and axis != 2:
                        for sign in (1, -1):
                            rows.add(
                                t[active],
                                ctl[active],
                                sign * np.eye(3)[axis : axis + 1],
                                sign * error[active, axis] - 0.055,
                                3.0,
                            )
            if k == 1:
                f0 = np.flatnonzero(frames == 110)
                direction = ref[frames, 126] @ kne - ref[frames, 127] @ ank
                lateral = np.stack([direction[:, 1], -direction[:, 0], np.zeros(n)], axis=1)
                lateral /= np.linalg.norm(lateral, axis=1)[:, None]
                v = m[:, 58] @ anchors[0][3]
                q = np.zeros((n, 1, tc.D // 3))
                q[:, 0] = anchors[0][3] @ w[58] - 0.73 * ank @ w[62] - 0.27 * kne @ w[61]
                rows.add(
                    f0,
                    q[f0],
                    lateral[f0],
                    0.55 - ((v - 0.73 * foot - 0.27 * knee) * lateral).sum(1)[f0],
                    3.0,
                )
                # Partner ankle remains planted at the scaled FBX height.
                # Ease the knee up as the trapped shin slides out.
                for ji, co, desired_z in (
                    (
                        th + 1,
                        kne,
                        2.35
                        + 1.0 * tc.ease(frames, 132, 124)
                        + 1.6 * tc.ease(frames, 112, 109)
                        + 4.5 * tc.ease(frames, 179, 188),
                    ),
                    (th + 2, ank, 6.61),
                ):
                    q1 = np.zeros((n, 1, tc.D // 3))
                    q1[:, 0] = co @ w[ji - 65]
                    r0 = (m[:, ji] @ co)[:, 2]
                    targ = (source[:, ji] @ co)[:, 2] * (1 - weight) + weight * desired_z
                    loss.add(t, q1, np.array([[0.0, 0.0, 1.0]]), targ - r0, 28.0)
                    rows.add(t, q1, np.array([[0.0, 0.0, -1.0]]), r0 - targ - 0.9, 0.15)
                q = np.zeros((n, 1, tc.D // 3))
                q[:, 0] = kne @ w[61] - ank @ w[62]
                error = ref[frames, 126] @ kne - ref[frames, 127] @ ank - (knee - foot)
                for axis in range(2):
                    loss.add(t, q, np.eye(3)[axis : axis + 1], error[:, axis], 5.0 * weight)
                for direction in [1, -1]:
                    lim = np.where((frames >= 114) & (frames <= 179), 1.05, 3.25)
                    rows.add(t, q, direction * lateral, direction * (lateral * error).sum(1) - lim, 3.0)
            unit = np.zeros((n, 1, tc.D // 3))
            unit[:, 0, k] = 1
            unit[:, 0, k + 2] = -1
            unit[:, 0, 13 + k] = 1
            offset = d[:, k] + d[:, 13 + k] - d[:, k + 2]
            norm = np.maximum(0.0001, np.linalg.norm(offset, axis=1))
            rows.add(t, unit, -offset / norm[:, None], norm - 6.0, 0.12)
            for segment, start2, end, length in [(knee - hip, None, k, 56), (foot - knee, k, 8 + k, 54.5)]:
                vec = np.zeros((n, 1, tc.D // 3))
                vec[:, 0, end] = 1
                if start2 is not None:
                    vec[:, 0, start2] = -1
                r = np.linalg.norm(segment, axis=1)
                rows.add(t, vec, -segment / r[:, None], r - length, (0.4 if step < 15 else 0.05))
                rows.add(t, vec, segment / r[:, None], 33 - r, 1.25)
                loss.add(t, vec, segment / r[:, None], 45.0 - r, 1.2)
            s0, s1 = seams[k]
            edges = s0 + s1 @ d
            r = np.linalg.norm(edges, axis=-1)
            a0, b0 = np.where(r > 1.51)
            norms = np.zeros((len(a0), 1, tc.D // 3))
            norms[:, 0, :cols] = s1[b0]
            rows.add(a0, norms, -edges[a0, b0] / r[a0, b0, None], r[a0, b0] - 1.59, 8.0)
            # Bound changes to the original joint thickness.
            for col, limit in [(k + 4, 4.1), (k + 6, 4.1), (k + 10, 2.5), (13 + k, 3.55)]:
                motion = d[:, col]
                length = np.maximum(0.0001, np.linalg.norm(motion, axis=1))
                unit = np.zeros((n, 1, tc.D // 3))
                unit[:, 0, col] = 1
                rows.add(t, unit, -motion / length[:, None], length - limit, (0.7 if step < 15 else 0.12))

        if step >= 22 and np.max(margin - gap) < 0.02:
            break
        if step == 26:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step - 2))) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(1, (2.5 if step < 9 else (0.8 if step < 14 else 0.38)) / np.maximum(0.01, size)),
            cols * 3,
        )
    out = src.copy()
    out[frames[1:-1]] = m[1:-1]
    return out
