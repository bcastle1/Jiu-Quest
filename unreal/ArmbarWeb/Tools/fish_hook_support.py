"""Lower-body fitting for the left hook in Elbow Escape with Fish Hook."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_contacts import mesh
from technique_holds import _groups


class _HookRows(sc._Rows):
    def build(self, size):
        a, b = super().build(size)
        if hasattr(self, "limits"):
            d, g = self.limits
            a = sparse.vstack((a, d), format="csc")
            b = np.r_[b, g]
        return a, b


def stabilize_fish(paired, src, ref, wardrobe):
    """Seat the heel while both knees and the receiving shin can still yield."""
    lo, hi = 111, 203
    margin, pressure, weight, max_steps = 0.14, 0.98, 20.0, 24
    scale, softness, turn, mspeed, rigid = 0.85, 1.75, 4.1, 1.15, 25.0
    hinge_z, centre, support, extra = 9.047, 0.1, 0.09, 1.4
    glide, reach, anchor, relax, early, speed, place = 0.25, 3.0, 18.0, 10, 1.6, 0.26, 0.17
    # The two gi layers require a horizontal offset from the bare rig.
    pose = (-7.8, -9.5)
    slug = "elbow-escape-fish-hook"
    first = lo - 12
    last = hi + 8
    start = src[first:last]
    n = len(start)
    t = np.arange(n)
    time = t + first
    fade = tc.ease(time, lo - 9, lo) * tc.ease(time, hi + 7, hi)
    b = sc._sections(paired.b, slug, legs=True)
    # Displacements for two knees and two ankles. The foot and toes turn
    # together at the ankle. Its diagonal flexion is linearized per step.
    w = np.zeros((134, 4, tc.N))
    for k, sign in enumerate([1, -1]):
        thigh, *bend, shin = tc.LEGS[k]
        w[bend, 3, 0] = 1
        hinge = hinge_z
        w[shin, 2, 0] = 1 / (51.2368 - hinge)
        w[shin, 3, 0] = -hinge * w[shin, 2, 0]
        w[shin, 2, 1] = -w[shin, 2, 0]
        w[shin, 3, 1] = 51.2368 * w[shin, 2, 0]
        for col, origin in [(0, sign * 11.43051), (1, -41.45003)]:
            w[shin, col, 2 + col] = 0.1
            w[shin, 3, 2 + col] = -0.1 * origin
        w[shin + 1 : shin + 3, 3, 1] = 1
        if k == 0:
            w[57, :, 4:8] = w[58, :, 8:12] = np.eye(4)

    # Activation is role-specific. Opposite legs and every upper-body
    # matrix stay fixed throughout the approach, transfer and release.
    def basis(v):
        return np.einsum(
            "vjkq,vk,vj->vq", w[v["joints"]], np.c_[v["position"], np.ones(len(v))], v["weights"]
        )

    b.weight = basis(b.v[: b.nv])
    ids = np.r_[
        b.idx["body"][:6], b.idx["leg"][:9], b.count + b.idx["body"][6:12], b.count + b.idx["leg"][13:22]
    ]
    mask = np.isin(b.pairs, ids).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    i, j = b.pairs.T
    hook = np.isin(i, _groups(b, "ALfoot")) & np.isin(j, _groups(b, "BRshin"))
    b.margins[hook] = 8.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.4
    known = ~b.panel.any(1) | mat | b.hand | b.panel.all(1)
    body, tris = tc.mesh(wardrobe, "body")
    p = body["position"].astype(float)
    avg = p[tris].mean(1)
    heel = body[np.unique(tris[(avg[:, 0] > 0) & (avg[:, 2] < 9) & (avg[:, 1] < -38)])]
    heelw = basis(heel)
    heelc = tc.skin(heel)
    initial = tc.posed(heelc, start[:, :65])[:, :, 2].min(0)
    raw = tc.posed(heelc, ref[first:last, :65])[:, :, 2].min(0)
    target = initial + fade * (np.maximum(0.05, raw) - initial - centre)
    pants, _ = tc.mesh(wardrobe, "pants")
    holes = []
    knee_rings = []
    calves = []
    for actor, sign in enumerate((1, -1)):
        e = np.column_stack([tris.ravel(), np.roll(tris, 1, axis=1).ravel()])
        ring = (p[:, 0] * sign > 0) & (p[:, 2] > 7.5469) & (p[:, 2] < 15.0471)
        e = np.unique(np.sort(e[ring[e].all(1) & (p[e, 2].max(1) > 9.037)], axis=1), axis=0)
        a, z = e.T
        edge = tc.skin(body[a]) - tc.skin(body[z])
        dist = np.linalg.norm(p[a] - p[z], axis=1)
        holes.append((edge, basis(body[a]) - basis(body[z]), dist))
        piv = np.array([sign * 11.4305, -36.31, 51.2368])
        pos = pants["position"]
        band = pants[(pos[:, 0] * sign > 0) & (abs(pos[:, 2] - 51.2368) < 1.8)]
        r = np.linalg.norm(band["position"] - piv, axis=1)
        weight0 = basis(band)
        weight0[:, 0] -= 1
        knee_rings.append(
            (
                tc.skin(band),
                np.r_[piv, 1.0],
                weight0,
                r,
                np.where(band["position"][:, 1] > -32.81, 0.905, 0.575),
            )
        )
        band = pants[(pos[:, 0] * sign > 0) & (pos[:, 2] >= 32) & (pos[:, 2] < 36)]
        calves.append((tc.skin(band), basis(band)))
    pivot = start[:, 57] @ [11.43, -41.45, 9.047, 1.0]
    centre = start[:, 57:59].astype(float)
    centre[:, :, :, 3] -= pivot[:, None]
    # Eight translation vectors and one rotation vector with a smooth frame clock. Angular units
    # represent centimetres at ten centimetres from the ankle centre.
    cols = 9
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([4.0, 2.0, 18.0, 18.0, 5.0, 4.0, 20.0, 20.0, rigid], 3))
    reg[14, 14] = reg[17, 17] = 100.0
    cost = sparse.kron(eye, reg) + sparse.kron(
        scale * (27 * vel.T @ vel + 165 * acc.T @ acc) + sparse.diags(1e5 * (1 - fade) ** 6),
        sparse.eye(cols * 3),
    )
    vmax = np.repeat([1.35, 1.7, 0.8, 0.8, 1.3, 1.75, 0.8, 0.8, 0.93], 3) * mspeed
    dv = sparse.kron(vel, sparse.eye(cols * 3), format="csc")
    da = sparse.kron(eye, np.eye(cols * 3)[-3:], format="csc")
    limits = sparse.vstack((dv * 0.3, -dv * 0.3, da * 0.5, -da * 0.5), format="csc")
    floor = np.r_[-np.tile(vmax * 0.3, (n - 1) * 2), -np.tile(np.array([4.0, 3.0, turn]) * 0.5, n * 2)]
    # Track the foot bone, penalising speed relative to the RotoEdge pose
    # through the plant and the release.
    point = np.array([11.43051, -41.45003, 5.64683, 1.0])
    bone = np.r_[point @ w[57], np.zeros(tc.N)]
    track_axis = sparse.kron(eye, sparse.kron(bone, np.eye(3)), format="csc")
    foot_vel = sparse.kron(vel, np.eye(3), format="csc")
    foot_acc = sparse.kron(acc, np.eye(3), format="csc")
    follow = tc.ease(time, 104, 112) * tc.ease(time, 194, 179)
    planted = tc.ease(time[1:], 111, 116) * tc.ease(time[1:], 185, 179)
    avel = sparse.diags(np.repeat(planted, 3)) @ foot_vel
    accel = sparse.diags(np.repeat(follow[1:-1], 3)) @ foot_acc
    origin = ref[first:last, 57] @ point
    rawgoal = origin.copy()
    rawgoal[:, :2] += np.asarray(pose)
    rawgoal[:, 2] += 1.1
    fixed = tc.ease(time, 107, 116) * tc.ease(time, 189, 179)
    load = tc.ease(time, 102, 109) * tc.ease(time, 126, 114)
    vcap = np.ones((n - 1, cols * 3))
    vcap[:, 3:6] += load[1:, None] * early
    vcap[:, :3] += load[1:, None] * early * 0.4
    floor[: 2 * dv.shape[0]] *= np.tile(vcap.ravel(), 2)
    x = np.zeros(n * cols * 3)
    aux = np.zeros((n, tc.D, cols * 3))
    aux[:, :12, :12] = np.eye(12)
    aux[:, tc.N * 3 : tc.N * 3 + 12, 12:24] = np.eye(12)

    def local(x):
        d = x.reshape(n, cols, 3)
        m = start.copy()
        for a, key in ((0, 0), (1, 1)):
            leg = 55 + 5 * key
            slots = np.r_[leg : leg + 5, 24 + 24 * key, 28 + 24 * key]
            m[:, 65 * a + slots] = start[:, 65 * a + slots] + np.einsum(
                "jkq,fqi->fjik", w[slots, :, :4], d[:, 4 * a : 4 * a + 4], optimize=True
            )
        angle = 0.1 * d[:, -1]
        basis0 = Rotation.from_rotvec(angle).as_matrix()[:, None] @ centre
        basis0[:, :, :, 3] += pivot[:, None] + d[:, None, 1]
        m[:, 57:59] = basis0
        for axis in range(3):
            diff = Rotation.from_rotvec(angle + np.eye(3)[axis] * 1.0e-6).as_matrix()[:, None] @ centre
            diff[:, :, :, 3] += pivot[:, None] + d[:, None, 1]
            aux[:, 12:36, 24 + axis] = 1.0e5 * (diff - basis0).transpose(0, 1, 3, 2).reshape(n, 24)
        row, a, b0 = np.nonzero(aux)
        link = sparse.csc_matrix(
            (aux[row, a, b0], (tc.D * row + a, cols * 3 * row + b0)), shape=(n * tc.D, n * cols * 3)
        )
        return m, d, link

    base_gap = np.full((n, len(b.actions)), 0.12)
    base_gap[:, mat] = -2.45
    for step in range(max_steps):
        m, d, link = local(x)
        h = b.detect(m, refine=4)
        if step == 0 or step >= 3:
            dr = tc.draped(b, m, slug, first)
            h = np.concatenate((h[known[h["pair"]]], dr))
        jac = np.zeros((len(h), 2, tc.N))
        for vert in ("a", "b"):
            valid = np.flatnonzero(h[vert] >= 0)
            actor0, id0 = np.divmod(h[vert][valid], b.nv)
            off = b.v["position"][id0, 0] * (1 - 2 * actor0) < 0
            jac[valid[~off], actor0[~off]] += (1 if vert == "a" else -1) * b.weight[id0[~off]]
        gap = h["gap"]
        rows, loss = _HookRows(link), _HookRows(link)
        track = track_axis @ link
        deviation = (rawgoal - m[:, 57] @ point).ravel()
        pweight = np.repeat(fixed, 3) * place * np.tile([1.0, 1.0, 0.0], n)
        ensure = sparse.diags(pweight) @ track
        desired = pweight * deviation
        delta_plant = np.tile([0.24, 0.24, 0.0], n) * pweight
        vgoal = avel @ deviation
        hard = glide * (avel @ track)
        rows.limits = (
            sparse.vstack((limits, hard, -hard, ensure, -ensure), format="csc"),
            np.r_[
                floor - limits @ x,
                glide * (vgoal - speed),
                glide * (-vgoal - speed),
                desired - delta_plant,
                -desired - delta_plant,
            ],
        )
        decay = np.repeat(follow, 3) * reach
        plant = sparse.diags(decay)
        loss.limits = (
            sparse.vstack(
                (plant @ track, anchor * avel @ track, anchor * 0.6 * accel @ track), format="csc"
            ),
            np.r_[decay * deviation, anchor * vgoal, anchor * 0.6 * accel @ deviation],
        )
        f, pair = h["f"], h["pair"]
        if not step:
            np.minimum.at(base_gap, (f, pair), gap - 0.002)
        clearance = base_gap[f, pair]
        clearance = np.where(b.kinds[pair] == "pair", np.maximum(margin, clearance), clearance)
        clearance = np.where(mat[pair], -2.32, clearance)
        close = gap < clearance + 1.25
        rows.add(f[close], jac[close], h["n"][close], (clearance - gap)[close], 5.0)
        take = np.flatnonzero(hook[pair] & (time[f] >= 106) & (time[f] <= 185))
        ids = take[gap[take].argsort()]
        pick = ids[np.unique(f[ids], return_index=True)[1]]
        rows.add(f[pick], jac[pick], -h["n"][pick], gap[pick] - 0.6, 0.8)
        loss.add(f[pick], jac[pick], h["n"][pick], 0.23 - gap[pick], 12.0)

        def jacobian(a, j):
            out = np.zeros((len(j), 2, tc.N))
            out[:, a] = j
            return out

        def js(a, col):
            out = np.zeros((n, 2, tc.N))
            out[:, a, col] = 1.0
            return out

        z = tc.posed(heelc, m[:, :65])[:, :, 2]
        idx = z.argmin(0)
        low = z[idx, t]
        j = jacobian(0, heelw[idx])
        loss.add(t, j, np.array([[0.0, 0.0, 1.0]]), target - low, weight)
        for sign in (1, -1):
            rows.add(t, j, np.array([[0.0, 0.0, sign]]), sign * (target - low) - support, pressure)
        for a, sign in enumerate((1, -1)):
            s = slice(65 * a, 65 * a + 65)
            leg = 56 + 5 * a
            c, w0, limit = holes[a]
            delta = tc.posed(c, m[:, s])
            length = np.linalg.norm(delta, axis=2)
            select, frames = np.nonzero(length > limit[:, None] * 1.52)
            rows.add(
                frames,
                jacobian(a, w0[select]),
                -delta[select, frames] / np.maximum(1.0e-6, length[select, frames, None]),
                length[select, frames] - 1.585 * limit[select],
                4.0,
            )
            c, piv, w0, r, ratio = knee_rings[a]
            delta = tc.posed(c, m[:, s]) - (m[:, 65 * a + 28 + 24 * a] @ piv)[None]
            length = np.linalg.norm(delta, axis=2)
            for direction, threshold in ((1, ratio), (-1, np.full_like(r, 1.243))):
                violation = direction * (r[:, None] * threshold[:, None] - length)
                sel, frames = np.nonzero(violation > -0.28)
                rows.add(
                    frames,
                    jacobian(a, w0[sel]),
                    direction * delta[sel, frames] / np.maximum(0.01, length[sel, frames, None]),
                    violation[sel, frames],
                    4.0,
                )
            c, w0 = calves[a]
            axis = m[:, 65 * a + leg, :, 1].astype(float)
            axis /= np.maximum(0.001, np.linalg.norm(axis, axis=1, keepdims=True))
            along = np.einsum("vfi,fi->vf", tc.posed(c, m[:, s]), axis)
            far, near = along.argmax(0), along.argmin(0)
            width = along[far, t] - along[near, t]
            rows.add(t, jacobian(a, w0[far] - w0[near]), axis, 14.09 - width, 3.5)
            knee = np.array([sign * 11.43051, -36.31002, 51.23683, 1.0])
            ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1.0])
            delta = m[:, 65 * a + leg + 1] @ ankle - m[:, 65 * a + leg] @ knee
            length = np.linalg.norm(delta, axis=1)
            axis = delta / np.maximum(0.001, length[:, None])
            j = jacobian(a, np.tile(ankle @ w[leg + 1] - knee @ w[leg], (n, 1)))
            rows.add(t, j, -axis, length - 54.6, 6.0)
            rows.add(t, j, axis, 35.2 - length, 3.0)
            loss.add(t, j, axis, 45.0 - length, 1.9)
            for col, limit in enumerate(
                ([4.0 + extra, 8.0, 1.65, 1.65] if not a else [4.0 + extra, 5.0 + extra, 1.6, 1.6])
            ):
                v0 = d[:, 4 * a + col]
                length = np.maximum(0.01, np.linalg.norm(v0, axis=1))
                rows.add(
                    t,
                    js(a, col),
                    -v0 / length[:, None],
                    length - limit * softness - (load * early * 2.4 if col == 1 and a == 0 else 0.0),
                    2.5,
                )
                if a and col in (0, 1):
                    for sign0 in (1, -1):
                        rows.add(
                            t, js(a, col), np.array([[0.0, 0.0, sign0]]), -0.18 - sign0 * v0[:, 2], 2.8
                        )
        if step + 1 == max_steps:
            break
        change = tc.advance(cost, x, rows, loss, min(relax if step < max_steps - 4 else 11, step + 1)) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(
                1,
                (2.1 if step < 5 else 0.85 if step < 12 else 0.52 if step < 18 else 0.19)
                / np.maximum(0.01, size),
            ),
            cols * 3,
        )
    out = src.copy()
    out[first + 1 : last - 1] = m[1:-1]
    return out


def follow_left_heel(src, ref, wardrobe):
    """Roll the forefoot out of the way before the heel settles on each frame."""
    body, tri = mesh(wardrobe, "body")
    x, y, z = body["position"][tri].astype(float).mean(1).T
    heel = tc.skin(body[np.unique(tri[(x > 0) & (y < -38) & (z < 9)])])

    def height(pose):
        return tc.posed(heel, pose[:, :65])[:, :, 2].min(0)

    fr = np.arange(107, 208)
    start = src[fr]
    initial = height(start)
    gap = initial - height(ref[fr])
    # Ease into and out of the plant while the leg is still moving.
    gap[fr < 111] = gap[fr == 111][0] * tc.ease(fr[fr < 111], 107, 111)
    gap[fr > 203] = gap[fr == 203][0] * tc.ease(fr[fr > 203], 207, 203)
    origin = start[:, 57] @ [11.43051, -41.45003, 9.047, 1.0]
    axis = tc.unit(np.cross(start[:, 57, :, 1].astype(float), [0, 0, -1]))
    angle = -gap * 1.72 / 12.0
    turn = Rotation.from_rotvec(axis * angle[:, None]).as_matrix()
    local = start[:, 57:59].astype(float)
    local[:, :, :, 3] -= origin[:, None]
    local = turn[:, None] @ local
    local[:, :, :, 3] += origin[:, None]
    out = src.copy()
    out[fr, 57:59] = local
    out[fr, 57:59, 2, 3] += (initial - gap - height(out[fr]))[:, None]
    return out
