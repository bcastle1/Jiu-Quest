"""Bake sustained wrist grips into the dressed, paired technique palettes."""

from copy import copy

import numpy as np
import technique_contacts as tc
from gi_contact import ARMS, CLOTH_SLOTS
from gi_fingers import Fingers
from gi_self_contact import _Rows, _sections
from library_motion import turn, unit
from pack_armbar import AXES
from scipy import sparse
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation


def _smooth(x):
    return gaussian_filter1d(x, 2.0, axis=0, mode="nearest")


def _dot(a, b):
    return (a * b).sum(-1, keepdims=True)


def _aim(rig, src, roll):
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    bind = np.linalg.inv(inverse)[:, AXES, 3].astype(float) * 100

    def pivot(j):
        return src[:, j] @ np.r_[bind[j % 65], 1.0]

    t = np.arange(len(src))
    shoulder, elbow, wrist = (pivot(j) for j in (30, 31, 32))
    other_shoulder, other_elbow, other_wrist = (pivot(j) for j in (95, 96, 97))
    # Average the forearm and hand directions so wrist flexion does not
    # spin the grip. Approach across that axis, then close the fingers.
    axis = unit(_smooth(.7 * unit(other_wrist - other_elbow) - .30 * src[:, 97, :, 0]))
    if roll:
        blend = (tc.ease(t, 33, 41) * tc.ease(t, 76, 71))[:, None]
        forward = _smooth(-src[:, 32, :, 0])
        along = unit(forward - axis * _dot(axis, forward))
        palm = np.cross(along, axis)
        # The cross-body grip comes in obliquely past the collar.
        along = unit(along + .49 * axis)
        lead_share, other_share = .87, .13
        reach, depth = 8., 6.5
        close = [116, 111, 100, 92, 17]
    else:
        blend = tc.ease(t, 39, 50)[:, None]
        along = unit([0, -1, 0] + axis * axis[:, 1, None])
        palm = np.cross(along, axis)
        # At 24 fps, roll the palm over the wrist during the hip turn
        # and let it rotate back as the winner sits up.
        tilt = PchipInterpolator([0, 43, 55, 75, 110, 125, 138, 168], [0, 0, 20, 37, 37, 30, 10, 5])
        angle = np.radians(tilt(t))[:, None]
        c, s = np.cos(angle), np.sin(angle)
        along, palm = along * c - palm * s, palm * c + along * s
        lead_share, other_share = .72, .28
        reach, depth = 6.8, 6.
        close = [123, 130, 132, 135, 12]
    across = unit(np.cross(palm, along))
    target = np.stack((-along, across, -palm), axis=2)
    # Centre the wrist in the space between the palm and curled fingers.
    gap = other_wrist - wrist - (reach * along + depth * palm - .45 * across)
    lead_end = wrist + blend * lead_share * gap
    if roll:
        lead_end += blend * [1., -.6, 1.5]
    posed = src.copy()
    for actor, (a, b, old, end) in enumerate((
        (shoulder, elbow, wrist, lead_end),
        (other_shoulder, other_elbow, other_wrist, other_wrist - blend * other_share * gap),
    )):
        base = 65 * actor
        end += blend * (_smooth(end) - end)
        # Bend in the recorded elbow plane. Reorient both sleeve segments
        # and their helper rings together, keeping the shared cuff pivot.
        direction = unit(end - a)
        outward = unit(b - a - _dot(b - a, direction) * direction)
        half = np.linalg.norm(end - a, axis=-1)[:, None] * .5
        height = np.sqrt(np.maximum(3., (25.8 if roll else 26.8)**2 - half**2))
        follow = (0 if actor else .12) if roll else 1.
        bend = b + blend * (a + half * direction + height * outward - b) * follow
        bend += blend * (_smooth(bend) - bend)
        swings = []
        for j, origin, tip, lo, hi in ((30, a, b, a, bend), (31, b, old, bend, end)):
            swing = turn(tip - origin, hi - lo, 180)
            swings.append(Rotation.from_matrix(swing).as_rotvec())
            basis = swing @ src[:, base+j, :, :3]
            line = bind[j+1] - bind[j]
            basis += ((hi - lo - basis @ line) / (line @ line))[:, :, None] * line
            posed[:, base+j, :, :3] = basis
            posed[:, base+j, :, 3] = lo - basis @ bind[j]
        for fraction, j in zip((.25, .5, .75), ARMS[1][1:-1]):
            swing = Rotation.from_rotvec((1-fraction) * swings[0] + fraction * swings[1]).as_matrix()
            posed[:, base+j, :, :3] = swing @ src[:, base+j, :, :3]
            posed[:, base+j, :, 3] = bend - posed[:, base+j, :, :3] @ bind[31]

        hand = [base+j for j in range(32, 53) if j not in CLOTH_SLOTS]
        group = src[:, hand].astype(float)
        group[..., 3] -= old[:, None]
        if not actor:
            rotation = Rotation.from_matrix(target @ src[:, 32, :, :3].transpose(0, 2, 1))
            group = Rotation.from_rotvec(rotation.as_rotvec() * blend).as_matrix()[:, None] @ group
        group[..., 3] += end[:, None]
        posed[:, hand] = group

    fingers = Fingers(rig)
    angle = np.rad2deg(fingers.angles(posed)[:, 1].sum(2))
    curl = np.zeros((len(src), 4, 5))
    curl[:, 1] = np.radians((close - angle) * blend)
    fingers.flex(posed, curl)
    posed[blend[:, 0] == 0] = src[blend[:, 0] == 0]
    return posed


