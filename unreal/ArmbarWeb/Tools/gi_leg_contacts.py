"""Separate each athlete's own crossed legs in the final paired study palette."""

import copy
from itertools import product

import numpy as np

import technique_contacts as tc


def _sections(base):
    """Keep the shared support planes and add same-actor leg contacts."""
    b = copy.copy(base)
    feet = b.idx["body"][:12].reshape(2, 6)
    legs = b.idx["leg"].reshape(2, 13)
    # The first four jacket sections follow the thigh at the skirt.
    moving = np.r_[feet.ravel(), legs.ravel(), b.idx["coat"][:4]]
    b.actions = [row for row in base.actions if row[0] % b.count in moving
                 or (row[1] >= 0 and row[1] % b.count in moving)]

    # The cloth cells in gi_hair.pieces include the corners of every triangle
    # in an 8 cm band. The first six bands reach the knee and the first two
    # contain the entire cuff and its lining. Stop before the common seat.
    lower = [np.r_[foot, leg[:11]] for leg, foot in zip(legs, feet)]
    for actor in range(2):
        offset = actor * b.count
        for i, x in enumerate(lower[0]):
            for j, y in enumerate(lower[1]):
                if min(i, j) < 12:  # six foot cells and six trouser cells
                    b.actions.append((x+offset, y+offset, "cross", .8, actor, actor, "leg", "leg"))
        for leg in legs:
            for x, y in product(leg[:2], leg[7:11]):
                b.actions.append((x+offset, y+offset, "fold", .8, actor, actor, "leg", "leg"))
    b.pairs = np.array([r[:2] for r in b.actions], "i4")
    b.kinds = np.array([r[2] for r in b.actions])
    b.margins = np.array([r[3] for r in b.actions], "f")
    i, j = b.pairs.T % b.count
    b.region = b.group[i] * 16 + b.group[j]
    return b


def _leg_columns(actors):
    # Each paired-contact pose has nine upper-body anchors followed by
    # left knee, left ankle, right knee, right ankle. Only these four move.
    return np.tile(np.repeat(np.arange(tc.N) >= 9, 3), actors)


class _LegRows(tc.Rows):
    def build(self, size):
        actors = size // 12
        matrix, rhs = super().build(actors * tc.N * 3)
        matrix = matrix[:, _leg_columns(actors)]
        matrix.eliminate_zeros()
        use = matrix.tocsr().getnnz(axis=1) > 0
        return matrix[use], rhs[use]


class LegContacts:
    def __init__(self, paired):
        self.b = _sections(paired.b)
        self.cloth = paired.cloth

    def fit(self, src, slug):
        b = self.b
        original = b.detect(src, refine=4)
        kind = b.kinds[original["pair"]]
        # Keep a planted ankle and any existing close grip at least as clear
        # as they were after the paired solve. The original skeleton, mat
        # limits and all unmodified contact planes are in Unreal centimetres.
        minimum = np.full((len(src), len(b.actions)), .07, "f")
        minimum[:, b.kinds == "mat"] = -2.48
        minimum[:, b.kinds == "fold"] = .05
        fixed = np.isin(kind, ["mat", "own"])
        indices = original["f"][fixed], original["pair"][fixed]
        minimum[indices] = np.minimum(minimum[indices], original["gap"][fixed] - .001)

        free = _leg_columns(len(src) * 2)
        cost = tc.penalty(len(src))[free][:, free]
        delta = np.zeros((len(src), 2, tc.N, 3))
        legs = delta[:, :, 9:]
        if slug == "elbow-escape-fish-hook":
            # Guide the near foot over the other shin before it tucks under
            # the partner. Without this seed the preferred side can switch
            # in one frame at the middle of the hook.
            t = (np.arange(len(src)) - 52) / 7.5
            legs[:, 0] = np.exp(-.5*t*t)[:, None, None] * np.array(
                [[6, 2, 0], [-5, -10, 3], [5, 1, 5], [-8, -8, 19]]
            )

        for step in range(18):
            m = tc.deform(src, delta)
            if step == 0 and slug not in ("elbow-escape-fish-hook", "kimura-guard"):
                # Choose a common route out of each interlocked pair of
                # shins. A folded guard already has an authored side.
                seed = copy.copy(b)
                seed.kinds = np.where(b.kinds == "cross", "pair", "safe")
                start = seed.seed(m)
                hits = np.r_[start[b.kinds[start["pair"]] == "cross"], original[kind != "cross"]]
            else:
                hits = b.detect(m, refine=4)
            p, f = hits["pair"], hits["f"]
            labels = b.kinds[p]
            need = minimum[f, p] - hits["gap"]
            if need.max(initial=0) < .025 and (step == 0 or step >= 4):
                break
            rows = _LegRows()
            use = np.flatnonzero(need > -.5)
            strength = np.where(labels == "fold", .55, np.where(labels == "cross", 1, 4))
            rows.add(f[use], b.jac(hits[use]), hits["n"][use], need[use], strength[use])
            loss = _LegRows()
            tc.limits(m, delta, rows, loss)
            self.cloth.fit(rows, m)
            change = tc.advance(cost, legs, rows, loss, step+2) - legs
            legs += tc.limit_motion(change, 4. if step < 6 else 1.6)

        speed = np.linalg.norm(np.diff(legs, axis=0), axis=-1)
        if not np.isfinite(m).all() or speed.max(initial=0) > 7:
            raise ValueError(f"{slug}: abrupt knee or ankle correction")
        contacts = b.detect(m, refine=4)
        bad = contacts[np.isin(b.kinds[contacts["pair"]], ["pair", "cross", "fold"]) & (contacts["gap"] < 0)]
        if len(bad):
            raise ValueError(f"{slug}: unresolved lower-leg contact at frame {bad[0]['f']}")
        return m
