"""Paired leg fitting for Elbow Escape with Fish Hook, in Unreal centimetres."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from fish_hook_guard import fit_guard
from fish_hook_plant import fit_plant
from fish_hook_sweep import fit_sweep_support
from fish_hook_tracks import fit_segment
from guard_contacts import _ankles
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_holds import _groups


def stabilize_fish(paired, src, ref, wardrobe):
    """Fit both shins, the left heel plant and the supporting leg in sequence."""
    out = _transfer(paired, src, ref, wardrobe)
    out = _plant(paired, out, ref, wardrobe)
    out = _support_leg(paired, out, ref, wardrobe)
    # On the last outside frame the ball of the foot rolls down toward
    # the shin. Rotate the foot and toes about their common ankle so the
    # calf stays clear and the inside transfer still begins at frame 109.
    fr = 108
    ankle = out[fr, 57] @ [11.430514603853226, -41.45003259181976, 5.646827816963196, 1.0]
    ball = out[fr, 58] @ [11.430512368679047, -27.230054140090942, -1.4831689186394215, 1.0]
    axis = np.cross(ball - ankle, [0, 0, -1])
    rotation = Rotation.from_rotvec(np.deg2rad(6.5) * axis / np.linalg.norm(axis)).as_matrix()
    feet = out[fr, 57:59].astype(float)
    feet[:, :, 3] -= ankle
    feet = rotation @ feet
    feet[:, :, 3] += ankle
    out[fr, 57:59] = feet
    return _fit_shins(paired, out, ref, wardrobe)


def _fit_shins(paired, src, ref, wardrobe):
    """Follow both pairs of shins through the handoff and recovery of guard."""
    planted = fit_plant(paired, src, ref, wardrobe)
    out = fit_sweep_support(paired, planted, ref, wardrobe)
    # Leave the hooked foot and its partner fixed from the first plant.
    opening = fit_segment(paired, out, ref, wardrobe, closing=False)
    out[:106] = opening[:106]

    # Fit the crossed ankles first. The blue legs can then approach the
    # recorded pose without displacing the locked feet or changing the grips.
    guard = fit_guard(paired, src, ref, wardrobe)
    end = fit_segment(paired, guard, ref, wardrobe, closing=True)
    # The white leg starts to lift while the blue shin finishes its release.
    # Superpose just the lead's lift over the three shared frames.
    out[205:208, :65] += end[205:208, :65] - src[205:208, :65]
    out[208:] = end[208:]
    return out


class _HookRows(sc._Rows):
    def build(self, size):
        a, b = super().build(size)
        if hasattr(self, "limits"):
            d, g = self.limits
            a = sparse.vstack((a, d), format="csc")
            b = np.r_[b, g]
        return a, b


def _plant(paired, src, ref, wardrobe):
    """Align both shin axes and the planted ankle and ball to the RotoEdge take.

    The foot rotates about the ankle. Contact and cuff constraints retain the
    partner's support and the shin thickness through the hook and release.
    """
    lo, hi = 111, 203
    margin, pressure, weight, support = 0.15, 4.0, 27.0, 0.017
    max_steps, scale, turn, mspeed = 21, 1.2, 4.1, 1.10
    rigid, glide, reach, anchor, relax = 34.0, 0.52, 5.2, 17.0, 10
    early, speed, place, ball, pursuit = 0.65, 0.14, 0.45, 0.34, 0.047
    drift, late, stiff = 0.15, 0.29, 0.68
    slug = "elbow-escape-fish-hook"
    first = lo - 13
    last = hi + 10
    start = src[first:last]
    n = len(start)
    t = np.arange(n)
    time = t + first
    fade = tc.ease(time, lo - 10, lo + 1) * tc.ease(time, hi + 8, hi - 1)
    b = sc._sections(paired.b, slug, legs=True)
    # Displacements for two knees and two ankles. The foot and toes turn
    # together at the ankle. Its diagonal flexion is linearized per step.
    w = np.zeros((134, 4, tc.N))
    for k, sign in enumerate([1, -1]):
        thigh, *bend, shin = tc.LEGS[k]
        w[bend, 3, 0] = 1
        w[thigh, 2, 0] = -0.44 / (94.12 - 51.2368)
        w[thigh, 3, 0] = -94.12 * w[thigh, 2, 0]
        hinge = 9.047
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
        b.idx["body"][:6], b.idx["leg"][:11], b.count + b.idx["body"][6:12], b.count + b.idx["leg"][13:24]
    ]
    mask = np.isin(b.pairs, ids).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(mask)]
    for name in ("pairs", "margins", "kinds", "panel", "hand"):
        setattr(b, name, getattr(b, name)[mask])
    i, j = b.pairs.T
    hook = np.isin(i, _groups(b, "ALfoot")) & np.isin(j, _groups(b, "BRshin"))
    away = np.isin(i, _groups(b, "ARfoot")) & np.isin(j, _groups(b, "BRshin"))
    b.margins[hook] = 8.0
    b.margins[away] = 17.0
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
    target = initial + tc.ease(time, lo - 4, lo) * tc.ease(time, hi + 4, hi) * (raw - initial)
    pants, pt = tc.mesh(wardrobe, "pants")
    center = pants["position"][pt].mean(1)
    pat = pants[np.unique(pt[(center[:, 0] < 0) & (center[:, 2] > 38) & (center[:, 2] < 65)])]
    patc = tc.skin(pat)
    patw = basis(pat)
    ground = tc.posed(patc, ref[first:last, 65:130])[:, :, 2].min(0)
    need = ground < 3.02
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
    # Eight displacement vectors and one rotation per frame. Angular units
    # represent centimetres at ten centimetres from the ankle centre.
    cols = 9
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([2.0, 0.3, 17.0, 17.0, 1.6, 0.3, 16.0, 16.0, rigid], 3))
    reg[14, 14] = reg[17, 17] = 100.0
    cost = sparse.kron(eye, reg) + sparse.kron(
        scale * (27 * vel.T @ vel + 165 * acc.T @ acc) + sparse.diags(1e5 * (1 - fade) ** 6),
        sparse.eye(cols * 3),
    )
    vmax = np.repeat([1.1, 1.1, 0.5, 0.5, 1.2, 1.25, 0.5, 0.5, 0.4], 3) * mspeed
    dv = sparse.kron(vel, sparse.eye(cols * 3), format="csc")
    da = sparse.kron(eye, np.eye(cols * 3)[-3:], format="csc")
    limits = sparse.vstack((dv * stiff, -dv * stiff, da * 0.5, -da * 0.5), format="csc")
    floor = np.r_[-np.tile(vmax * stiff, (n - 1) * 2), -np.tile(np.array([4.0, 3.0, turn]) * 0.5, n * 2)]
    # Penalize ankle velocity and acceleration relative to the recorded motion.
    point = np.array([11.43051, -41.45003, 5.64683, 1.0])
    bone = np.r_[point @ w[57], np.zeros(tc.N)]
    track_axis = sparse.kron(eye, sparse.kron(bone, np.eye(3)), format="csc")
    foot_vel = sparse.kron(vel, np.eye(3), format="csc")
    foot_acc = sparse.kron(acc, np.eye(3), format="csc")
    follow = tc.ease(time, 103, 107) * tc.ease(time, 208, 203)
    planted = tc.ease(time[1:], 111, 116) * tc.ease(time[1:], 185, 179)
    avel = sparse.diags(np.repeat(planted, 3)) @ foot_vel
    accel = sparse.diags(np.repeat(follow[1:-1], 3)) @ foot_acc
    origin = ref[first:last, 57] @ point
    rawgoal = origin.copy()
    rawgoal[:, 2] += 1.1
    fixed = tc.ease(time, 103, 107) * tc.ease(time, 208, 203)
    load = tc.ease(time, 96, 104) * tc.ease(time, 119, 111)

    def handle(j, point):
        coords = np.r_[point, 1.0]
        r = np.zeros((2, tc.N))
        r[j // 65] = coords @ w[j % 65]
        mat = sparse.kron(eye, sparse.kron(r.ravel(), np.eye(3)), format="csc")
        return (j, coords, mat, ref[first:last, j] @ coords)

    goals = [
        handle(58, [11.43051, -27.23005, -1.48317]),
        handle(126, [-11.43051, -36.31002, 51.23683]),
        handle(127, [-11.43051, -41.45003, 5.64683]),
        handle(56, [11.43051, -36.31002, 51.23683]),
    ]
    gains = [ball, pursuit, pursuit, pursuit * 0.75]
    vcap = np.ones((n - 1, cols * 3))
    vcap[:, 3:6] += load[1:, None] * early
    vcap[:, :3] += load[1:, None] * early * 0.4
    floor[: 2 * dv.shape[0]] *= np.tile(vcap.ravel(), 2)
    x = np.zeros(n * cols * 3)
    aux = np.zeros((n, tc.D, cols * 3))
    aux[:, :12, :12] = np.eye(12)
    aux[:, tc.N * 3 : tc.N * 3 + 12, 12:24] = np.eye(12)

    # Convert the ankle rotation and the per-leg offset fields to joint rows.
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

    base_gap = np.full((n, len(b.actions)), margin)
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
        factor = 1.0 if step < max_steps - 8 else max(late, 1.0 - (step - max_steps + 9) * 0.15)
        pweight = np.repeat(fixed, 3) * place * np.tile([1.0, 1.0, 0.0], n) * factor
        ensure = sparse.diags(pweight) @ track
        desired = pweight * deviation
        delta_plant = np.tile([0.045, 0.045, 0.0], n) * pweight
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
        for ii, (joint, pt, ax, goal) in enumerate(goals):
            err = (goal - m[:, joint] @ pt).ravel()
            drive = ax @ link
            rate = (
                np.repeat(fixed, 3) * gains[ii] * factor * np.tile([1.0, 0.65 if ii == 0 else 1.0, 0.0], n)
            )
            ensure = sparse.diags(rate) @ drive
            weight0 = rate * err
            pad = rate * ([0.045, 0.25, 0.25, 0.35][ii])
            rows.limits = (
                sparse.vstack((rows.limits[0], ensure, -ensure), format="csc"),
                np.r_[rows.limits[1], weight0 - pad, -weight0 - pad],
            )
            strength = decay * ([0.72, 0.21, 0.28, 0.12][ii]) * np.tile([1.0, 1.0, 0.2], n)
            guide = sparse.diags(strength) @ drive
            q = anchor * ([0.6, 0.28, 0.28, 0.2][ii])
            loss.limits = (
                sparse.vstack(
                    (loss.limits[0], guide, q * avel @ drive, q * 0.5 * accel @ drive), format="csc"
                ),
                np.r_[loss.limits[1], strength * err, q * avel @ err, q * 0.5 * accel @ err],
            )
        f, pair = h["f"], h["pair"]
        # Save the accepted clearance of concave folds in the paired input.
        if not step:
            np.minimum.at(base_gap, (f, pair), gap - 0.001)
        clearance = base_gap[f, pair]

        clearance = np.where(mat[pair], np.minimum(-2.32, clearance), clearance)
        close = gap < clearance + 1.25
        rows.add(f[close], jac[close], h["n"][close], (clearance - gap)[close], 6.0)
        cut = np.flatnonzero(away[pair] & (time[f] >= 112) & (time[f] <= 118))
        rows.add(f[cut], jac[cut], h["n"][cut], 15.5 - gap[cut], 1.8)
        take = np.flatnonzero(hook[pair] & (time[f] >= 106) & (time[f] <= 185))
        ids = take[gap[take].argsort()]
        pick = ids[np.unique(f[ids], return_index=True)[1]]
        rows.add(f[pick], jac[pick], -h["n"][pick], gap[pick] - 0.71, 1.2)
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
        active = (time >= 111) & (time <= 203)
        loss.add(t, j, np.array([[0.0, 0.0, 1.0]]), target - low, weight * active)
        for sign in (1, -1):
            rows.add(t, j, np.array([[0.0, 0.0, sign]]), sign * (target - low) - support, pressure * active)
        z = tc.posed(patc, m[:, 65:130])[:, :, 2]
        idx = z.argmin(0)
        avail = z[idx, t]
        rows.add(
            t[need],
            jacobian(1, patw[idx[need]]),
            np.array([[0.0, 0.0, -1.0]]),
            (avail - ground - 1.6)[need],
            4.5,
        )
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
            xyz = tc.posed(c, m[:, s])
            along = np.einsum("vfi,fi->vf", xyz, axis)
            far, near = along.argmax(0), along.argmin(0)
            width = along[far, t] - along[near, t]
            # Include rotation of the depth measurement axis in its derivative.
            circ = np.einsum("fq,fi->fqi", w0[far] - w0[near], axis)
            circ[:, 3] += (
                0.1
                * (xyz[far, t] - xyz[near, t] - width[:, None] * axis)
                / np.maximum(0.3, np.linalg.norm(m[:, 65 * a + leg, :, 1], axis=1, keepdims=True))
            )
            weight_c = 5.0
            right = (
                sparse.csc_matrix(
                    (
                        weight_c * circ.ravel(),
                        (
                            np.repeat(t, tc.N * 3),
                            (t[:, None] * tc.D + a * tc.N * 3 + np.arange(tc.N * 3)).ravel(),
                        ),
                    ),
                    shape=(n, n * tc.D),
                )
                @ link
            )
            rows.limits = (
                sparse.vstack((rows.limits[0], right), format="csc"),
                np.r_[rows.limits[1], weight_c * (14.11 - width)],
            )
            # Keep a positive fitted cross-section as the shin rolls.
            linear = m[:, 65 * a + leg, :, :3].astype(float)
            grad = np.cross(linear[:, :, [1, 2, 0]], linear[:, :, [2, 0, 1]], axis=1)
            refvol = np.linalg.det(start[:, 65 * a + leg, :, :3].astype(float))
            volume = np.linalg.det(linear) / refvol
            vj = np.einsum("fik,kq->fqi", grad, w[leg, :3]) / refvol[:, None, None]
            volume_jac = (
                sparse.csc_matrix(
                    (
                        5.0 * vj.ravel(),
                        (
                            np.repeat(t, tc.N * 3),
                            (t[:, None] * tc.D + a * tc.N * 3 + np.arange(tc.N * 3)).ravel(),
                        ),
                    ),
                    shape=(n, n * tc.D),
                )
                @ link
            )
            rows.limits = (
                sparse.vstack((rows.limits[0], volume_jac, -volume_jac), format="csc"),
                np.r_[
                    rows.limits[1],
                    5.0 * (np.maximum(0.8, np.minimum(1.0, 0.416 / refvol)) - volume),
                    5.0 * (volume - 1.32),
                ],
            )
            knee = np.array([sign * 11.43051, -36.31002, 51.23683, 1.0])
            ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1.0])
            delta = m[:, 65 * a + leg + 1] @ ankle - m[:, 65 * a + leg] @ knee
            length = np.linalg.norm(delta, axis=1)
            axis = delta / np.maximum(0.001, length[:, None])
            j = jacobian(a, np.tile(ankle @ w[leg + 1] - knee @ w[leg], (n, 1)))
            rows.add(t, j, -axis, length - 54.6, 6.0)
            rows.add(t, j, axis, 35.2 - length, 3.0)
            loss.add(t, j, axis, 43.0 - length, 0.82)
            for col, limit in enumerate(
                ([4.4, 5.0, 1.14, 1.14] if not a else [4.2 + 0.4, 5.0, 1.14, 1.14])
            ):
                v0 = d[:, 4 * a + col]
                length = np.maximum(0.01, np.linalg.norm(v0, axis=1))
                rows.add(
                    t,
                    js(a, col),
                    -v0 / length[:, None],
                    length - limit - (load * early * 2.4 if col == 1 and a == 0 else 0.0),
                    2.5,
                )
                if a and col in (0, 1):
                    for sign0 in (1, -1):
                        rows.add(
                            t,
                            js(a, col),
                            np.array([[0.0, 0.0, sign0]]),
                            -drift
                            - sign0 * v0[:, 2]
                            - (
                                tc.ease(time, 104, 108) * tc.ease(time, 114, 110) * 2.0
                                if col == 0 and sign0 == 1
                                else 0.0
                            ),
                            2.8,
                        )
        if step + 1 == max_steps:
            break
        change = tc.advance(cost, x, rows, loss, min(relax if step < max_steps - 4 else 11, step + 1)) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(
                1,
                (0.85 if step < 5 else 0.48 if step < 10 else 0.25 if step < 15 else 0.093)
                / np.maximum(0.01, size),
            ),
            cols * 3,
        )
    out = src.copy()
    out[first + 1 : last - 1] = m[1:-1]
    return out


def _transfer(paired, src, ref, wardrobe):
    """Route the left foot across the right shin before settling the heel.

    Interpolate the delivered motion into the fitted poses at the edges of
    the transfer. Keep a separate hinge at each cuff so the knee can bend
    while the foot clears the clothed shin.
    """
    slug = "elbow-escape-fish-hook"
    frames = np.arange(100, 211)
    n = len(frames)
    t = np.arange(n)
    source = src[frames]
    start = source.copy()
    weight = tc.ease(frames, 100, 106) * tc.ease(frames, 210, 202)
    # Ease in gently from the preceding leg position.
    weight[frames == 101] = tc.ease(frames[frames == 101], 100, 108)
    b = sc._sections(paired.b, slug, legs=True)
    # Displacements for each knee, upper leg, two calf axes, ankle,
    # cuff and the rolling edge of the left foot. Only these joints move.
    w = np.zeros((134, 4, tc.N))
    anchors = []
    for k, sign in enumerate([1, -1]):
        first, *bend, last = tc.LEGS[k]
        offset = 65 * k
        hip = np.array([sign * 11.43051, -36.3, 94.12, 1])
        knee = np.array([sign * 11.43051, -36.31, 51.2368, 1])
        ankle = np.array([sign * 11.43051, -41.45003, 5.64683, 1])
        toe = np.array([sign * 11.43051, -27.23005, -1.48317, 1])
        anchors.append((hip, knee, ankle, toe))
        j = offset + last
        base = ref[frames]
        pos = (source[:, j] @ knee).copy()
        aim = base[:, j + 1] @ ankle
        bump = tc.ease(frames, 101, 106) * tc.ease(frames, 111, 107)
        if k == 0:
            # Pass over the trouser leg before the sole comes down to the mat.
            pos[:, 2] = source[:, j, 2] @ knee
            aim[:, 2] += 7 * bump
            pos[:, :2] = base[:, j, :2] @ knee
            pos[:, 2] += 7 * bump
            aim[:, 0] += 4 * tc.ease(frames, 104, 109) * tc.ease(frames, 119, 112)
            aim[:, 1] -= 4 * tc.ease(frames, 104, 109) * tc.ease(frames, 119, 112)
        else:
            # Ease the dressed gi to the outside to make room for the hook.
            aim[:, 0] -= 6.0
            aim[:, 2] = 5.85
            pos[:, 0] = base[:, j, 0] @ knee - 2.0
            pos[:, 1] = base[:, j, 1] @ knee + 2.0
            pos[:, 2] = np.minimum(pos[:, 2], 6.3)
        for bone in (last + 1, last + 2):
            m0 = base[:, offset + bone].copy()
            m0[:, :, 3] += aim - base[:, j + 1] @ ankle
            start[:, offset + bone] += weight[:, None, None] * (m0 - source[:, offset + bone])
        sh = base[:, j].copy()
        axis = knee - ankle
        sh[:, :, 2] += ((pos - aim) - sh @ axis) / axis[2]
        sh[:, :, 3] += aim - sh @ ankle
        start[:, j] += weight[:, None, None] * (sh - source[:, j])
        slip = (start[:, j + 1] - start[:, j]) @ ankle
        slip[np.linalg.norm(slip, axis=1) < 0.0001] = 0.0
        start[:, j, :, 2] -= slip / (knee[2] - ankle[2])
        start[:, j, :, 3] += slip * knee[2] / (knee[2] - ankle[2])
        delta = pos - source[:, j] @ knee
        start[:, :, :, 3][:, np.array(bend) + offset] += (delta * weight[:, None])[:, None]
        upstream = offset + first
        d0 = pos - source[:, upstream] @ knee
        d0 *= weight[:, None] * 0.34
        start[:, upstream, :, 2] += d0 / (knee[2] - hip[2])
        start[:, upstream, :, 3] -= d0 * hip[2] / (knee[2] - hip[2])
        w[first, 2, 2 + k] = -1 / (94.12 - 51.2368)
        w[first, 3, 2 + k] = -94.12 * w[first, 2, 2 + k]
        w[bend, 3, k] = 1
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
    cols = 13
    v = b.v[: b.nv]
    per_actor = np.zeros((2, 134, 4, tc.N))
    for k in (0, 1):
        joints = np.r_[tc.LEGS[k], 57 + 5 * k, 58 + 5 * k]
        per_actor[k, joints] = w[joints]

    def basis(a, c):
        return np.einsum(
            "vjkq,vk,vj->vq", per_actor[a][c["joints"]], np.c_[c["position"], np.ones(len(c))], c["weights"]
        )

    weights = np.vstack([basis(0, v), basis(1, v), np.zeros((1, tc.N))])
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
    away = np.isin(i, _groups(b, "ARfoot")) & np.isin(j, _groups(b, "BRshin"))
    b.margins[hook | away] = 19.0
    mat = b.kinds == "mat"
    b.margins[mat] = 0.2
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
    reg = np.diag(np.repeat([1.0, 1.0, 2.0, 2.0, 36, 36, 36, 36, 2.0, 1.0, 80.0, 80.0, 110.0], 3))
    for k in range(2):
        for d in range(3):
            a = np.eye(cols * 3)[k * 3 + d] - np.eye(cols * 3)[k * 3 + 6 + d]
            reg += 3 * np.outer(a, a)
    fade = 1 - weight
    cost = sparse.kron(eye, reg) + sparse.kron(
        (40 * vel.T @ vel + 460 * acc.T @ acc) + sparse.diags(1.0e5 * fade**4), sparse.eye(cols * 3)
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
            depths.append((k, joint, tc.skin(u), bw, minimum + 0.21))
    rings = []
    for k, (hip, knee, ankle, toe) in enumerate(anchors):
        box = pv["position"]
        band = pv[(box[:, 0] * (1 - 2 * k) > 0) & (abs(box[:, 2] - 51.2368) < 1.8)]
        wt = basis(k, band)
        wt[:, k] -= 1
        r = np.linalg.norm(band["position"] - knee[:3], axis=1)
        rings.append((tc.skin(band), wt, knee, r, np.where(band["position"][:, 1] > -32.81, 0.905, 0.575)))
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

    # Cache the unchanged arms only. Every leg pass tests the bent sleeve.
    import subprocess

    from pack_armbar import ROOT

    first = b.offsets[b.idx["s0"][0]]
    end = b.offsets[b.idx["s1"][-1] + 1]
    rest = b.v[first:end]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", tc.BEND, slug, str(len(rest)), str(frames[0])],
        input=rest.tobytes() + source.tobytes(),
        cwd=ROOT.parents[1],
        stdout=subprocess.PIPE,
        check=True,
    )
    posed = np.frombuffer(run.stdout, "<f4").reshape(n, 2, len(rest), 3)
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

    base_gap = np.full((n, len(b.actions)), 0.12)
    # Relax only within each take's already-tested surface margin.
    base_gap[:, mat] = -2.45
    original = detect(source)
    np.minimum.at(base_gap, (original["f"], original["pair"]), original["gap"] - 0.002)
    # The inner thigh patches are convex hulls of a concave fold.
    fold = np.isin(i, b.idx["leg"][6:10]) & np.isin(j, b.count + b.idx["leg"][17:22])
    # The final pass works against the dressed geometry after this initial fit.
    base_gap[:, fold] = np.minimum(base_gap[:, fold], -3.5)
    for step in range(42):
        m = deform(x)
        h = detect(m)
        jac = np.zeros((len(h), 2, tc.N))
        jac[:, 0] = weights[h["a"]] - weights[h["b"]]
        on = np.max(abs(jac[:, 0, :]), axis=1) > 1e-7
        h, jac = h[on], jac[on]
        gap = h["gap"]
        rows, loss = sc._Rows(link), sc._Rows(link)
        f, p = h["f"], h["pair"]

        margin = base_gap[f, p]
        mask = gap < margin + 1.5
        rows.add(f[mask], jac[mask], h["n"][mask], (margin - gap)[mask], 3)
        take = np.flatnonzero(hook[p] & (frames[f] >= 106) & (frames[f] <= 185))
        ids = take[gap[take].argsort()]
        keys = ids[np.unique(f[ids], return_index=True)[1]]
        rows.add(f[keys], jac[keys], -h["n"][keys], gap[keys] - 0.40, 0.75)
        loss.add(f[keys], jac[keys], h["n"][keys], 0.25 - gap[keys], 10.0)
        ids = np.flatnonzero(away[p] & (frames[f] >= 112) & (frames[f] <= 118))
        rows.add(f[ids], jac[ids], h["n"][ids], 15.6 - gap[ids], 1.5)
        d = x.reshape(n, cols, 3)
        # Preserve the trouser cross-section where the two legs wrap.
        for role, joint, skin, wt, minimum in depths:
            r = slice(role * 65, role * 65 + 65)
            v3 = tc.posed(skin, m[:, r]).transpose(1, 0, 2)
            direction = m[:, joint + 65 * role, :, 1].astype(float)
            direction /= np.linalg.norm(direction, axis=1)[:, None]
            project = np.sum(v3 * direction[:, None], axis=2)
            j0 = np.zeros((n, 2, tc.N))
            j0[:, 0] = wt[project.argmax(1)] - wt[project.argmin(1)]
            rows.add(t, j0, direction, minimum - np.ptp(project, axis=1), 3.0)
        c, bw, goal = height
        z = tc.posed(c, m[:, :65])[:, :, 2]
        pick = z.argmin(0)
        low = z[pick, t]
        j0 = np.zeros((n, 2, tc.N))
        j0[:, 0] = bw[pick]
        loss.add(t, j0, np.array([[0, 0, 1]]), goal - low, 30.0 * effect)
        active = (frames >= 111) & (frames <= 203)
        # Enforce the source heel height only during the plant.
        for sign in (1, -1):
            rows.add(
                t[active], j0[active], np.array([[0, 0, sign]]), sign * (goal - low)[active] - 0.016, 3.0
            )
        for k, (hip0, kne, ank, toe) in enumerate(anchors):
            # Bound shin volume and the radius of the bent knee.
            sh = m[:, 56 + 70 * k, :, :3].astype(float)
            normal = np.cross(sh[:, :, 1], sh[:, :, 2])
            det = (normal * sh[:, :, 0]).sum(1)
            jz = np.zeros((n, 2, tc.N))
            jz[:, 0, 4 + k] = 0.1
            rows.add(t, jz, normal, 0.42 - det, 6.0)
            skin, wt, piv, r, ratio = rings[k]
            delta = tc.posed(skin, m[:, 65 * k : 65 * k + 65]) - (m[:, 65 * k + 28 + 24 * k] @ piv)[None]
            length = np.linalg.norm(delta, axis=2)
            for direction, threshold in ((1, ratio), (-1, np.full_like(r, 1.243))):
                violation = direction * (r[:, None] * threshold[:, None] - length)
                sel, fr = np.nonzero(violation > -0.28)
                J = np.zeros((len(fr), 2, tc.N))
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
                (th + 2, ank, 40.0 if not k else 10.0),
                (th + 3, toe, 19.0 if not k else 3.0),
                (th + 1, kne, 12.0),
            ]:
                ctl = np.zeros((n, 2, tc.N))
                ctl[:, 0] = co @ w[j - 65 * k]
                target = ref[frames, j] @ co
                error = target - m[:, j] @ co
                for axis in range(3):
                    p0 = 0.25 if (j != 57 and axis == 2) else 1.0
                    loss.add(t, ctl, np.eye(3)[axis : axis + 1], error[:, axis], stiff * p0 * weight)
                    if j == 57 and axis != 2:
                        for sign in (1, -1):
                            rows.add(
                                t[active],
                                ctl[active],
                                sign * np.eye(3)[axis : axis + 1],
                                sign * error[active, axis] - 0.018,
                                0.22,
                            )
            if k == 1:
                # Keep the supporting blue foot on the mat.
                for ji, co, desired_z in ((th + 1, kne, 6.1), (th + 2, ank, 6.0)):
                    q1 = np.zeros((n, 2, tc.N))
                    q1[:, 0] = co @ w[ji - 65]
                    r0 = (m[:, ji] @ co)[:, 2]
                    targ = (source[:, ji] @ co)[:, 2] * (1 - weight) + weight * desired_z
                    loss.add(t, q1, np.array([[0.0, 0.0, 1.0]]), targ - r0, 9.0)
                    rows.add(t, q1, np.array([[0.0, 0.0, -1.0]]), r0 - targ - 1.35, 1.4)
                q = np.zeros((n, 2, tc.N))
                q[:, 0] = kne @ w[61] - ank @ w[62]
                error = ref[frames, 126] @ kne - ref[frames, 127] @ ank - (knee - foot)
                for axis in range(2):
                    loss.add(t, q, np.eye(3)[axis : axis + 1], error[:, axis], 12.0 * weight)
            unit = np.zeros((n, 2, tc.N))
            unit[:, 0, k] = 1
            unit[:, 0, k + 2] = -1
            offset = d[:, k] - d[:, k + 2]
            norm = np.maximum(0.0001, np.linalg.norm(offset, axis=1))
            rows.add(t, unit, -offset / norm[:, None], norm - 9.0, (0.15 if step < 15 else 0.02))
            for segment, start2, end, length in [(knee - hip, None, k, 56), (foot - knee, k, 8 + k, 54.5)]:
                vec = np.zeros((n, 2, tc.N))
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

        if step >= 33 and np.max(margin - gap) < 0.02:
            break
        change = tc.advance(cost, x, rows, loss, min(11, max(2, step - 11))) - x
        size = np.linalg.norm(change.reshape(n, cols, 3), axis=2).max(1)
        x += change * np.repeat(
            np.minimum(1, (2.8 if step < 16 else (1.25 if step < 24 else 0.34)) / np.maximum(0.01, size)),
            cols * 3,
        )
    out = src.copy()
    out[frames[1:-1]] = m[1:-1]
    return out


def _support_leg(paired, src, ref, wardrobe):
    """Recover the right knee bend within the space below the blue waist."""
    b = sc._sections(paired.b, "elbow-escape-fish-hook", legs=True)
    frame = np.arange(102, 205)
    work = src[frame].copy()
    n = len(frame)
    t = np.arange(n)
    w = tc.ease(frame, 102, 112) * tc.ease(frame, 197, 185)
    hip = np.array([-11.43051, -36.3, 94.12, 1.0])
    knee = np.array([-11.43051, -36.31, 51.2368, 1.0])
    ankle = np.array([-11.43051, -41.45003, 5.64683, 1.0])
    slip = (work[:, 62] - work[:, 61]) @ ankle
    slip[np.linalg.norm(slip, axis=1) < 0.0001] = 0
    work[:, 61, :, 2] -= slip / (knee[2] - ankle[2])
    work[:, 61, :, 3] += slip * knee[2] / (knee[2] - ankle[2])
    cols = 7
    basis = np.zeros((134, 4, tc.N))
    first, *bend, last = tc.LEGS[1]
    basis[first, 2, 2] = 1 / (knee[2] - hip[2])
    basis[first, 3, 2] = -hip[2] * basis[first, 2, 2]
    basis[bend, 3, 0] = 1.0
    basis[last, 2, 0] = 1 / (knee[2] - ankle[2])
    basis[last, 3, 0] = -ankle[2] * basis[last, 2, 0]
    basis[last, 2, 1] = -basis[last, 2, 0]
    basis[last, 3, 1] = 1 - basis[last, 3, 0]
    basis[last + 1 : last + 3, 3, 1] = 1.0
    for j, v, p in [(first, 3, knee), (last, 5, ankle)]:
        for k in range(2):
            basis[j, k, v + k] = 0.1
            basis[j, 3, v + k] = -0.1 * p[k]

    def weights(v):
        return np.einsum(
            "vjkq,vk,vj->vq", basis[v["joints"]], np.c_[v["position"], np.ones(len(v))], v["weights"]
        )

    bw = weights(b.v[: b.nv])
    allw = np.vstack([bw, np.zeros_like(bw), np.zeros((1, tc.N))])
    choose = np.r_[b.idx["body"][6:12], b.idx["leg"][13:], b.idx["coat"][:7]]
    use = np.isin(b.pairs, choose).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(use)]
    for k in ["pairs", "margins", "kinds", "panel", "hand"]:
        setattr(b, k, getattr(b, k)[use])
    b.margins[:] = 1.0
    target = np.full((n, len(b.actions)), 0.105)
    target[:, b.kinds == "mat"] = -2.45
    target[:, b.hand] = 0.42
    h = b.detect(work, refine=4)
    np.minimum.at(target, (h["f"], h["pair"]), h["gap"] - 0.001)
    eye = sparse.eye(n, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([0.3, 0.6, 0.1, 15, 16, 20, 20], 3))
    for i in range(3):
        a = np.eye(cols * 3)[i] - np.eye(cols * 3)[6 + i]
        reg += 0.8 * np.outer(a, a)
    cost = sparse.kron(eye, reg) + sparse.kron(
        45 * vel.T @ vel + 680 * acc.T @ acc + sparse.diags(1e6 * (1 - w) ** 18), sparse.eye(cols * 3)
    )
    link = sparse.kron(eye, sparse.eye(tc.D, cols * 3), format="csc")
    X = np.zeros(n * cols * 3)
    pv, _ = tc.mesh(wardrobe, "pants")
    x, y, z = pv["position"].T
    bands = []
    for z0, j, limit in [(32, 61, 14.06), (59, 60, 17.06), (73, 60, 19.06)]:
        band = pv[(x < 0) & (z >= z0) & (z < z0 + 4)]
        bands.append((tc.skin(band), weights(band), j, limit))

    def ctl(index):
        d = np.zeros((n, 2, tc.N))
        d[:, 0, index] = 1
        return d

    for step in range(18):
        offset = X.reshape(n, cols, 3)
        m = work.copy()
        m[:, :65] += np.einsum("jkq,fqi->fjik", basis[:65, :, :cols], offset, optimize=True)
        h = b.detect(m, refine=4)
        jac = np.zeros((len(h), 2, tc.N))
        jac[:, 0] = allw[h["a"]] - allw[h["b"]]
        f = h["f"]
        gap = target[f, h["pair"]] - h["gap"]
        keep = (np.max(abs(jac[:, 0]), axis=1) > 1.0e-5) & (gap > -0.8)
        rows, loss = sc._Rows(link), sc._Rows(link)
        rows.add(f[keep], jac[keep], h["n"][keep], gap[keep], 3)
        for j, co, k, weight in [(61, knee, 0, [1.5, 1.2, 5.0]), (62, ankle, 1, [2.4, 2.5, 3.0])]:
            err = ref[frame, j] @ co - m[:, j] @ co
            for ix in range(3):
                loss.add(t, ctl(k), np.eye(3)[ix : ix + 1], err[:, ix], weight[ix] * w)
        for sign in (-1, 1):
            rows.add(t, ctl(1), np.array([[0, 0, sign]]), -0.08 - sign * offset[:, 1, 2], 1.8)
        for k in [3, 4, 5, 6]:
            d = offset[:, k]
            length = np.maximum(1.0e-5, np.linalg.norm(d, axis=1))
            rows.add(t, ctl(k), -d / length[:, None], length - 2.0, 1.0)
        a = offset[:, 0] - offset[:, 2]
        length = np.maximum(1.0e-5, np.linalg.norm(a, axis=1))
        rows.add(t, ctl(0) - ctl(2), -a / length[:, None], length - 8.0, 1.0)
        for v, wt, j, limit in bands:
            p = tc.posed(v, m[:, :65]).transpose(1, 0, 2)
            axis = m[:, j, :, 1].astype(float)
            axis /= np.linalg.norm(axis, axis=1)[:, None]
            lateral = (p * axis[:, None]).sum(2)
            c = np.zeros((n, 2, tc.N))
            c[:, 0] = wt[lateral.argmax(1)] - wt[lateral.argmin(1)]
            rows.add(t, c, axis, limit - np.ptp(lateral, axis=1), 3.0)
        for v, dw in [
            (m[:, 61] @ knee - m[:, 60] @ hip, ctl(0)),
            (m[:, 62] @ ankle - m[:, 61] @ knee, ctl(1) - ctl(0)),
        ]:
            length = np.linalg.norm(v, axis=1)
            rows.add(t, dw, -v / length[:, None], length - 48.5, 0.7)
            rows.add(t, dw, v / length[:, None], 39.5 - length, 0.7)
        change = tc.advance(cost, X, rows, loss, min(step, 11)) - X
        size = np.max(np.linalg.norm(change.reshape(n, cols, 3), axis=2), axis=1)
        X += change * np.repeat(np.minimum(1.0, 2.4 / np.maximum(0.01, size)), cols * 3)
    m[:, 62] = _ankles(m, "elbow-escape-fish-hook", wardrobe)[:, 62]
    out = src.copy()
    out[frame] = m
    return out
