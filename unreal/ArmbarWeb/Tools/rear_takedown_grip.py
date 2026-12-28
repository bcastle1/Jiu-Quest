"""Fit the Rear Takedown's hooked fingers in one moving grip frame (cm)."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_contact import unit
from gi_fingers import BONES
from scipy import sparse
from scipy.spatial.transform import Rotation
from source_holds import _joint, _rest
from technique_cuffs import share_wrist_twist
from technique_holds import _groups
from technique_wrist_grips import _wrist_contacts

SLUG = "rear-takedown"
RELEASE = 75


def clasp(
    rest, *, curl=1.0, x=11.15, y=0.25, z=4.57, thumb=(0, -25, -6), bend=(33, 69, 66), swing=0, tilt=0, roll=0
):
    """Oppose the four fingers. The two thumbs stay outside the hooks."""
    m = np.zeros((65, 3, 4))
    turn = Rotation.from_euler("xyz", [roll, tilt, swing], degrees=True).as_matrix()
    for k, (w, sign) in enumerate([(8, 1), (32, -1)]):
        # Left hand palm down, right hand palm up. Keep the skin's real
        # knuckle spacing and phalange lengths, including the little finger.
        m[w, :, :3] = turn @ np.diag([-1, -sign, sign])
        m[w, :, 3] = np.array([x, -y, z]) * sign - m[w, :, :3] @ rest[w]
        for digit, ids in enumerate(BONES[k]):
            for i, j in enumerate(ids):
                parent = w if i == 0 else j - 1
                if digit == 4:
                    angle = np.array(thumb) * [1, sign, sign] if not i else [0, 0, -sign * 6]
                    r = Rotation.from_euler("xyz", angle, degrees=True)
                else:
                    r = Rotation.from_euler("y", sign * bend[i] * curl, degrees=True)
                m[j, :, :3] = m[parent, :, :3] @ r.as_matrix()
                m[j, :, 3] = m[parent] @ np.r_[rest[j], 1] - m[j, :, :3] @ rest[j]
    return m


def _guide(rig, src):
    rest = _rest(rig)
    f = np.arange(len(src))
    left, right = (_joint(src, rest, j) for j in (8, 32))
    middle = (left + right) / 2
    elbows = (_joint(src, rest, 7) + _joint(src, rest, 31)) / 2
    x = unit(left - right)
    z = unit(np.cross(x, middle - elbows))
    y = np.cross(z, x)
    frame = np.stack((x, y, z), axis=-1)
    floor = tc.ease(f, 36, 45) * tc.ease(f, 79, 74)
    # Rotate the linked hands as the partner lands on them.
    frame = frame @ Rotation.from_euler("y", (19.0 - 2 * floor)[:, None], degrees=True).as_matrix()
    frame = (
        frame
        @ Rotation.from_euler(
            "z", (11.3 + 1.7 * tc.ease(f, 69, 66))[:, None] * floor[:, None], degrees=True
        ).as_matrix()
    )
    middle += y * (4.7 + 0.3 * floor)[:, None]
    # As the partner rolls onto the clasp, make room under the ribs
    # for the thickness of the two hands. The knees and feet keep their
    # original supports. The clearance solver settles the dressed pose.
    raise_body = tc.ease(f, 35, 45) * tc.ease(f, 82, 74)
    lift = np.zeros((len(src), 2, tc.N, 3))
    lift[:, :, 1:9, 2] = raise_body[:, None, None] * 5.5
    lift[:, :, 0, 2] = raise_body[:, None] * 1.7
    lift[:, :, 2, 2] = raise_body[:, None] * 1.9
    lift[:, 1, 3:9, 2] = raise_body[:, None] * 2.5
    m = tc.deform(src, lift)
    middle[:, 2] += 5.5 * raise_body
    left, right = (_joint(m, rest, j) for j in (8, 32))
    src = m.copy()
    lock = tc.ease(f, 81, RELEASE - 1)
    ref = clasp(rest)
    for k, (w, before) in enumerate([(8, left), (32, right)]):
        ids = np.r_[w, BONES[k].ravel()]
        target = frame @ (ref[w] @ np.r_[rest[w], 1]) + middle
        # Ease the hands apart for the post while keeping each cuff sewn
        # to its wrist and rotating every finger at its own pivot.
        target += (1 if not k else -1) * z * (tc.ease(f, 74, 75) * 3)[:, None]
        end = before + (target - before) * lock[:, None]
        for j in ids:
            old = src[:, j, :, :3].astype(float)
            delta = Rotation.from_matrix(frame @ ref[j, :, :3] @ old.transpose(0, 2, 1))
            r = Rotation.from_rotvec(delta.as_rotvec() * lock[:, None]).as_matrix() @ old
            aim = end + frame @ (ref[j] @ np.r_[rest[j], 1] - ref[w] @ np.r_[rest[w], 1])
            point = _joint(src, rest, j)
            pivot = aim if j == w else (point + (aim - point) * lock[:, None])
            m[:, j, :, :3] = r
            m[:, j, :, 3] = pivot - r @ rest[j]
        shift = (end - before) / (rest[w, 0] - rest[w - 1, 0])
        m[:, w - 1, :, 0] += shift
        m[:, w - 1, :, 3] -= shift * rest[w - 1, 0]
    m[82:] = src[82:]
    return m


def fit(rig, paired, src):
    ref = _guide(rig, src)[:86]
    # Distribute the underhand rotation into the right sleeve.
    twist = ref.copy()
    share_wrist_twist(rig, twist, SLUG)
    ref[:81, 31] = twist[:81, 31]
    b = sc._sections(paired.b, SLUG)
    f = np.arange(len(ref))
    # Hold the planted ankles fixed. Keep the partner's hands together
    # while the surrounding sleeves and upper bodies yield to contact.
    # One shared translation keeps the fingers hooked through the roll.
    cols = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 24]
    mapping = np.eye(2 * tc.N)[:, cols]
    mapping[21] = mapping[18]
    locked = mapping.copy()
    locked[8] = locked[5]
    link = sparse.block_diag(
        [np.kron(locked if i < RELEASE else mapping, np.eye(3)) for i in f], format="csc"
    )
    cost = link.T @ tc.penalty(len(f)) @ link
    cost += sparse.diags(np.repeat(tc.ease(f, 77, 85) ** 2 * 5000, len(cols) * 3))
    x = np.zeros((len(ref), len(cols), 3))
    a, other = b.pairs.T
    left, right = _groups(b, "ALhand"), _groups(b, "ARhand")
    clasped = (np.isin(a, left) & np.isin(other, right)) | (np.isin(a, right) & np.isin(other, left))
    chest = np.isin(other, _groups(b, "Bchest"))
    contact = [chest & np.isin(a, hand) for hand in (left, right)]
    b.margins = b.margins.copy()
    b.margins[contact[0] | contact[1]] = 14
    b.margins[clasped] = 4
    hook = np.isin(a, _groups(b, "ARfoot")) & np.isin(other, b.idx["leg"][:13] + b.count)
    b.margins[hook] = 10
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    for step in range(30):
        d = (link @ x.ravel()).reshape(len(ref), 2, tc.N, 3)
        m = tc.deform(ref, d)
        h = b.detect(m, refine=4)
        if step >= 6:
            h = np.concatenate([h[raw[h["pair"]]], tc.draped(b, m, SLUG), _wrist_contacts(b, m, left=None)])
        jac = b.jac(h)
        act = (np.abs(jac.reshape(len(h), -1) @ mapping).sum(axis=1) > 1e-5) & (
            ~clasped[h["pair"]] | (h["f"] >= RELEASE)
        )
        h, jac = h[act], jac[act]
        rows, loss = sc._Rows(link), sc._Rows(link)
        need = np.where(b.kinds[h["pair"]] == "mat", -2.45, 0.09) - h["gap"]
        need[clasped[h["pair"]]] += 1.75
        foot = (b.kinds[h["pair"]] == "mat") & np.isin(a[h["pair"]], b.idx["leg"][:2])
        need[foot] -= 0.24
        use = need > -0.62
        rows.add(h["f"][use], jac[use], h["n"][use], need[use], 6)
        tc.limits(m, d, rows, loss)
        paired.cloth.fit(rows, m)
        # Preserve the paired knees on the mat.
        for actor in range(2):
            for anchor in [9, 11]:
                j = np.zeros((len(m), 2, tc.N))
                j[:, actor, anchor] = 1
                loss.add(f, j, np.array([[0, 0, 1]]), -d[:, actor, anchor, 2], 10)
        for actor in range(2):
            for anchor in [0, 2]:
                j = np.zeros((len(m), 2, tc.N))
                j[:, actor, anchor] = 1
                loss.add(f, j, np.array([[0, 0, 1]]), -d[:, actor, anchor, 2], 4)
        j = np.zeros((len(m), 2, tc.N))
        j[:, 0, 9] = 1
        rows.add(
            f, j, np.array([[0, 0, -1]]), d[:, 0, 9, 2] + 0.53 * tc.ease(f, 70, 74) * tc.ease(f, 80, 76), 2.0
        )
        j = np.zeros((len(m), 2, tc.N))
        j[:, 1, 9] = 1
        rows.add(
            f, j, np.array([[0, 0, -1]]), d[:, 1, 9, 2] + 0.76 * tc.ease(f, 34, 37) * tc.ease(f, 42, 38), 2.0
        )
        for mask, last in zip(contact + [hook], (76, 77, 85)):
            ids = np.flatnonzero(mask[h["pair"]])
            order = ids[h["gap"][ids].argsort()]
            take = order[np.unique(h["f"][order], return_index=True)[1]]
            t = h["f"][take]
            w = tc.ease(t, 57, 66) * tc.ease(t, last + 3, last)
            if last == 85:
                w = tc.ease(t, 69, 73)
            loss.add(t, jac[take], h["n"][take], 0.18 - h["gap"][take], 40 * w)
            required = w >= 0.9999
            rows.add(
                t[required],
                jac[take][required],
                -h["n"][take][required],
                h["gap"][take][required] - (0.85 if last == 85 else 0.34),
                1.3,
            )
        # The visible floor is at -3 cm. The contact proxy includes
        # an envelope around every haircut. Keep the final submillimetre
        # allowance on that proxy separate from the mat check.
        floor = b.kinds[h["pair"]] == "mat"
        if step >= 16 and need[~floor].max() < 0.108 and h["gap"][floor].min() > -2.97:
            out = src.copy()
            out[: len(m)] = m
            # At the shoulder transfer, the outer pad of the lower hand
            # sits slightly behind its convex proxy. Settle the entire
            # clasp another 1.6 mm onto the jacket, retaining both hooks.
            settle = np.zeros((len(src), 2, tc.N, 3))
            frames = np.arange(len(src))
            weight = tc.ease(frames, 63, 66) * tc.ease(frames, 69, 66)
            settle[:, 0, 5] = settle[:, 0, 8] = weight[:, None] * [-0.085, -0.03, 0.132]
            return tc.deform(out, settle)
        delta = tc.advance(cost, x, rows, loss, step + 1) - x
        size = np.linalg.norm(delta, axis=-1).max(1)
        x += (1 if step < 8 else 0.45) * delta * np.minimum(1.0, 3 / np.maximum(0.01, size))[:, None, None]
    raise ValueError("Unresolved gi contact in the rear takedown")