def _rounded_hand(b, source, m, left, start, compression):
    section = b.idx["p0" if left else "p1"]
    lo, hi = b.offsets[section[0]], b.offsets[section[-1] + 1]
    part = b.v.reshape(2, b.nv)[:, lo:hi]
    bind = part["position"][0].astype(float)
    d = 70.64873 - np.abs(bind[:, 0])
    y, z = bind[:, 1] + 39.24, bind[:, 2] - 142.547
    fade = tc.ease(d, -3.6, 0) * tc.ease(d, 7.8, 2) * tc.ease(np.hypot(y, z), 4.6, 2.8)
    j = 8 if left else 32
    mean = m[:, [j, j+65], :, :3] * .5 + m[:, [j-1, j+64], :, :3] * .5
    u, v = mean[..., 1], mean[..., 2]
    axis = unit(np.cross(u, v))
    a = unit(np.cross(v, axis) + u)
    dy = a * 1.21 - u
    dz = np.cross(axis, a) * 1.32 - v
    offset = np.einsum("fak,v->favk", dy, y*fade) + np.einsum("fak,v->favk", dz, z*fade)
    for actor, side, first, last, strength in compression:
        if side == j:
            t = np.arange(start, start + len(m))
            w = tc.ease(t, first - 6, first) * tc.ease(t, last + 6, last)
            offset[:, actor] *= (1 - (1 - strength) * w)[:, None, None]
    points = np.empty_like(offset)
    skin = tc.skin(source.v[lo:hi])
    for actor in (0, 1):
        points[:, actor] = tc.posed(skin, m[:, 65*actor:65*(actor+1)]).transpose(1, 0, 2)

    # As with tc.draped, give the detector already skinned surfaces in
    # each athlete's local coordinates and retain the original derivatives.
    parent = m[:, [1, 66]]
    posed = (points + offset - parent[:, :, None, :, 3]) @ np.linalg.inv(parent[..., :3]).transpose(0, 1, 3, 2)
    part["joints"] = 0
    part["joints"][:, :, 0] = [[1], [66]]
    part["weights"] = 0
    part["weights"][:, :, 0] = 1
    return part, posed, section


def _wrist_contacts(source, m, left=False, *, start=0, compression=()):
    """Round the selected wrist, or both together for an interlocked grip."""
    b = copy(source)
    b.v = source.v.copy()
    sides = (True, False) if left is None else (left,)
    wrists = [_rounded_hand(b, source, m, side, start, compression) for side in sides]
    hands = b.hand if left is None else np.isin(b.pairs % b.count, wrists[0][2]).any(1)
    hits = []
    for i in range(len(m)):
        for part, posed, _ in wrists:
            part["position"] = posed[i]
        h = b.detect(m[i:i+1], refine=4)
        h = h[hands[h["pair"]]]
        h["f"] = i
        hits.append(h)
    return np.concatenate(hits)


