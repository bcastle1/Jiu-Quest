"""Keep bent sleeves outside the wearer's belt in the final paired poses."""

import copy

import numpy as np
from scipy import sparse

import technique_contacts as tc

# These takes fold a forearm across the wrap, knot, tails or rank stripes.
CROSS_WAIST = {
    "americana-armlock", "double-ankle-sweep", "elbow-escape-fish-hook",
    "guillotine-choke", "guillotine-defense", "headlock-escape-2", "hook-sweep",
    "kimura-guard", "rear-naked-choke", "straight-armlock-mount", "trap-roll-punch-block",
}
# At these holds the lining at the elbow also presses the floor or a hand.
LINING = {"elbow-escape-fish-hook", "guillotine-choke", "guillotine-defense", "trap-roll-punch-block"}


def _panels(source, release):
    b = copy.copy(source)
    sleeves = np.r_[b.idx["s0"], b.idx["s1"]]
    active = set(sleeves)
    b.actions = [
        row for row in source.actions
        if release or row[0] % b.count in active
        or (row[1] >= 0 and row[1] % b.count in active)
    ]
    # pieces() appends three belt cells and the stripe cell before the patches.
    for actor in range(2):
        start = actor * b.count
        for s in sleeves:
            for j in b.idx["coat"][-5:-1]:
                b.actions.append((s + start, j + start, "wrap", .55, actor, actor, "sleeve", "belt"))
    b.pairs = np.array([r[:2] for r in b.actions], "i4")
    b.kinds = np.array([r[2] for r in b.actions])
    b.margins = np.array([r[3] for r in b.actions], "f")
    return b


def _motion(count, release):
    # Normally just move the two elbows. The rolling guillotine traps one
    # forearm inside the torso. Let both partners make room while the head,
    # trunk and legs travel together, retaining the lower-body fit.
    if release:
        points = np.eye(7)[[0, 0, 0, 1, 2, 3, 4, 5, 6, 0, 0, 0, 0]]
    else:
        points = np.eye(tc.N)[:, [4, 7]]
    return sparse.kron(sparse.eye(2 * count), np.kron(points, np.eye(3)), format="csc")


class _Rows(tc.Rows):
    def __init__(self, link):
        super().__init__()
        self.link = link

    def build(self, size):
        matrix, rhs = super().build(self.link.shape[0])
        matrix = matrix @ self.link
        matrix.eliminate_zeros()
        use = matrix.tocsr().getnnz(axis=1) > 0
        return matrix[use], rhs[use]


def _guide_elbow(src):
    # Start the second fighter's elbow on the outside of the knot during
    # the turn. Use the two spine weights of the actual belt in centimetres.
    from gi_waist import SPINE

    t = np.clip((np.arange(len(src)) - 160) / 17, 0, 1)
    spine = round(SPINE, 5)
    base = src[:, 67] * spine + src[:, 66] * (1 - spine)
    axis = base[:, :, :3]
    elbow = src[:, 72] @ [46.301, -40, 142.54, 1]
    pivot = base @ [0, -34.427, 102, 1]
    local = (np.linalg.inv(axis) @ (elbow - pivot)[:, :, None])[:, :, 0]
    seed = np.array([22., 15., 6.]) - local
    seed[:, 0] = np.maximum(0, seed[:, 0])
    return (axis @ seed[:, :, None])[:, :, 0] * t[:, None]


def clear_wrap(paired, src, slug):
    if slug not in CROSS_WAIST:
        return src
    release = slug == "guillotine-defense"
    lining = slug in LINING
    b = _panels(paired.b, release)
    link = _motion(len(src), release)
    cost = link.T @ tc.penalty(len(src)) @ link
    delta = np.zeros((len(src), 2, tc.N, 3))
    sleeves = np.isin(b.pairs % b.count, np.r_[b.idx["s0"], b.idx["s1"]])
    hand = np.isin(b.pairs % b.count, np.r_[b.idx["p0"], b.idx["p1"]]).any(1)
    raw = ~sleeves.any(1) | (b.kinds == "mat") | hand
    if slug in {"elbow-escape-fish-hook", "trap-roll-punch-block"}:
        # Crossed forearms also need room for both inner elbow rings.
        raw |= sleeves.all(1)

    def detect(m):
        panels = tc.draped(b, m, slug)
        if not lining:
            return [panels]
        inner = b.detect(m, refine=4)
        return [panels, inner[raw[inner["pair"]]]]

    # Preserve close contacts from the paired solve while making room at
    # the belt. Use the draped surface for every frame, including wrist roll.
    prior = detect(src)
    edges = []
    for hits in prior:
        edge = np.full((len(src), len(b.actions)), .085 if lining else .05, "f")
        edge[:, b.kinds == "mat"] = -2.43 if lining else -2.48
        at = hits["f"], hits["pair"]
        edge[at] = np.minimum(edge[at], hits["gap"] - .002)
        edge[:, b.kinds == "wrap"] = .085 if lining else .08
        edges.append(edge)
    if release:
        delta[:, 1, 4] = _guide_elbow(src)
    angles = delta[:, :, [0, 3, 4, 5, 6, 7, 8] if release else [4, 7]]
    steps = 19 if release else (11 if lining else 8)
    for step in range(steps + 1):
        m = tc.deform(src, delta)
        contacts = detect(m) if step or release else prior
        h = np.concatenate(contacts)
        need = np.concatenate([e[r["f"], r["pair"]] for r, e in zip(contacts, edges)]) - h["gap"]
        if need.max(initial=0) < (.046 if lining else .04):
            return m
        if step == steps:
            raise ValueError(f"{slug}: unresolved sleeve pressure at frame {h['f'][need.argmax()]}")
        use = np.flatnonzero(need > (-.68 if lining else -.9))
        active = h[use]
        rows, loss = _Rows(link), _Rows(link)
        weights = np.where(b.kinds[active["pair"]] == "wrap", 1, 3 if lining else 4)
        rows.add(active["f"], b.jac(active), active["n"], need[use], weights)
        tc.limits(m, delta, rows, loss)
        change = tc.advance(cost, angles, rows, loss, step + 3) - angles
        radius = (4. if step < 5 else 1.5) if lining else (3. if step < 3 else 1.)
        angles += tc.limit_motion(change, radius)
        delta = (link @ angles.ravel()).reshape(delta.shape)
