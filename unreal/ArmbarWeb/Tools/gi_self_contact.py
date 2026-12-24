"""Keep the free arm outside the wearer's body after the final gi drape."""

import copy
from itertools import product

import numpy as np
import technique_contacts as tc
from scipy import sparse

# In these holds a bent knee and a sleeve compete for the same space.
KNEE_ROOM = {
    "americana-armlock",
    "trap-roll-escape",
    "double-ankle-sweep",
    "straight-armlock-guard",
    "standing-headlock-defense",
    "triangle-choke",
}
TORSO_TURN = {"triangle-choke", "kimura-guard"}


class _Rows(tc.Rows):
    """Project joint constraints onto the moving anchors for this hold."""

    def __init__(self, link):
        super().__init__()
        self.link = link

    def build(self, size):
        matrix, rhs = super().build(self.link.shape[0])
        matrix = matrix @ self.link
        matrix.eliminate_zeros()
        use = matrix.tocsr().getnnz(axis=1) > 0
        return matrix[use], rhs[use]


def _sections(source, slug, *, legs=False):
    b = copy.copy(source)
    b.actions = list(source.actions)
    for actor in range(2):
        start = actor * b.count

        def pair(left, right, kind, start=start, actor=actor):
            for i, j in product(left, right):
                b.actions.append((start + i, start + j, kind, 0.68, actor, actor, "arm", kind))

        if legs or slug in KNEE_ROOM:
            # Keep the existing leg crossing as the arm slips past the knee.
            trousers = b.idx["leg"].reshape(2, 13)
            feet = b.idx["body"][:12].reshape(2, 6)
            left, right = [np.r_[foot, leg[:11]] for foot, leg in zip(feet, trousers)]
            pair(left[:12], right, "cross")
            pair(left[12:], right[:12], "cross")
            for leg in trousers:
                pair(leg[:2], leg[7:11], "fold")
        for k in range(2):
            arm = b.idx[f"s{k}"]
            hand = b.idx[f"p{k}"]
            # Skip the sewn shoulder and the lining shared with the cuff.
            # The fourth upper-arm ring can also reach the hem or cheek.
            # In Hip Toss it joins the rib panel during the turn. In
            # Elevator Sweep the head rests against the preceding ring.
            pair(arm[4:], b.idx["coat"], "trunk")
            pair(arm[3:4], b.idx["coat"][: 6 if slug == "hip-toss" else 7], "trunk")
            pair(arm[2 if slug == "elevator-sweep" else 3 :], b.idx["face"], "head")
            pair(arm[3:], b.idx["body"], "skin")
            pair(arm[3:], b.idx["leg"], "pants")
            pair(
                hand[:1],
                np.r_[b.idx["body"], b.idx["face"], b.idx["coat"], b.idx["leg"], b.idx[f"s{1 - k}"]],
                "wrist",
            )
            pair(hand[1:], arm[:5], "palm")
        pair(b.idx["s0"], b.idx["s1"], "across")

    b.pairs = np.array([r[:2] for r in b.actions], "i4")
    b.kinds = np.array([r[2] for r in b.actions])
    b.margins = np.array([r[3] for r in b.actions], "f")
    b.new = (np.arange(len(b.actions)) >= len(source.actions)) & ~np.isin(b.kinds, ["fold", "cross"])
    b.panel = np.isin(b.pairs % b.count, np.r_[b.idx["s0"], b.idx["s1"]])
    b.hand = np.isin(b.pairs % b.count, np.r_[b.idx["p0"], b.idx["p1"]]).any(1)
    return b


