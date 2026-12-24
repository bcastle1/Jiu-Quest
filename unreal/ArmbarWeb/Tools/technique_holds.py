"""Maintain hand and leg contact through the sustained holds of paired takes."""

import copy

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from gi_contact import CLOTH_SLOTS, unit
from scipy import sparse
from scipy.spatial.transform import Rotation
from technique_wrist_grips import _wrist_contacts

# Where the wrists fold against a partner, constrain the thickened
# surface as well as the underlying skin. Times are inclusive.
WRAPS = {
    "straight-armlock-guard": (False, 110, 125),
    "trap-roll-punch-block": (True, 148, 162),
    "triangle-choke": (False, 0, 60),
}

# Contact intervals on the original 24 fps clock. A, B denote the lead
# and partner. L, R identify the anatomical hand in each role.
HOLDS = {
    "rear-takedown": [("BL", "BRhand", 49, 76), ("BL", "BRhand", 91, 104)],
    "double-leg-takedown": [("AL", "ARhand", 170, 186)],
    "guillotine-choke": [("AL", "ARhand", 28, 39)],
    "guillotine-defense": [("AL", "BRwrist", 184, 210)],
    "straight-armlock-guard": [("AR", "BRfore", 110, 127), ("AL", "ARhand", 118, 127)],
    "trap-roll-punch-block": [("AL", "BRupper", 145, 167), ("AR", "Bchest", 96, 115)],
    "triangle-choke": [
        ("AL", "BRfore", 0, 44),
        ("AR", "BRfore", 47, 78),
        ("AL", "ARhand", 220, 256),
        ("AR", "Bhead", 227, 256),
    ],
    "elbow-escape-fish-hook": [("AR", "Bchest", 91, 111), ("AR", "Bchest", 140, 161)],
    "standing-headlock-defense": [("BL", "BRhand", 92, 144)],
}


def _groups(b, part):
    side = int(part[1] == "R")
    group = b.idx["p" + str(side)]
    ids = {
        "hand": group[2:],
        "wrist": group[1:4],
        "cuff": group[1:3],
        "foot": b.idx["body"][side * 6 : side * 6 + 6],
        "heel": b.idx["body"][side * 6 : side * 6 + 2],
        "toes": b.idx["body"][side * 6 + 2 : side * 6 + 5],
        "shin": b.idx["leg"][side * 13 : side * 13 + 6],
        "calf": b.idx["leg"][side * 13 + 2 : side * 13 + 6],
        "knee": b.idx["leg"][side * 13 + 4 : side * 13 + 8],
        "hip": b.idx["leg"][side * 13 + 9 : side * 13 + 12],
        "leg": b.idx["leg"][side * 13 : side * 13 + 12],
        "waist": np.r_[b.idx["coat"][:6], b.idx["coat"][13:]],
        "jacket": b.idx["coat"][:13],
        "arm": b.idx["s" + str(side)][1:],
        "ankle": b.idx["leg"][side * 13 : side * 13 + 4],
        "thigh": b.idx["leg"][side * 13 + 5 : side * 13 + 12],
        "belt": np.r_[b.idx["coat"][:5], b.idx["coat"][13:]],
        "upper": b.idx["s" + str(side)][2:6],
        "fore": b.idx["s" + str(side)][5:],
        "head": np.r_[b.idx["face"], b.idx["hair"]],
        "chest": b.idx["coat"][3:13],
    }
    return ids[part[2:] if len(part) > 2 and part[1] in "LR" else part[1:]] + int(part[0] == "B") * b.count


def _cover_head(src):
    # Settle the left hand toward the back of the right as it covers the head.
    start = 208
    part = src[start:]
    wrist = part[:, 8]
    pivot = wrist @ np.array([70.64873, -39.24, 142.54689, 1])
    idx = [j for j in range(8, 29) if j not in CLOTH_SLOTS]
    hand = part[:, idx].astype(float)
    hand[:, :, :, 3] -= pivot[:, None]
    f = np.arange(start, len(src))
    angle = 0.33 * tc.ease(f, 219, 226) * tc.ease(f, 252, 239)
    axis = unit(wrist[:, :, 1]) * 0.50 - unit(wrist[:, :, 2]) * angle[:, None]
    turn = Rotation.from_rotvec(axis * tc.ease(f, start, 221)[:, None])
    hand = turn.as_matrix()[:, None] @ hand
    hand[:, :, :, 3] += pivot[:, None]
    part[:, idx] = hand


