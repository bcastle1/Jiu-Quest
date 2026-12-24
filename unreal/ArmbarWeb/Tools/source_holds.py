"""Recover specific holds lost to clearance between the dressed athletes.

Intervals are inclusive 24 fps frames in RotoEdge's paired takes. A leads
and B follows. Fit disjoint holds separately so a release stays a release.
"""

import numpy as np
import technique_contacts as tc
from gi_contact import CLOTH_SLOTS
from gi_fingers import Fingers
from library_motion import turn
from pack_armbar import AXES
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation
from technique_holds import _solve


def _rest(rig):
    inv = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    return np.linalg.inv(inv)[:, AXES, 3].astype(float) * 100


def _joint(src, rest, j):
    return src[:, j] @ np.r_[rest[j % 65], 1.]


def _rotate_hand(out, src, j, pivot, rotation):
    # Keep the sleeve controls attached to the elbow.
    ids = [i for i in range(j, j + 21) if i not in CLOTH_SLOTS]
    group = src[:, ids].astype(float)
    group[..., 3] -= pivot[:, None]
    group = rotation[:, None] @ group
    group[..., 3] += pivot[:, None]
    out[:, ids] = group


def _reach(rig, src, targets, open_fingers=None):
    """Guide each hand toward the moving palm or wrist before fitting the gi."""
    rest = _rest(rig)
    out = src.copy()
    t = np.arange(len(src))

    def weight(a, z):
        return tc.ease(t, a-10, a) * tc.ease(t, z+10, z)

    for hand, other, first, last, degrees in targets:
        pivot = src[:,hand] @ np.r_[rest[hand], 1.]
        target = src[:,other] @ np.r_[rest[other % 65], 1.]
        if other < 65:
            target += src[:,other,:,:3] @ [7 if other == 8 else -7, 1, -1.5]
        swing = turn(src[:,hand,:,0] * (1 if hand == 8 else -1), target - pivot, degrees)
        angle = gaussian_filter1d(Rotation.from_matrix(swing).as_rotvec(), 2, axis=0)
        rotation = Rotation.from_rotvec(angle * weight(first, last)[:,None]).as_matrix()
        _rotate_hand(out, src, hand, pivot, rotation)

    if open_fingers:
        first, last, degrees = open_fingers
        w = weight(first, last)
        Fingers(rig).flex(out, np.radians(w[:,None] * [-degrees, -degrees, 0, 0]))
        out[w == 0] = src[w == 0]
    return out


def _mount_wrist(paired, src, slug):
    """Follow the captured wrist in the palm frame through the fall and lock."""
    t = np.arange(len(src))
    wrist = src[:, 8] @ [70.64873, -39.24, 142.54689, 1]
    other = src[:, 97] @ [-70.64873, -39.24, 142.54689, 1]
    # Keep the wrist inside the fingers during the turn. A nearest-point
    # constraint alone can transfer the hold across the partner's knuckles.
    delta = other - wrist - src[:, 8, :, :3] @ [9., -1., -7.]
    strength = tc.ease(t, 209, 215) * tc.ease(t, 296, 292)
    delta *= np.minimum(1., 17. / np.maximum(.01, np.linalg.norm(delta, axis=1)))[:, None]
    offsets = np.zeros((len(src), 2, tc.N, 3))
    offsets[:, 0, 5] = (delta * strength[:, None]) * .72
    offsets[:, 0, 4] = offsets[:, 0, 5] * .35
    offsets[:, 1, 8] = (delta * strength[:, None]) * (-.28)
    offsets[:, 1, 7] = offsets[:, 1, 8] * .35
    src = tc.deform(src, offsets)
    return _solve(paired, src, slug, [
        ("AL", "BRcuff", 212, 291), ("AR", "BRfore", 214, 291)
    ], wraps=[(False, 202, 303), (True, 202, 303)], padding=0.32, reach=45,
        preserve="draped", shoulders=True, smoothing=.8, pull=36)


def _body_lock(rig, paired, src, slug, options):
    """Carry the waist clasp with the partner through the roll, then let go."""
    rest = _rest(rig)
    t = np.arange(len(src))
    # In the original take the hands stay together as the shoulders
    # turn over the partner. The fingers separate on frame 75.
    weight = tc.ease(t, 64, 69) * tc.ease(t, 80, 74)
    chest = _joint(src, rest, 69)
    shift = chest - chest[65]
    d = np.zeros((len(src), 2, tc.N, 3))
    out = src.copy()
    for j, anchor in ((8, 5), (32, 8)):
        pivot = _joint(src, rest, j)
        d[:, 0, anchor] = (pivot[65] + shift - pivot) * weight[:, None]
        d[:, 0, anchor - 1] = d[:, 0, anchor] * .42
        roll = src[65, j, :, :3] @ src[:, j, :, :3].transpose(0, 2, 1)
        angles = Rotation.from_matrix(roll).as_rotvec()
        rotation = Rotation.from_rotvec(angles * weight[:, None]).as_matrix()
        _rotate_hand(out, src, j, pivot, rotation)
    out[weight == 0] = src[weight == 0]
    out = tc.deform(out, d)
    fingers = tc.ease(t, 71, 74) * tc.ease(t, 80, 74)
    active = fingers > 0
    tail = out[active].copy()
    Fingers(rig).flex(tail, np.radians(fingers[active, None] * [-32, -32 * .65, 0, 0]))
    out[active] = tail
    options = dict(options, wraps=[(True, 46, 85), (False, 46, 85)])
    return _solve(paired, out, slug, [("AL", "ARhand", 60, 74)], **options, smoothing=.55, pull=42)


