"""Keep both sides of the Kimura figure four closed during the hip turn."""

import numpy as np
import technique_contacts as tc
from gi_contact import CLOTH_SLOTS, unit
from gi_fingers import Fingers
from gi_self_contact import _Rows, _sections
from library_motion import turn
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_wrist_grips import _wrist_contacts


def _aim(rig, m, reach):
    """Roll the palms over the captured wrists and make room under the fingers."""
    def wrist(j):
        x = 70.64873 if j == 8 else -70.64873
        return m[:, j] @ [x, -39.24, 142.54689, 1]

    # Left captures the partner's right wrist. Right follows the lead's
    # left wrist, so each hand turns about its own cuff before the solve.
    for hand, target, share in ((8, 97, .55), (32, 8, .05)):
        pivot = wrist(hand)
        sign = 1 if target == 8 else -1
        elbow = m[:, target-1] @ [sign * 46.30115, -40, 142.547, 1]
        across = unit(.5 * unit(elbow - wrist(target)) - .5 * sign * m[:, target, :, 0])
        q = turn(m[:, hand, :, 1], across, 56)
        angle = Rotation.from_matrix(q).as_rotvec() * share * reach[:, None]
        rotation = Rotation.from_rotvec(angle).as_matrix()
        ids = [j for j in range(hand, hand + 21) if j not in CLOTH_SLOTS]
        group = m[:, ids].astype(float)
        group[..., 3] -= pivot[:, None]
        group = rotation[:, None] @ group
        group[..., 3] += pivot[:, None]
        m[:, ids] = group

    curl = np.zeros((len(m), 4, 5))
    curl[:, 0] = reach[:, None] * np.radians([-8, -64, -64, -64, -5])
    curl[:, 1] = reach[:, None] * np.radians([-14, -10, -10, -10, -35])
    Fingers(rig).flex(m, curl)

    # The right hand lands diagonally. Measure each target in the hand's
    # own frame to let the two grips travel and roll with the trapped arm.
    capture = wrist(97) - wrist(8) - m[:, 8, :, :3] @ [6.3, -1.2, -5.5]
    lock = wrist(8) - wrist(32) - m[:, 32, :, :3] @ [-10, 5, -5]
    return capture, lock


def fit(rig, paired, src):
    """Restore the two contacts after clearance, retaining the original entry."""
    start = 153
    pose = src[start:].copy()
    t = np.arange(start, len(src))
    frames = np.arange(len(t))
    reach = tc.ease(t, 158, 171)
    capture, lock = _aim(rig, pose, reach)

    # Only the three moving elbow/wrist pairs can follow these targets.
    cols = [4, 5, 7, 8, tc.N + 7, tc.N + 8]
    link = sparse.kron(sparse.eye(len(t)), np.kron(np.eye(2*tc.N)[:, cols], np.eye(3)), format="csc")
    cost = link.T @ tc.penalty(len(t)) @ link
    x = np.zeros((len(t), len(cols), 3))
    x[:, 1] = reach[:, None] * (.55 * capture - .32 * lock)
    x[:, 3] = x[:, 1] + reach[:, None] * lock
    x[:, 5] = x[:, 1] - reach[:, None] * capture
    x[:, ::2] = x[:, 1::2] * .27
    x[:, 2:4] *= .38

    b = _sections(paired.b, "kimura-guard")
    i, j = b.pairs.T
    left, right = b.idx["p0"], b.idx["p1"]
    trapped = np.isin(i, left[3:7]) & np.isin(j, b.count + right[1:3])
    own = np.isin(i, left[1:3]) & np.isin(j, right[3:6])
    b.margins[trapped | own] = 13
    raw = ~b.panel.any(1) | b.hand | b.panel.all(1)
    wrist = np.isin(b.pairs % b.count, np.r_[left[1:3], right[1:3]]).any(axis=1)
    for step in range(8):
        d = (link @ x.ravel()).reshape(len(t), 2, tc.N, 3)
        m = tc.deform(pose, d)
        h = b.detect(m, refine=4)
        if step >= 4:
            # Fit both the base skin and the rounded viewer wrists. Keep
            # sleeve pressure on the original timeline when posing the tail.
            skin = np.r_[_wrist_contacts(b, m), _wrist_contacts(b, m, left=True)]
            h = np.r_[h[raw[h["pair"]]], tc.draped(b, m, "kimura-guard", start), skin[wrist[skin["pair"]]]]
        h = h[b.kinds[h["pair"]] != "mat"]
        jac = b.jac(h)
        active = np.abs(jac.reshape(len(h), -1)[:, cols]).sum(1) > .0001
        h, jac = h[active], jac[active]
        rows, loss = _Rows(link), _Rows(link)
        near = h["gap"] < .8
        rows.add(h["f"][near], jac[near], h["n"][near], .11 - h["gap"][near].astype(float), 2)
        tc.limits(m, d, rows, loss)
        for a, c, goal in ((5, tc.N + 8, capture), (8, 5, lock)):
            pair = np.zeros((len(t), 2*tc.N))
            pair[:, a], pair[:, c] = 1., -1.
            error = goal - np.einsum("fj,fjk->fk", pair, d.reshape(len(t), 2*tc.N, 3))
            for axis in np.eye(3):
                loss.add(frames, pair, axis[None], error @ axis, 7 * reach)

        # Follow the nearest patch on each wrist as the fingers settle.
        # Other patches remain subject to clearance and fabric constraints.
        paired.cloth.fit(rows, m)
        for target, lo, hi in ((trapped, 162, 168), (own, 160, 171)):
            ids = np.flatnonzero(target[h["pair"]] & (t[h["f"]] >= lo))
            order = ids[h["gap"][ids].argsort()]
            best = order[np.unique(h["f"][order], return_index=True)[1]]
            f = h["f"][best]
            loss.add(f, jac[best], h["n"][best], .15 - h["gap"][best], 21 * tc.ease(t[f], lo, hi))

        change = tc.advance(cost, x, rows, loss, step + 2) - x
        peak = np.maximum(.01, np.linalg.norm(change, axis=-1).max(1))
        x += change * np.minimum(1., 3 / peak)[:, None, None]
        x *= tc.ease(t, start, 161)[:, None, None]

    result = src.copy()
    result[start:] = tc.deform(pose, (link @ x.ravel()).reshape(len(t), 2, tc.N, 3))
    return result