def _fit_triangle_ankle(poses):
    """Round the lead's right shin as it comes over the shoulder."""
    f = np.arange(len(poses))
    shin = poses[:, 61]
    knee = np.array([-11.43051, -36.31002, 51.23683])
    ankle = np.array([-11.43051, -41.45003, 5.64683])

    # The paired contact solve shears the cuff nearly flat against the back.
    # Recover part of its perpendicular section while retaining the leg's roll.
    axis = unit(knee - ankle)
    radial = np.column_stack(([1.0, 0.0, 0.0], np.cross(axis, [1.0, 0.0, 0.0])))
    basis = shin[:, :, :3].astype(float)
    direction = unit(basis @ axis)
    x, y = (basis @ radial).transpose(2, 0, 1)
    along = (x * direction).sum(axis=1, keepdims=True)
    u = unit(x - along * direction + np.cross(y, direction))
    section = np.stack([u, np.cross(direction, u)], axis=2)
    change = 0.34 * (section - basis @ radial) @ radial.T

    # Ease the cuff over the jacket, then clear the fingers as the grip
    # closes. Keep the knee fixed and move the foot and toes together
    # by the same offset as the ankle pivot, in Unreal centimetres.
    shoulder = tc.ease(f, 173, 189) * tc.ease(f, 206, 195)
    clearance = [1.8, -0.4, 2.1] + shoulder[:, None] * [-0.7, 1.7, -0.6]
    weight = tc.ease(f, 144, 178)
    change[:, :, 2] -= clearance / (knee[2] - ankle[2])
    change *= weight[:, None, None]
    shin[:, :, :3] += change
    shin[:, :, 3] -= change @ knee
    poses[:, 62:64, :, 3] += weight[:, None, None] * clearance[:, None]


def fit_holds(paired, src, slug):
    if slug not in HOLDS:
        return src
    if slug == "triangle-choke":
        # The wrist capture and head control are independent, separated by
        # the leg transfer. Leave the release free of hand constraints.
        result = _solve(paired, src, slug, HOLDS[slug][:2])
        # Smooth the one-frame right ankle spike as the legs lock. Keep
        # the knee and cloth controls and the adjacent poses unchanged.
        result[193, 61:64] = 0.5 * src[193, 61:64] + 0.25 * (src[192, 61:64] + src[194, 61:64])
        _cover_head(result)
        result = _solve(paired, result, slug, HOLDS[slug][2:])
        _fit_triangle_ankle(result)
        return result
    return _solve(paired, src, slug, HOLDS[slug])