def _figure_four(rig, paired, src, motion, slug):
    """Guide the locking hand with the original paired wrists through the turn."""
    rest = _rest(rig)
    t = np.arange(len(src))
    out = src.copy()
    # Restore part of the original palm orientation at the thread.
    w = .25 * tc.ease(t, 55, 65) * tc.ease(t, 143, 132)
    axes = motion[:, 32, :, :3] @ src[:, 32, :, :3].transpose(0, 2, 1)
    angles = Rotation.from_matrix(axes).as_rotvec()
    rotation = Rotation.from_rotvec(angles * w[:, None]).as_matrix()
    _rotate_hand(out, src, 32, _joint(src, rest, 32), rotation)
    out[w == 0] = src[w == 0]

    # Allow for the two cuffs. The captured hand moves with the lead's
    # left wrist, while the right elbow follows the wrapping hand.
    def span(pose):
        return _joint(pose, rest, 32) - _joint(pose, rest, 8)

    w = tc.ease(t, 55, 68) * tc.ease(t, 148, 133)
    travel = (span(motion) * 1.19 - span(out)) * w[:, None] * .5
    d = np.zeros((len(out), 2, tc.N, 3))
    d[:, 0, 8] = travel * .72
    d[:, 0, 5] = d[:, 1, 8] = -travel * .28
    for k in (5, 8):
        d[:, :, k - 1] = d[:, :, k] * .35
    out = tc.deform(out, d)
    w = tc.ease(t, 60, 72) * tc.ease(t, 144, 133)
    Fingers(rig).flex(out, np.radians(w[:, None] * [0, -37, 0, 0]))
    options = dict(reach=45, preserve="draped", shoulders=True)
    out = _solve(paired, out, slug, [("AL", "BRcuff", 55, 143), ("AR", "ALcuff", 67, 143)],
                 **options, compression=(), wrist_margin=.23, padding=.12, pull=46)

    # During the hip turn, roll the gripping fingers around the cuff
    # instead of following the partner's knuckles across the palm.
    pivot = _joint(out, rest, 32)
    direction = out[:, 32, :, :3] @ [-10, 2, -4]
    swing = turn(direction, _joint(out, rest, 8) - pivot, 12)
    angles = gaussian_filter1d(Rotation.from_matrix(swing).as_rotvec(), 1.25, axis=0)
    w = tc.ease(t, 112, 119) * tc.ease(t, 140, 134)
    rotation = Rotation.from_rotvec(angles * w[:, None]).as_matrix()
    _rotate_hand(out, out, 32, pivot, rotation)
    # Match the three sustained wrist compressions in WristContacts.inl.
    pressure = [(0, 8, 116, 130, .26), (1, 32, 114, 136, .25), (0, 32, 133, 141, .35)]
    out = _solve(paired, out, slug, [("AL", "BRcuff", 112, 135), ("AR", "ALcuff", 112, 137)],
                 **options, compression=pressure, wrist_margin=.12, contact_limit=.7, pull=35)
    return _solve(paired, out, slug, [("AL", "BRcuff", 21, 45)],
                  **options, wraps=[(True, 6, 55), (False, 6, 55)], padding=.32, pull=30)


