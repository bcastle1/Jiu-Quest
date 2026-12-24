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


def _reach(rig, src, targets, open_fingers=None):
    """Guide each hand toward the moving palm or wrist before fitting the gi."""
    inv = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    rest = np.linalg.inv(inv)[:, AXES, 3].astype(float)*100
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
        # Rotate the fingers around their common cuff pivot. The spare
        # joints that drape the sleeves must stay attached to the elbows.
        ids = [j for j in range(hand, hand+21) if j not in CLOTH_SLOTS]
        group = src[:,ids].astype(float)
        group[...,3] -= pivot[:,None]
        group = rotation[:,None] @ group
        group[...,3] += pivot[:,None]
        out[:,ids] = group

    if open_fingers:
        first, last, degrees = open_fingers
        w = weight(first, last)
        Fingers(rig).flex(out, np.radians(w[:,None] * [-degrees, -degrees, 0, 0]))
        out[w == 0] = src[w == 0]
    return out


def follow_source(rig, paired, src, slug):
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
        return _solve(paired, src, slug, [("AL", "ARhand", 0, 13)], reach=48, preserve="all")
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
        return _solve(paired, src, slug, [("AL", "ARhand", 15, 69)], **options, pull=24)
    if slug == "trap-roll-punch-block":
        src = _reach(rig, src, [(8, 32, 28, 57, 40), (32, 8, 28, 57, 34)], (28, 57, 119))
        return _solve(paired, src, slug, [
            ("AL", "ARhand", 28, 57), ("AL", "Bchest", 25, 57), ("AR", "Bchest", 25, 57)
        ], wraps=[], reach=45, preserve="draped", shoulders=True, smoothing=1.5, pull=23)
    if slug == "kimura-guard":
        # Follow the captured wrist first, then settle the second hand
        # against the leading wrist as the defender rolls to the side.
        src = _reach(rig, src, [(32, 8, 121, 157, 55)])
        holds = [("AL", "BRcuff", 115, 163), ("AR", "ALcuff", 121, 163)]
        options = dict(wraps=[(True, 109, 172), (False, 109, 172)], padding=0.32,
                       reach=45, preserve="draped", shoulders=True, pull=23)
        src = _solve(paired, src, slug, holds, **options, smoothing=1.5)
        src = _reach(rig, src, [(32, 8, 124, 137, 18)])
        return _solve(paired, src, slug, holds, **options)
    if slug == "straight-armlock-mount":
        src = _reach(rig, src, [(8, 97, 238, 254, 12)])
        return _solve(paired, src, slug, [
            ("AL", "BRcuff", 211, 289), ("AR", "BRfore", 210, 290)
        ], wraps=[(False, 206, 296), (True, 205, 293)], padding=0.32, reach=45, preserve="draped",
            shoulders=True, smoothing=1.5, pull=17)
    return src