def _solve(
    paired,
    src,
    slug,
    windows,
    *,
    wraps=None,
    padding=0.10,
    reach=27,
    shoulders=False,
    pull=None,
    preserve=None,
    smoothing=1.0,
    fade=None,
    wrist_margin=None,
    compression=None,
    contact_limit=None,
    releases=(),
    mobile=(),
    legs=False,
    guard_fit=False,
    uncross=False,
    support=None,
    release_support=False,
):
    if wraps is None:
        wraps = [WRAPS[slug]] if slug in WRAPS else []
    if pull is None:
        pull = 32 if slug == "triangle-choke" else 14
    if wrist_margin is None:
        wrist_margin = 0.23 if slug == "double-leg-takedown" else 0.42
    b = sc._sections(paired.b, slug, legs=legs)
    if guard_fit:
        # In a tight guard the two calves may start on the wrong side of
        # each other. Group the overlapping sections into one exit per actor.
        leg_ids = np.r_[b.idx["body"][:12], b.idx["leg"]]
        actors = {int(part[0] == "B") for part, *_ in [*windows, *mobile]}
        chosen = np.concatenate([leg_ids + actor * b.count for actor in actors])
        mask = np.isin(b.pairs, chosen).any(1)
        b.actions = [b.actions[k] for k in np.flatnonzero(mask)]
        for name in ("pairs", "margins", "kinds", "panel", "hand"):
            setattr(b, name, getattr(b, name)[mask])
    b.margins = b.margins.copy()
    start = max(min(a for _, _, a, _ in windows) - 12, 0)
    stop = min(max(z for _, _, _, z in windows) + 13, len(src))
    time = np.arange(start, stop)
    ref = src[start:stop]
    length = len(time)
    used = np.zeros((length, 4))
    targets = []
    i, j = b.pairs.T
    # Quick posts need a shorter approach and release than a sustained lock.
    if fade is None:
        fade = 5 if slug in {"double-leg-takedown", "guillotine-choke"} else 10
    for limb, other, a, z in windows:
        w = tc.ease(time, a - fade, a) * tc.ease(time, z + fade, z)
        for part in (limb,) if legs else (limb, other):
            if part[1] in "LR" and (legs or part[2:] not in ("ankle", "thigh", "foot")):
                k = 2 * int(part[0] == "B") + int(part[1] == "R")
                used[:, k] = np.maximum(w, used[:, k])
        first = _groups(b, limb if legs else limb + "hand")
        second = _groups(b, other) if other != "mat" else [-1]
        on = (np.isin(i, first) & np.isin(j, second)) | (np.isin(j, first) & np.isin(i, second))
        if not on.any():
            raise ValueError((slug, limb, other))
        b.margins[on] = reach
        targets.append((on, w))
    # Let the opposite limb yield without adding a second target.
    for hand, a, z in mobile:
        k = 2 * int(hand[0] == "B") + int(hand[1] == "R")
        w = tc.ease(time, a - fade, a) * tc.ease(time, z + fade, z)
        used[:, k] = np.maximum(used[:, k], w)
    # During a handoff the contact fades can overlap. Keep the hands
    # clear of each other once the original clasp has opened.
    clearances = []
    for actor, first, last in releases:
        left = _groups(b, actor + "Lhand")
        right = _groups(b, actor + "Rhand")
        on = (np.isin(i, left) & np.isin(j, right)) | (np.isin(i, right) & np.isin(j, left))
        b.margins[on] = np.maximum(8.0, b.margins[on])
        clearances.append((on, (time >= first) & (time <= last)))
    # For a long reach let the shoulder follow its elbow and wrist.
    # Leg passes move knees and ankles only. All grip controls stay fixed.
    controls = 3 if shoulders else 2
    sel = np.array(
        [(k // 2) * tc.N + (k % 2) * 3 + 6 - controls + q for k in range(4) for q in range(controls)]
    )
    if legs:
        sel = np.r_[9:13, tc.N + 9 : tc.N + 13]
    all_links = sparse.kron(sparse.eye(length), np.kron(np.eye(2 * tc.N)[:, sel], np.eye(3)), format="csc")
    moved = np.repeat(used.reshape(-1) > 0, 3 * controls)
    link = all_links[:, moved]
    cost = link.T @ tc.penalty(length) @ link * smoothing
    x = np.zeros(link.shape[1])
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    wrist = np.isin(b.pairs % b.count, np.r_[b.idx["p0"][1:3], b.idx["p1"][1:3]]).any(1)
    weight = (np.repeat(1 - used, 3 * controls, axis=1).ravel()[moved]) ** 3
    # Ease displacement back to zero outside each hold.
    cost += sparse.diags(70 * weight)
    active = np.repeat(used[:, :, None], controls, axis=-1).reshape(length, -1)
    # Keep pre-existing close contacts within the validated clearance
    # of this take. Fixed surfaces can already be closer than 1 mm.
    if preserve is not None:
        base_gap = np.full((length, len(b.actions)), 0.42, "f")
    if uncross:
        seed = copy.copy(b)
        seed.kinds = np.where(b.kinds == "cross", "pair", "safe")
        seed.region = b.pairs[:, 0] // b.count
    iterations = 21 if uncross else 18 if guard_fit else 17
    for step in range(iterations):
        d = (link @ x).reshape(length, 2, tc.N, 3)
        m = tc.deform(ref, d)
        h = seed.seed(m) if uncross and step < 3 else b.detect(m, refine=4)
        if step >= 4:
            cloth = tc.draped(b, m, slug, start)
            surfaces = [h[raw[h["pair"]]], cloth]
            # A figure four can bring both padded wrists together. Measure
            # their combined volume before guiding the hands any closer.
            if compression is not None:
                padded = _wrist_contacts(b, m, left=None, start=start, compression=compression)
                padded["gap"] += np.where(wrist[padded["pair"]], wrist_margin - padding, 0)
                surfaces.append(padded)
            for left, a, z in wraps:
                a, z = max(a, start), min(z, stop - 1)
                if z < a:
                    continue
                padded = _wrist_contacts(b, m[a - start : z + 1 - start], left=left)
                padded["f"] += a - start
                # Measure the rounded wrist as well as the base skin.
                padded["gap"] += np.where(wrist[padded["pair"]], round(0.42 - padding, 3), 0)
                surfaces.append(padded)
            h = np.concatenate(surfaces)
        jac = b.jac(h)
        act = (np.abs(jac.reshape(len(jac), -1)[:, sel]) * active[h["f"]]).sum(1) > 1e-5
        h, jac = h[act], jac[act]
        rows, loss = sc._Rows(link), sc._Rows(link)
        gap = h["gap"]
        # Leave room for the runtime wrist padding. Mat contacts use the
        # same allowance as the original paired solve.
        margin = np.where(
            b.kinds[h["pair"]] == "mat",
            -2.48,
            np.where(wrist[h["pair"]], wrist_margin, 0.10),
        )
        if preserve is not None:
            at = h["f"], h["pair"]
            if step == 0:
                clearance = gap - 0.002
                if preserve == "draped":
                    clearance = np.maximum(0.065, clearance)
                np.minimum.at(base_gap, at, clearance)
            # Keep full wrist clearance when the hand closes around
            # a wrist or another hand instead of the jacket or trousers.
            keep = np.minimum(margin, base_gap[at])
            margin = keep if preserve == "all" else np.where(wrist[h["pair"]], margin, keep)
        if guard_fit or uncross:
            margin[b.kinds[h["pair"]] == "cross"] = 0.11
        for on, released in clearances:
            free = on[h["pair"]] & released[h["f"]]
            margin[free] = 2.0
        close = gap < margin + 0.6
        rows.add(h["f"][close], jac[close], h["n"][close], (margin - gap)[close], 2.5)
        tc.limits(m, d, rows, loss)
        paired.cloth.fit(rows, m)
        # Ease out the attraction once the overlapping legs separate.
        # Keep the clearance constraints active as the fabric settles.
        settle = max(0.01, 0.55 ** (step - 10)) if uncross and step >= 11 else 1.0
        for on, w in targets:
            # Follow the closest points as the limb rolls across the target.
            select = np.flatnonzero(on[h["pair"]] & (w[h["f"]] > 0))
            order = select[gap[select].argsort()]
            take = order[np.unique(h["f"][order], return_index=True)[1]]
            keys = h["f"][take]
            loss.add(
                keys,
                jac[take],
                h["n"][take],
                np.where(b.kinds[h["pair"][take]] == "mat", -2.35, 0.13) - gap[take],
                pull * w[keys] ** 2 * settle,
            )
            if contact_limit is not None and settle == 1:
                # Limit separation only inside the hold, never during the
                # approach or release. Skin clearance still takes priority.
                if support is not None:
                    # Keep loaded legs close to the mat. Never pull a swinging foot down.
                    mat = take[(w[keys] >= 1) & (b.kinds[h["pair"][take]] == "mat")]
                    # Release the foot trap as the hips roll, letting the gi settle last.
                    decay = max(0.003, 0.38 ** (step - 8)) if release_support and step > 8 else 1.0
                    rows.add(h["f"][mat], jac[mat], -h["n"][mat], gap[mat] + 0.35, support * decay)
                lock = take[(w[keys] >= 1) & (b.kinds[h["pair"][take]] != "mat")]
                rows.add(h["f"][lock], jac[lock], -h["n"][lock], gap[lock] - contact_limit, 0.2)
        worst = (margin - gap).max(initial=0)
        # On a crossed leg the supporting cells can overlap slightly even
        # when the underlying triangles clear. The guard pass also checks
        # the ankle seam after fitting its shin. Never accept a deep overlap.
        settled = (guard_fit or (uncross and worst < 0.25)) and step == iterations - 1
        if step >= 8 and (worst < 0.06 or settled):
            result = src.copy()
            result[start:stop] = m
            return result
        change = tc.advance(cost, x, rows, loss, min(11, step + 1)) - x
        size = np.linalg.norm((link @ change).reshape(length, -1, 3), axis=-1).max(1)
        x += change * np.repeat(np.minimum(1, 3 / np.maximum(0.01, size)), 12 * controls)[moved]
    raise ValueError(f"{slug} unresolved at {time[h['f'][(margin - gap).argmax()]]}")


def fit_legs(paired, src, slug, windows, **overrides):
    """Fit knee and ankle controls on the original frame clock, in centimetres."""
    options = {
        "legs": True,
        "fade": 4,
        "smoothing": 0.85,
        "reach": 36,
        "pull": 34,
        "preserve": "all",
        "wraps": [],
        "contact_limit": 0.75,
    }
    return _solve(paired, src, slug, windows, **dict(options, **overrides))