def _hold(rows, h, jac, include, weight):
    # Follow the closest skin patch as the wrist turns. A single target
    # per frame lets the other fingertips settle without sinking through.
    selected = np.flatnonzero(include)
    order = selected[h["gap"][selected].argsort()]
    take = order[np.unique(h["f"][order], return_index=True)[1]]
    rows.add(h["f"][take], jac[take], h["n"][take], .12 - h["gap"][take], weight)


def fit_wrist_grips(rig, opponents, palette, slug):
    """Refine the two wrist holds after general arm and clothing clearance."""
    if slug not in ("purple-omoplata", "trap-roll-escape"):
        return palette

    roll = slug == "trap-roll-escape"
    out = _aim(rig, palette, roll)
    start, end = (28, 83) if roll else (32, len(out))
    src = out[start:end]
    frames = np.arange(len(src))
    t = frames + start
    # Refit just the right elbow and wrist of each athlete, and the
    # winner's left hand on the partner's sleeve during the trap.
    cols = ([4, 5] if roll else []) + [7, 8, tc.N+7, tc.N+8]
    link = sparse.kron(sparse.eye(len(src)), np.kron(np.eye(2*tc.N)[:, cols], np.eye(3)), format="csc")
    cost = link.T @ tc.penalty(len(src)) @ link
    x = np.zeros((len(src), len(cols), 3))
    b = _sections(opponents.b, slug)
    raw = ~b.panel.any(1) | (b.kinds == "mat") | b.hand | b.panel.all(1)
    a, c = b.pairs.T
    right = b.idx["p1"]
    grip = np.isin(a, right[2:]) & np.isin(c, b.count + right[1:3])
    b.margins[grip] = 6.
    if roll:
        left = np.isin(a, b.idx["p0"][2:]) & np.isin(c, b.count + b.idx["s1"][4:])
        b.margins[left] = 8.
        tight = 6 * (tc.ease(t, 34, 41) * tc.ease(t, 76, 71))
    else:
        tight = 9 * tc.ease(t, 42, 50)

    coupling = np.zeros((len(src), 2, tc.N))
    coupling[:, 0, 8] = 1
    coupling[:, 1, 8] = -1
    for step in range(15 if roll else 18):
        d = (link @ x.ravel()).reshape(len(src), 2, tc.N, 3)
        m = tc.deform(src, d)
        h = b.detect(m, refine=4)
        if step >= 5:
            cloth = tc.draped(b, m, slug, start)
            surfaces = [h[raw[h["pair"]]], cloth, _wrist_contacts(b, m)]
            if roll:
                surfaces.append(_wrist_contacts(b, m, left=True))
            h = np.concatenate(surfaces)
        mat = b.kinds[h["pair"]] == "mat"
        if roll:
            h["gap"][mat] += 2.6
        else:
            h = h[~mat]
        rows, loss = _Rows(link), _Rows(link)
        jac = b.jac(h)
        moving = np.abs(jac.reshape(len(jac), -1)[:, cols]).sum(axis=1) > .0001
        h, jac = h[moving], jac[moving]
        near = h["gap"] < .65
        rows.add(h["f"][near], jac[near], h["n"][near], .1 - h["gap"][near], 3)
        tc.limits(m, d, rows, loss)
        if roll:
            # The top athlete's arm posts near the face. Keep it stable.
            for joint in (7, 8):
                role = np.zeros((len(m), 2, tc.N))
                role[:, 1, joint] = 1
                for axis in np.eye(3):
                    loss.add(frames, role, axis[None], -d[:, 1, joint] @ axis, 8.)
        for axis in np.eye(3):
            loss.add(frames, coupling, axis[None], (d[:, 1, 8] - d[:, 0, 8]) @ axis, tight)
        time = t[h["f"]]
        held = (time >= 40) & (time <= 72) if roll else time >= 48
        _hold(loss, h, jac, grip[h["pair"]] & held, 15.)
        if roll:
            _hold(loss, h, jac, left[h["pair"]] & held & (time >= 45), 10.)
        if step >= 8 and h["gap"].min() > .027:
            break
        change = tc.advance(cost, x, rows, loss, min(step + 2, 11)) - x
        peak = np.maximum(.01, np.linalg.norm(change, axis=-1).max(1))
        x += change * np.minimum(1., (3. if roll else 4.) / peak)[:, None, None]

    out[start:end] = m
    return out