def follow_source(rig, paired, src, slug, motion):
    # The opening contact solve is complete. For the leg catches let the
    # fingers follow the trousers without pulling the knees off their path.
    if slug == "hook-sweep":
        return _solve(paired, src, slug, [("AR", "BLankle", 34, 60)], reach=48, preserve="all")
    if slug == "hip-toss":
        return _solve(paired, src, slug, [("AR", "Bbelt", 14, 56)], reach=48, preserve="all")
    if slug == "double-leg-takedown":
        src = _solve(paired, src, slug, [
            ("AL", "BRthigh", 29, 90), ("AR", "BLthigh", 30, 54)
        ], reach=48, preserve="all")
        return _solve(paired, src, slug, [("AL", "ARhand", 183, 196)])
    if slug == "double-ankle-sweep":
        src = _solve(paired, src, slug, [
            ("AL", "BRankle", 31, 77), ("AR", "BLankle", 31, 76)
        ], reach=48, preserve="all")
        # The right hand slides from the sleeve back onto the wrist.
        return _solve(paired, src, slug, [
            ("AR", "BRwrist", 133, 144), ("AR", "BRfore", 132, 200), ("AR", "BRwrist", 168, 200)
        ], wraps=[(False, 126, 200)], padding=0.13, preserve="cloth")

    if slug == "americana-armlock":
        return _solve(paired, src, slug, [
            ("AL", "BLwrist", 32, 119), ("AR", "ALwrist", 80, 119)
        ], wraps=[(True, 65, 119)], padding=0.13, preserve="cloth")
    if slug == "elbow-escape-fish-hook":
        return _solve(paired, src, slug, [
            ("AL", "ARhand", 276, 314), ("AR", "Bhead", 276, 315)
        ])
    if slug == "rear-naked-choke":
        src = _solve(paired, src, slug, [("AL", "ARhand", 0, 13)], reach=48, preserve="all")
        return _solve(paired, src, slug, [("AL", "ARhand", 5, 13)], shoulders=True, preserve="all", pull=38)
    if slug == "standing-headlock-defense":
        return _solve(paired, src, slug, [("BL", "BRhand", 18, 73)], preserve="cloth")
    if slug == "headlock-escape-2":
        return _solve(paired, src, slug, [
            ("BL", "BRhand", 0, 65), ("AL", "ARhand", 33, 70)
        ], wraps=[(True, 25, 42), (False, 25, 42)], padding=0.22, reach=45, preserve="draped")
    if slug == "purple-omoplata":
        # Capture both wrists before the right hand crosses over.
        return _solve(paired, src, slug, [
            ("AL", "BRcuff", 0, 28), ("AR", "BLcuff", 0, 32)
        ], wraps=[(True, 0, 38), (False, 0, 38)], padding=0.32, reach=45, preserve="draped")
    if slug == "straight-armlock-guard":
        return _solve(paired, src, slug, [
            ("AL", "BRcuff", 102, 116), ("AR", "BRfore", 104, 127), ("AL", "ARhand", 105, 127)
        ], wraps=[(False, 96, 127), (True, 96, 127)], padding=0.32, reach=45, preserve="draped")

    if slug == "guillotine-defense":
        return _solve(paired, src, slug, [
            ("BL", "BRhand", 32, 138), ("AL", "BRcuff", 49, 138)
        ], wraps=[(False, 24, 147), (True, 24, 46)], padding=0.32, reach=45, preserve="draped", shoulders=True)

    # The arms have to go around a dressed partner. Let the shoulder
    # follow the grip and ease the fingers out of a fist for the body lock.
    if slug == "rear-takedown":
        # Close around the jacket first. With the elbows settled, turn
        # the palms back toward one another for the roll, then release.
        src = _reach(rig, src, [(8, 32, 47, 68, 10), (32, 8, 47, 68, 13)], (0, 70, 65))
        options = dict(wraps=[(True, 15, 79), (False, 15, 79)], padding=0.32,
                       reach=45, preserve="draped", shoulders=True)
        src = _solve(paired, src, slug, [("AL", "ARhand", 0, 70)], **options, smoothing=1.5, pull=15)
        src = _reach(rig, src, [(8, 32, 17, 68, 17), (32, 8, 17, 68, 15)])
        src = _solve(paired, src, slug, [("AL", "ARhand", 15, 69)], **options, pull=24)
        return _body_lock(rig, paired, src, slug, options)
    if slug == "trap-roll-punch-block":
        src = _reach(rig, src, [(8, 32, 28, 57, 40), (32, 8, 28, 57, 34)], (28, 57, 119))
        holds = [("AL", "ARhand", 28, 57), ("AL", "Bchest", 25, 57), ("AR", "Bchest", 25, 57)]
        src = _solve(paired, src, slug, holds, wraps=[], reach=45, preserve="draped",
                     shoulders=True, smoothing=1.5, pull=23)
        # Close the palms together without lifting either one off the chest.
        return _solve(paired, src, slug, holds, shoulders=True, preserve="draped", pull=38)
    if slug == "kimura-guard":
        # Follow the captured wrist first, then settle the second hand
        # against the leading wrist as the defender rolls to the side.
        src = _reach(rig, src, [(32, 8, 121, 157, 55)])
        holds = [("AL", "BRcuff", 115, 163), ("AR", "ALcuff", 121, 163)]
        options = dict(wraps=[(True, 109, 172), (False, 109, 172)], padding=0.32,
                       reach=45, preserve="draped", shoulders=True, pull=23)
        src = _solve(paired, src, slug, holds, **options, smoothing=1.5)
        src = _reach(rig, src, [(32, 8, 124, 137, 18)])
        src = _solve(paired, src, slug, holds, **options)
        return _figure_four(rig, paired, src, motion, slug)
    if slug == "straight-armlock-mount":
        src = _reach(rig, src, [(8, 97, 238, 254, 12)])
        src = _solve(paired, src, slug, [
            ("AL", "BRcuff", 211, 289), ("AR", "BRfore", 210, 290)
        ], wraps=[(False, 206, 296), (True, 205, 293)], padding=0.32, reach=45, preserve="draped",
            shoulders=True, smoothing=1.5, pull=17)
        return _mount_wrist(paired, src, slug)
    return src
