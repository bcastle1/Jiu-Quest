"""Restore the inside biceps grip in the Lion Killer finish."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_contact import ARMS, CLOTH_SLOTS, unit
from gi_fingers import Fingers
from library_motion import turn
from pack_armbar import AXES
from scipy import sparse
from scipy.spatial.transform import Rotation

SLUG = "rear-naked-choke"
START = 50


def _point(m, rest, joint):
    return m[:, joint] @ np.r_[rest[joint], 1.0]


def _guide(rig, src, rest):
    # Coordinates are cm in this performance's mat space. Only guide
    # the finish, keeping the opening, the turnover and the hand shapes
    # from the take until the grip begins.
    m = src.copy()
    f = np.arange(len(src))
    # Keep the supporting arm folded when the captured wrist starts to pull away.
    grab = tc.ease(f, 51, 75)[:, None]
    lock = tc.ease(f, 71, 85)[:, None]
    orient = tc.ease(f, 55, 75)[:, None]
    elbows = _point(src, rest, 7)
    wrists = _point(src, rest, 8)
    # Settle the elbow above the approaching hand.
    el = elbows + lock * ([-40, -44, 56] - elbows)
    wl = wrists + lock * ([-55, -59, 35] - wrists)
    er = _point(src, rest, 31)
    wr = _point(src, rest, 32)
    # Bring the right wrist up beneath the left upper arm.
    wr += grab * ([-33, -43, 41] - wr)
    er += grab * ([-39, -27, 19] - er)
    # Rotate each upper arm and forearm toward its target. Retain the
    # elbow seam offset and spread twist across the sleeve controls.
    for chain, targets in zip(ARMS, ((el, wl), (er, wr))):
        root = chain[0]
        old = _point(src, rest, root)
        start = old
        before = _point(src, rest, root + 1)
        axis = src[:, root] @ np.r_[rest[root + 1], 1] - before
        turns = []
        for j, end in enumerate(targets):
            joint = root + j
            tip = _point(src, rest, joint + 1)
            if not j:
                tip = tip + axis
                end = end + axis
            else:
                old = before
                start = targets[0]
            rot = turn(tip - old, end - start, 180)
            turns.append(Rotation.from_matrix(rot).as_rotvec())
            basis = rot @ src[:, joint, :, :3]
            line = rest[joint + 1] - rest[joint]
            basis += line[None, None, :] * ((end - start - basis @ line) / (line @ line))[:, :, None]
            m[:, joint, :, :3] = basis
            m[:, joint, :, 3] = start - basis @ rest[joint]
            start, old = end, tip
        for t, j in zip((0.25, 0.5, 0.75), chain[1:-1]):
            r = Rotation.from_rotvec((1 - t) * turns[0] + t * turns[1]).as_matrix()
            m[:, j, :, :3] = r @ src[:, j, :, :3]
            m[:, j, :, 3] = (
                src[:, j, :, 3]
                + targets[0]
                - _point(src, rest, root + 1)
                + (src[:, j, :, :3] - m[:, j, :, :3]) @ rest[root + 1]
            )
        ids = [j for j in range(root + 2, root + 23) if j not in CLOTH_SLOTS]
        group = src[:, ids].astype(float)
        group[:, :, :, 3] -= old[:, None]
        # Rotate each hand and its fingers together about the wrist.
        if root == 30:
            x = -unit(np.array([-0.24, -0.95, 0.12]))
            y = unit(np.cross(-np.array([0.19, 0.09, 0.90]), x))
            target = np.stack((x, y, np.cross(x, y)), axis=1)
            rot = Rotation.from_matrix(target @ src[:, 32, :, :3].transpose(0, 2, 1))
            group = Rotation.from_rotvec(rot.as_rotvec() * orient).as_matrix()[:, None] @ group
        else:
            x = unit(np.array([-0.12, -0.62, -0.85]))
            y = unit(np.cross(-np.array([0.76, 0.15, 0.00]), x))
            target = np.stack((x, y, np.cross(x, y)), axis=1)
            q = Rotation.from_matrix(target @ src[:, 8, :, :3].transpose(0, 2, 1))
            group = (
                Rotation.from_rotvec(q.as_rotvec() * tc.ease(f, 78, 92)[:, None]).as_matrix()[:, None]
                @ group
            )
        group[:, :, :, 3] += end[:, None]
        m[:, ids] = group
    fingers = Fingers(rig)
    angle = np.rad2deg(fingers.angles(m)[:, 1].sum(2))
    curl = np.zeros((len(m), 4, 5))
    curl[:, 1] = np.radians(([66, 72, 80, 88, 16] - angle) * lock)
    curl[:, 0] = np.radians(([24, 28, 32, 38, 14] - np.rad2deg(fingers.angles(m)[:, 0].sum(2))) * lock)
    fingers.flex(m, curl)
    m[:52] = src[:52]
    return m


def _fit(paired, src, rest):
    b = sc._sections(paired.b, SLUG)
    # Let the other actor yield enough for the hand to thread through.
    # Shoulders, elbows, wrists and head controls retain their joint limits.
    cols = [2, 3, 4, 5, 6, 7, 8, 15, 16, 17, 18, 19, 20]
    link = sparse.kron(sparse.eye(len(src)), np.kron(np.eye(2 * tc.N)[:, cols], np.eye(3)), format="csc")
    cost = link.T @ tc.penalty(len(src)) @ link
    x = np.zeros((len(src), len(cols), 3))
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    idx = b.idx
    grip = np.isin(b.pairs[:, 0], idx["p1"][3:7]) & np.isin(b.pairs[:, 1], idx["s0"][3:5])
    b.margins = b.margins.copy()
    b.margins[grip] = 15
    for step in range(22):
        d = (link @ x.ravel()).reshape(len(src), 2, tc.N, 3)
        m = tc.deform(src, d)
        h = b.detect(m, refine=4)
        if step >= 4:
            cloth = tc.draped(b, m, SLUG)
            h = np.concatenate([h[raw[h["pair"]]], cloth])
        valid = b.kinds[h["pair"]] != "mat"
        h = h[valid]
        rows, loss = sc._Rows(link), sc._Rows(link)
        jac = b.jac(h)
        act = np.abs(jac.reshape(len(h), -1)[:, cols]).sum(axis=1) > 0.0001
        h, jac = h[act], jac[act]
        mask = h["gap"] < 0.65
        rows.add(h["f"][mask], jac[mask], h["n"][mask], 0.085 - h["gap"][mask], 2)
        tc.limits(m, d, rows, loss)
        # Keep palm on the inside face of the biceps through the squeeze.
        off = (
            _point(m, rest, 32)
            + m[:, 32, :, :3] @ [-8, 1, -1.5]
            - (0.38 * _point(m, rest, 6) + 0.62 * _point(m, rest, 7))
        )
        j = np.zeros((len(m), 2, tc.N))
        j[:, 0, 8] = 1
        j[:, 0, 3] = -0.38
        j[:, 0, 4] = -0.62
        for axis in np.eye(3):
            loss.add(
                np.arange(len(m)),
                j,
                axis[None],
                ([-2, -4, -8] - off) @ axis,
                6 * tc.ease(np.arange(len(m)), 23, 32),
            )
        paired.cloth.fit(rows, m)
        # Fit the heel and the fingers separately to the moving sleeve.
        near = grip[h["pair"]] & (h["f"] >= 31)
        ii = np.flatnonzero(near)
        order = ii[h["gap"][ii].argsort()]
        take = order[
            np.unique(
                h["f"][order] * 2 + (b.pairs[h["pair"][order], 0] == idx["p1"][3]), return_index=True
            )[1]
        ]
        loss.add(h["f"][take], jac[take], h["n"][take], 0.07 - h["gap"][take], 15.0)
        if step >= 8 and h["gap"].min() > 0.036:
            break
        change = tc.advance(cost, x, rows, loss, min(step + 1, 11)) - x
        x += (
            change
            * np.minimum(1.0, 4.0 / np.maximum(0.01, np.linalg.norm(change, axis=-1).max(1)))[
                :, None, None
            ]
        )
    else:
        raise ValueError("Unresolved contact in rear choke finish")
    return m


def fit_rear_choke(rig, paired, src):
    inv = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    rest = np.linalg.inv(inv)[:, AXES, 3].astype(float) * 100
    seed = _guide(rig, src, rest)
    seed[START:] = _fit(paired, seed[START:], rest)
    return seed
