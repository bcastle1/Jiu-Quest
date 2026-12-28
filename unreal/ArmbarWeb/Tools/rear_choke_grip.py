"""Restore the inside biceps grip in the Lion Killer finish."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_bends import _rotation
from gi_contact import ARMS, CLOTH_SLOTS, unit
from gi_fingers import Fingers
from library_motion import turn
from pack_armbar import AXES
from technique_cuffs import fit_wrist_roll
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


def _fit(paired, src, rest, *, nape=False):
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
            cloth = tc.draped(b, m, SLUG, START)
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
        target = m[:, 65 + 53, :, :3] @ [-7, 6, -6] if nape else [-2, -4, -8]
        for axis in np.eye(3):
            loss.add(
                np.arange(len(m)),
                j,
                axis[None],
                (target - off) @ axis,
                (10 if nape else 6) * tc.ease(np.arange(len(m)), 23, 32),
            )
        if nape:
            # The wrist follows the base of the skull while the fingers pass
            # between the collar and the hair. Allow the head to yield.
            f = np.arange(len(m))
            wrist = np.zeros_like(j)
            wrist[:, 0, 5] = 1
            wrist[:, 1, 1] = -1
            goal = m[:, 65 + 53] @ [12.8, -43.8, 160.7, 1] - _point(m, rest, 8)
            for axis in np.eye(3):
                loss.add(f, wrist, axis[None], goal @ axis, 35 * tc.ease(f, 26, 40))

            # Preserve the inside grip under the left upper arm. Constraining
            # the elbow too keeps the sleeve from pushing the right hand away.
            active = f[f >= 31]
            rows.add(active, j[active], np.array([[0, 0, -1]]), 4 + off[active, 2], 3)
            elbow = np.zeros_like(j)
            elbow[:, 0, 4] = 1
            delta = _point(src, rest, 7) - _point(m, rest, 7)
            for axis in np.eye(3):
                loss.add(f, elbow, axis[None], delta @ axis, 7 * tc.ease(f, 19, 26))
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
        loss.add(h["f"][take], jac[take], h["n"][take], 0.07 - h["gap"][take], 24.0 if nape else 15.0)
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


def _nape_guide(src):
    """Bring the supporting hand in from the side after the opening grip releases."""
    m = src.copy()
    f = np.arange(len(m))
    # Work in the partner's neck frame (cm). The partner turns during the
    # squeeze, so both the approach and the final hand orientation follow it.
    neck = src[:, 65 + 53].astype(float)
    axes = neck[:, :, :3]
    origin = neck @ [0, -36.84, 149.047, 1]
    elbow = np.array([46.30115, -40, 142.54688])
    wrist = np.array([70.64873, -39.24, 142.54689])
    pivot = src[:, 7] @ np.r_[elbow, 1]
    old = src[:, 8] @ np.r_[wrist, 1]
    reach = tc.ease(f, 69, 78)[:, None]
    settle = tc.ease(f, 75, 91)[:, None]

    # Lift the elbow clear of the closing right fingers, then fold the
    # forearm down beside the ear without stretching it across the skull.
    start = pivot + tc.ease(f, 71, 80)[:, None] * (origin + axes @ [28, 11, 13] - pivot)
    target = origin + axes @ [14, -8, 13] + (1 - settle) * (axes @ [6, 7, 13])
    ray = unit((1 - reach) * (old - pivot) + reach * (target - start))
    length = np.linalg.norm(old - pivot, axis=1, keepdims=True)
    folded = np.clip(np.linalg.norm(target - start, axis=1, keepdims=True), 23, 28)
    end = start + ray * ((1 - reach) * length + reach * folded)

    def pose(x, normal):
        x = unit(x)
        y = unit(np.cross(normal, x))
        return np.stack((x, y, np.cross(x, y)), axis=-1)

    def move_hand(joint, rot, before, after):
        # Carry the existing finger curl with the palm. The unused finger
        # end markers drive cloth and must stay with the elbow and knees.
        ids = [j for j in range(joint, joint + 21) if j not in CLOTH_SLOTS]
        group = src[:, ids].astype(float)
        group[:, :, :, 3] -= before[:, None]
        group = rot[:, None] @ group
        group[:, :, :, 3] += after[:, None]
        m[:, ids] = group

    # Use a single turn on entry to avoid changing rotation direction as
    # the captured hand rolls. From frame 78 on, follow the moving neck.
    hand = pose(axes @ [-1, -.26, -.53] + (1 - settle) * (axes @ [.55, -.35, .35]),
                axes @ [0, -1, -.12])
    initial = src[68, 8, :, :3].astype(float)
    q = Rotation.from_matrix(hand[78] @ initial.T)
    toward = Rotation.from_rotvec(q.as_rotvec() * tc.ease(f, 68, 78)[:, None]).as_matrix() @ initial
    toward[78:] = hand[78:]
    move_hand(8, toward @ src[:, 8, :, :3].transpose(0, 2, 1), old, end)

    # Keep both ends of the sleeve attached while distributing the roll.
    fore = pose(ray, m[:, 8, :, 2])
    base = _rotation(src[:, 7, :, :3].astype(float))
    q = Rotation.from_matrix(fore @ base.transpose(0, 2, 1))
    fore = Rotation.from_rotvec(q.as_rotvec() * reach).as_matrix() @ base
    arm = src[:, 6, :, :3].astype(float)
    arm[:, :, 0] += (start - pivot) / (elbow[0] - 21.2)
    m[:, 6, :, :3] = arm
    m[:, 6, :, 3] -= 21.2 * (start - pivot) / (elbow[0] - 21.2)
    fore[:, :, 0] += (end - start - fore @ (wrist - elbow)) / (wrist[0] - elbow[0])
    m[:, 7, :, :3] = fore
    m[:, 7, :, 3] = start - fore @ elbow
    a, b = _rotation(arm), _rotation(fore)
    mid = _rotation(a + b)
    for i, r, t in zip(ARMS[0][1:-1], (_rotation(a + mid), mid, _rotation(mid + b)), (.25, .5, .75)):
        m[:, i, :, :3] = r
        m[:, i, :, 3] = (1 - t) * (m[:, 6] @ np.r_[elbow, 1]) + t * start - r @ elbow

    # The right fingers now have to fit under a more tightly folded elbow.
    hand = pose(axes @ [-.64, .79, .08], axes @ [-.62, -.32, -.83])
    q = Rotation.from_matrix(hand @ src[:, 32, :, :3].transpose(0, 2, 1))
    rot = Rotation.from_rotvec(q.as_rotvec() * tc.ease(f, 70, 79)[:, None]).as_matrix()
    right = src[:, 32] @ [-70.64872, -39.24, 142.54688, 1]
    shift = (origin + axes @ [9, 15, 2] - right) * tc.ease(f, 68, 77)[:, None]
    m[:, 31, :, 0] -= shift / 24.34757
    m[:, 31, :, 3] -= shift * 46.30115 / 24.34757
    move_hand(32, rot, right, right + shift)
    m[:69] = src[:69]
    return m


def fit_rear_choke_nape(paired, src):
    """Fit the final hold against the dressed athletes after support and grip passes."""
    # Same joint centres as the contact constraints in technique_contacts.limits.
    rest = np.zeros((33, 3))
    rest[6:9] = [[21.2, -39.24, 142.55], [46.30115, -40, 142.54688], [70.64873, -39.24, 142.54689]]
    rest[32] = rest[8] * [-1, 1, 1]
    m = _nape_guide(src)
    # Supply ten frames of lead-in for the velocity and acceleration terms.
    # Keep the entire opening clasp and release exactly as captured.
    m[60:] = _fit(paired, m[START:], rest, nape=True)[60 - START:]
    m[:60] = src[:60]
    # The final grip turns the right palm after the library-wide cuff fit.
    # Share that turn with the forearm, keeping the grip and elbow fixed.
    fit_wrist_roll(m[69:], SLUG, 32, np.array([-46.30115, -40, 142.54688]),
                   np.array([-70.64872, -39.24, 142.54688]))
    return m
