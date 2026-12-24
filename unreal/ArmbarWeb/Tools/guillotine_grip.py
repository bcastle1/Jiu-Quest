"""Keep the guillotine clasp through the drop to guard."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_bends import cloth_rotations
from gi_contact import ARMS, CLOTH_SLOTS
from library_motion import turn
from pack_armbar import AXES
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_cuffs import share_wrist_twist
from technique_wrist_grips import _wrist_contacts


def _joint(m, rest, j):
    return m[:, j] @ np.r_[rest[j % 65], 1]


def _guide(src, motion, rest):
    # Use the retargeted RotoEdge wrists and elbows as the guide. The
    # clearance solve can otherwise send the wrapping arm outside the head.
    m = src.copy()
    f = np.arange(len(m))
    weight = tc.ease(f, 34, 41)[:, None]
    fall = tc.ease(f, 42, 61)[:, None]
    for chain, side in zip(ARMS, (1, -1)):
        root = chain[0]
        a, b, c = [_joint(src, rest, root + k) for k in range(3)]
        el, wr = [_joint(motion, rest, root + k) for k in (1, 2)]
        # Allow room (in cm) for the two sleeves as the torso turns onto the mat.
        el += [-5, -5, 3] + fall * [-4, 1, 13] if side == 1 else [8, 1, -6] + fall * [-2, -4, 3]
        wr += [-5 * side, 0, -11] + fall * [-1, -8, 13]
        el = b + weight * (el - b)
        wr = c + weight * (wr - c)
        rotations = []
        for j, base, before, after in ((root, a, b - a, el - a), (root + 1, el, c - b, wr - el)):
            rotation = turn(before, after, 180)
            rotations.append(Rotation.from_matrix(rotation).as_rotvec())
            line = rest[j + 1] - rest[j]
            basis = rotation @ src[:, j, :, :3]
            basis += ((after - basis @ line) / (line @ line))[:, :, None] * line
            m[:, j, :, :3] = basis
            m[:, j, :, 3] = base - basis @ rest[j]
        # Carry the turn through the three elbow controls and keep the
        # fitted finger curl while restoring the recorded palm direction.
        for t, j in zip((0.25, 0.5, 0.75), chain[1:-1]):
            rotation = Rotation.from_rotvec((1 - t) * rotations[0] + t * rotations[1]).as_matrix()
            m[:, j, :, :3] = rotation @ src[:, j, :, :3]
            m[:, j, :, 3] += el - b + (src[:, j, :, :3] - m[:, j, :, :3]) @ rest[root + 1]
        ids = [j for j in range(root + 2, root + 23) if j not in CLOTH_SLOTS]
        hand = src[:, ids].astype(float)
        hand[:, :, :, 3] -= c[:, None]
        axis = motion[:, root + 2, :, :3] @ src[:, root + 2, :, :3].transpose(0, 2, 1)
        roll = Rotation.from_matrix(axis).as_rotvec()
        hand = Rotation.from_rotvec(roll * weight).as_matrix()[:, None] @ hand
        hand[:, :, :, 3] += wr[:, None]
        m[:, ids] = hand
    m[:35] = src[:35]
    return m


def fit_guillotine(rig, paired, src, motion):
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    rest = np.linalg.inv(inverse)[:, AXES, 3].astype(float) * 100
    m = _guide(src, motion, rest)
    # Establish the wrap first, then let both bodies settle around the
    # grip. The second pass moves the support points only as needed.
    m = _fit(paired, m, False)
    # Rebuild the elbow folds and distribute the roll of the right wrist
    # before checking contact on the finished sleeves.
    upper = m[36:, :65]
    local = m[36:].copy()
    share_wrist_twist(rig, local, "guillotine-choke")
    weight = tc.ease(np.arange(36, len(m)), 36, 46)[:, None, None]
    upper[:, 31] += weight * (local[:, 31] - upper[:, 31])
    cloth_rotations(rig, upper, ARMS)
    return _fit(paired, m, True)


def _fit(paired, source, finish):
    first = 38 if finish else 27
    t = np.arange(first, len(source))
    src = source[first:]
    b = sc._sections(paired.b, "guillotine-choke")
    cols = np.arange(2 * tc.N) if finish else [3, 4, 5, 6, 7, 8, 14, 15, 16, 17, 18, 19, 20, 21]
    link = sparse.kron(sparse.eye(len(src)), np.kron(np.eye(2 * tc.N)[:, cols], np.eye(3)), format="csc")
    cost = link.T @ tc.penalty(len(src)) @ link
    cost += sparse.diags(
        np.repeat(900 * (tc.ease(t, 46, 38) if finish else tc.ease(t, 38, 27)) ** 3, 3 * len(cols))
    )
    x = np.zeros(link.shape[1])
    i, j = b.pairs.T
    left, right = b.idx["p0"][2:], b.idx["p1"][2:]
    grip = (np.isin(i, left) & np.isin(j, right)) | (np.isin(i, right) & np.isin(j, left))
    b.margins = b.margins.copy()
    b.margins[grip] = 34
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    if finish:
        raw |= np.isin(b.pairs % b.count, b.idx["hair"]).any(1)
    wrist = np.isin(b.pairs % b.count, np.r_[b.idx["p0"][1:3], b.idx["p1"][1:3]]).any(1)
    for step in range(11 if finish else 23):
        d = (link @ x).reshape(len(src), 2, tc.N, 3)
        m = tc.deform(src, d)
        h = b.detect(m, refine=4)
        if finish or step >= 5:
            h = np.concatenate([h[raw[h["pair"]]], tc.draped(b, m, "guillotine-choke", first)])
        if finish:
            # The partner's posted right wrist rolls against the pants in
            # the last eight frames. Fit the same wrist padding as playback.
            padding = _wrist_contacts(b, m[-8:], left=False)
            padding = padding[np.isin(b.pairs[padding["pair"], 0], b.idx["leg"])]
            padding["f"] += len(m) - 8
            h = np.concatenate([h, padding])
        jac = b.jac(h)
        keep = np.abs(jac.reshape(len(jac), -1)[:, cols]).sum(1) > 1e-5
        h, jac = h[keep], jac[keep]
        rows, loss = sc._Rows(link), sc._Rows(link)
        gap = h["gap"]
        margin = np.where(
            b.kinds[h["pair"]] == "mat", -2.48, np.where(wrist[h["pair"]], 0.42 if finish else 0.38, 0.1)
        )
        near = gap < margin + 0.6
        rows.add(h["f"][near], jac[near], h["n"][near], (margin - gap)[near], 2.5)
        tc.limits(m, d, rows, loss)
        paired.cloth.fit(rows, m)
        select = np.flatnonzero(grip[h["pair"]])
        order = select[gap[select].argsort()]
        take = order[np.unique(h["f"][order], return_index=True)[1]]
        keys = h["f"][take]
        loss.add(
            keys,
            jac[take],
            h["n"][take],
            0.11 - gap[take],
            9.0 if finish else 30 * tc.ease(t[keys], 27, 34),
        )
        rows.add(
            keys,
            jac[take],
            -h["n"][take],
            gap[take] - (1.15 if finish else 0.60),
            1.4 if finish else 2.0 * tc.ease(t[keys], 27, 34),
        )
        worst = (margin - gap).max(initial=0)
        done = step >= 2 and worst < 0.05 if finish else step == 22 or (step >= 8 and worst < 0.06)
        if done:
            out = source.copy()
            out[first:] = m
            return out
        change = tc.advance(cost, x, rows, loss, min(11, step + (7 if finish else 1))) - x
        size = np.linalg.norm((link @ change).reshape(len(t), -1, 3), axis=-1).max(1)
        x += change * np.repeat(
            np.minimum(1, (1.45 if finish else 4) / np.maximum(0.01, size)), 3 * len(cols)
        )
    raise ValueError("Unresolved guillotine grip")