def _guidance(b, src):
    # Use one common way out for adjacent sections of a buried arm. The two
    # actors can fold different ways at the same time.
    seed = copy.copy(b)
    seed.kinds = np.where(b.new, "pair", "safe")
    i, j = b.pairs.T % b.count
    group = b.group.copy()
    group[b.idx["body"][12:]] = 1
    group[b.idx["coat"]] = 1
    group[b.idx["leg"]] = np.repeat([9, 12], 13)
    group[b.idx["body"][:12]] = np.repeat([9, 12], 6)
    for k in (0, 1):
        group[b.idx[f"s{k}"]] = 3 + 3 * k
        group[b.idx[f"p{k}"]] = 4 + 3 * k
    seed.region = (group[i] + 8 * (b.pairs[:, 0] // b.count)) * 16 + group[j]
    h = seed.seed(src)
    return h[b.new[h["pair"]]]


def clear_arms(paired, src, slug):
    b = _sections(paired.b, slug)
    # Keep trunk, head and legs together unless a tight fold needs the
    # additional movement. Both partners use the same frame clock.
    cols = [0, 3, 4, 5, 6, 7, 8]
    if slug in TORSO_TURN:
        cols = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    if slug in KNEE_ROOM:
        cols += [9, 10, 11, 12]
    points = np.eye(len(cols))[[cols.index(i) if i in cols else 0 for i in range(tc.N)]]
    link = sparse.kron(sparse.eye(2 * len(src)), np.kron(points, np.eye(3)), format="csc")
    cost = link.T @ tc.penalty(len(src)) @ link
    delta = np.zeros((len(src), 2, tc.N, 3))
    # Seed the correct side of the hold before solving the support planes.
    # Times are at 24 Hz and displacements in rig space are centimetres.
    seeded = slug in KNEE_ROOM or slug in TORSO_TURN
    time = np.arange(len(src))
    if slug == "double-ankle-sweep":
        w = np.exp(-0.5 * ((time - 126) / 9.0) ** 2)[:, None]
        delta[:, 0, 9] = w * [1, 10, -2]
        delta[:, 0, 4] = w * [0, -7, 1]
    if slug == "triangle-choke":
        w = (tc.ease(time, 155, 177) * (1 - tc.ease(time, 192, 211)))[:, None]
        end = tc.ease(time, 190, 210)[:, None]
        delta[:, 1, 2] = w * [-1, 1, 2]
        delta[:, 1, 6] = w * [1, -1, -5] + end * [-4, 1, 0]
        delta[:, 1, 7] = w * [1, -3, -8] + end * [-5, 1, 1]
    if slug == "straight-armlock-guard":
        w = np.exp(-0.5 * ((time - 93) / 11.0) ** 2)[:, None]
        delta[:, 0, 9] = w * [-1, 12, 0]
        delta[:, 0, 4] = w * [5, -6, -1]
    if slug == "kimura-guard":
        w = np.exp(-0.5 * ((time - 37) / 9.0) ** 2)[:, None]
        delta[:, 0, 7] = w * [9, 0, 2]
    if slug == "standing-headlock-defense":
        w = np.exp(-0.5 * ((time - 51) / 6.0) ** 2)[:, None]
        delta[:, 0, 11] = w * [-13, 0, 4]
        delta[:, 0, 7] = w * [6, -1, -3]
    angles = delta[:, :, cols]
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)

    before = b.detect(src, refine=4)
    cloth = tc.draped(b, src, slug)
    edges = []
    for h in [before, cloth]:
        edge = np.full((len(src), len(b.actions)), 0.077, "f")
        edge[:, b.kinds == "mat"] = -2.48
        at = h["f"], h["pair"]
        edge[at] = np.minimum(edge[at], h["gap"] - 0.001)
        edge[:, b.new] = 0.09
        edges.append(edge)
    grips = before[(b.kinds[before["pair"]] == "pair") & b.hand[before["pair"]] & (before["gap"] < 0.38)]
    gj = b.jac(grips)
    # First clear the underlying pose, then include the jacket as rendered.
    # Retain the inner surface where the hands, mat or two sleeves meet.
    drape_at = 5 if seeded or slug in ("hip-toss", "elevator-sweep") else 4
    for step in range(23):
        m = tc.deform(src, delta)
        inner = b.detect(m, refine=4) if step or seeded else before
        if step == 0:
            inner = np.r_[inner[~b.new[inner["pair"]]], _guidance(b, m)]
        if step < drape_at:
            contacts = [inner]
        else:
            contacts = [inner[raw[inner["pair"]]], tc.draped(b, m, slug)]
        h = np.concatenate(contacts)
        need = np.concatenate([edge[r["f"], r["pair"]] for edge, r in zip(edges, contacts)]) - h["gap"]
        if step >= drape_at and need.max(initial=0) < 0.047:
            speed = np.linalg.norm(np.diff(delta, axis=0), axis=-1)
            if speed.max(initial=0) > 7 or not np.isfinite(m).all():
                raise ValueError(f"{slug}: abrupt arm correction")
            return m
        rows, loss = _Rows(link), _Rows(link)
        use = np.flatnonzero(need > -0.6)
        active = h[use]
        rows.add(
            active["f"], b.jac(active), active["n"], need[use], np.where(b.new[active["pair"]], 1.0, 3.0)
        )
        if slug == "triangle-choke":
            # Let the defending shoulder drop under the chin and turn
            # away from the neck as the legs close around that arm.
            ref = delta.copy()
            ref[:, 1, 6] -= w * [0.5, -0.5, -4.7] + end * [-4, 1, 0]
            tc.holds(loss, delta, None, slug, m)
            tc.limits(m, ref, rows, loss)
        else:
            tc.limits(m, delta, rows, loss)
        if seeded:
            paired.cloth.fit(rows, m)
        if len(grips):
            offset = np.einsum("raj,rajk->rk", gj, delta[grips["f"]])
            for axis in np.eye(3):
                loss.add(grips["f"], gj, axis[None], -offset @ axis, 2.0)
        if slug == "hip-toss":
            tc.sleeve_grip(rows, paired.cloth.folder, m)
        change = tc.advance(cost, angles, rows, loss, min(11, step + 2)) - angles
        angles += tc.limit_motion(change, 5 if step < 5 else 1.8)
        delta = (link @ angles.ravel()).reshape(delta.shape)
    raise ValueError(f"{slug}: unresolved arm contact at frame {h['f'][need.argmax()]}")
