"""Finish the grip changes on the dressed pair.

Use inclusive frames on the source 24 fps clock. A leads, B follows,
and L/R are anatomical sides. Keep separate contact windows when a
hand releases, posts or changes wrists during the same technique.
"""

import numpy as np
from scipy.ndimage import gaussian_filter1d

import technique_contacts as tc
from gi_contact import unit
from technique_holds import _solve


def _head_control(paired, src, slug):
    def fit(m, *windows, reach=38, pull=32, **options):
        return _solve(paired, m, slug, list(windows), shoulders=True, reach=reach,
                      preserve="draped", pull=pull, **options)

    def release(m, *windows, **options):
        return fit(m, *windows, reach=36, pull=36, **options)

    def cuff(m, *windows, **options):
        return fit(m, *windows, reach=35, pull=37, padding=.12, wrist_margin=.18, **options)

    if slug == "standing-headlock-defense":
        src = fit(src, ("AR", "BLfore", 15, 42), ("BL", "BRhand", 8, 54), ("AL", "Bchest", 34, 103))
        return cuff(src, ("BL", "BRhand", 0, 23), ("AR", "BLfore", 15, 25),
                    compression=[(1, 8, 4, 5, .93), (1, 8, 38, 39, .79)])

    if slug == "guillotine-choke":
        return fit(src, ("AR", "Bhead", 0, 21), ("AL", "Bchest", 0, 17), ("AL", "ARhand", 28, 37))

    if slug == "guillotine-defense":
        src = fit(src, ("BL", "BRhand", 24, 39), ("AL", "BRcuff", 18, 42),
                  wraps=[(True, 16, 52), (False, 16, 52)], padding=.25)
        src = fit(src, ("AL", "BRcuff", 139, 210), ("BL", "BRhand", 129, 141),
                  wraps=[(True, 133, 210), (False, 128, 210)], padding=.23)
        src = cuff(src, ("BL", "BRhand", 24, 38), ("AL", "BRcuff", 7, 23),
                   compression=[(0, 8, 0, 6, .14), (1, 32, 0, 6, .14), (0, 8, 32, 34, .21), (1, 32, 32, 34, .21)])
        src = cuff(src, ("AL", "BRcuff", 169, 210), compression=[], contact_limit=.35)
        # Compress only loose hair as the sleeve passes across the forehead.
        t = np.arange(len(src))
        pressure = .12 * tc.ease(t, 174, 177) * tc.ease(t, 182, 178)
        hair = src[:, 0]
        pivot = hair @ [0, -33.2, 164.2, 1]
        hair *= (1 - pressure)[:, None, None]
        hair[:, :, 3] += pressure[:, None] * pivot
        return src

    if slug == "headlock-escape-2":
        src = fit(src, ("AL", "ARhand", 28, 41), ("BL", "BRhand", 22, 41),
                  wraps=[(True, 24, 42), (False, 24, 42)], padding=.22)
        src = fit(src, ("BL", "BRhand", 59, 70), ("AL", "ARhand", 60, 75))
        src = fit(src, ("AL", "BRfore", 85, 120), ("AR", "Bchest", 81, 120),
                  wraps=[(True, 79, 120), (False, 79, 120)], padding=.15)
        return release(src, ("AL", "ARhand", 63, 75), ("BL", "BRhand", 60, 70),
                       ("AL", "BRfore", 81, 90), ("AR", "Bchest", 81, 90), contact_limit=.35,
                       releases=[("A", 76, 84), ("B", 71, 78)], padding=.15,
                       compression=[(0, 8, 84, 87, .21), (1, 32, 84, 87, .21), (0, 8, 93, 94, .76)])

    if slug == "rear-naked-choke":
        src = fit(src, ("AL", "ARhand", 0, 14), ("AL", "BLwrist", 15, 21), ("AL", "BLwrist", 31, 55),
                  wraps=[(True, 5, 61)], padding=.25)
        src = fit(src, ("AL", "Bhead", 80, 119), ("AR", "ALupper", 80, 119))
        return release(src, ("AL", "ARhand", 5, 14), ("AL", "BLhand", 15, 32),
                       compression=[(0, 8, 111, 112, .35)], padding=.15, releases=[("A", 15, 23)])

    if slug == "elbow-escape-fish-hook":
        src = fit(src, ("AR", "Bchest", 0, 165))
        # RotoEdge's right hand moves to the nape. Leave the left on the upper back.
        t = np.arange(len(src))
        left = src[:, 8] @ [77.65, -38.24, 141.05, 1]
        right = src[:, 32] @ [-77.65, -38.24, 141.05, 1]
        move = unit(gaussian_filter1d(left - right, 1.3, axis=0))
        delta = move * (tc.ease(t, 265, 273) * (8 + tc.ease(t, 308, 322) * 5))[:, None]
        d = np.zeros((len(t), 2, tc.N, 3))
        d[:, 0, 5], d[:, 0, 8] = .75*delta, -.25*delta
        d[:, 0, [4, 7]] = d[:, 0, [5, 8]] * .35
        src = release(tc.deform(src, d), ("AL", "ARhand", 246, 248),
                      ("AL", "Bchest", 241, 323), ("AR", "Bhead", 274, 323))
        return release(src, ("AL", "ARhand", 246, 248), ("AL", "Bchest", 235, 266),
                       releases=[("A", 250, 260)])

    return src



def _submissions(paired, src, slug):
    def adjust(m, holds, **overrides):
        # Test both wrist volumes with the active take's authored compression.
        options = dict(reach=45, preserve="draped", shoulders=True, smoothing=1., pull=28,
                       compression=(), wrist_margin=.25, padding=.16, contact_limit=.85, wraps=[])
        return _solve(paired, m, slug, holds, **dict(options, **overrides))

    if slug == "americana-armlock":
        # Thread the right hand under the forearm before catching the left wrist.
        return adjust(src, [
            ("AR", "BLfore", 61, 78), ("AR", "ALwrist", 80, 94), ("AL", "BLwrist", 60, 96)
        ], preserve="all", pull=32)

    if slug == "straight-armlock-guard":
        # Let the right hand go as the left one takes over head control.
        return adjust(src, [("AR", "Bhead", 0, 12)], preserve="all")

    if slug == "purple-omoplata":
        # Brush the near edge of the belt, lift over the hip and catch the far side.
        return adjust(src, [
            ("AL", "Bbelt", 112, 121), ("AL", "Bbelt", 137, 153)
        ], preserve="all", pull=32)

    if slug == "straight-armlock-mount":
        # Control both wrists before posting. As the top athlete posts,
        # the partner brings both hands back together against the chest.
        src = adjust(src, [
            ("AL", "BRcuff", 18, 32), ("AR", "BLcuff", 8, 33), ("AR", "BLfore", 5, 33)
        ], compression=[(0, 32, 76, 77, .49)])
        src = adjust(src, [
            ("BL", "BRhand", 46, 78), ("BL", "Bchest", 46, 73), ("BR", "Bchest", 45, 75)
        ], compression=[(0, 32, 76, 77, .49)])
        # The hands stack on the chest as the knee comes forward.
        src = adjust(src, [
            ("AL", "Bchest", 121, 152), ("AL", "ARhand", 118, 154)
        ], compression=[(0, 8, 131, 134, .29)], preserve="all", pull=40)
        # Lift off the chest before the hands separate to take the
        # exposed wrist. Let the partner's compressed wrist yield.
        src = _solve(paired, src, slug, [
            ("AL", "Bchest", 165, 185), ("AL", "ARhand", 165, 198)
        ], mobile=[("BR", 171, 172)], compression=[(1, 32, 171, 172, .42)],
            padding=.11, wrist_margin=.16, reach=28, preserve="all", shoulders=True,
            pull=32, smoothing=.8, contact_limit=.65, fade=5)
        # Both palms travel together over the raised lapel.
        shifts = [
            [.12, .04, -.12], [.21, .06, -.24], [.15, .04, -.28], [0, .04, -.28],
            [-.08, .04, -.33], [.07, .05, -.26], [.03, .04, -.09]
        ]
        return _wrists(src, ("AL", 165, shifts), ("AR", 165, shifts))

    if slug == "trap-roll-punch-block":
        # Release the clasp into two shoulder posts, then move the right
        # hand to the chest as the lead turns under the trapped arm.
        src = adjust(src, [
            ("AL", "ARhand", 39, 57), ("AL", "Bchest", 39, 57), ("AR", "Bchest", 39, 57),
            ("AL", "BRupper", 65, 110), ("AR", "Bchest", 84, 114), ("AR", "BLupper", 67, 81)
        ], smoothing=.7, pull=38, contact_limit=.7)
        return adjust(src, [("AR", "Bchest", 126, 147)], wrist_margin=.4, padding=.3, pull=38)

    if slug == "triangle-choke":
        approach = src
        # Catch the right wrist while the left hand is still on the sleeve.
        src = adjust(src, [
            ("AL", "BRfore", 0, 60), ("AR", "BRcuff", 9, 76), ("AR", "BRfore", 47, 78)
        ], pull=44, contact_limit=.6, smoothing=.55)
        src = adjust(src, [
            ("AL", "BRfore", 14, 39), ("AR", "BRcuff", 14, 39)
        ], pull=44, contact_limit=.5, smoothing=.65)
        src = adjust(src, [
            ("AR", "BRcuff", 121, 189)
        ], compression=[(1, 32, 115, 123, .6)])
        # Leave the transfer free between the wrist hold and the head control.
        src = adjust(src, [
            ("AL", "ARhand", 212, 247), ("AR", "Bhead", 205, 242)
        ], preserve="all", pull=50, smoothing=.65)
        # The wrist stays free through frame 7. Preserve the incoming
        # reach and blend into the closed grip over the next three frames.
        weight = tc.ease(np.arange(len(src)), 7, 10)[:, None, None, None]
        return np.ascontiguousarray(approach + (src - approach) * weight, dtype="<f4")

    return src


def _wrists(src, *shifts):
    """Short corrections at the hem and sleeve edges, in Unreal cm.

    Each row is one frame. Move the forearm endpoint so the fingers,
    wrist and sleeve still follow a single transform.
    """
    d = np.zeros((len(src), 2, tc.N, 3))
    for hand, start, offsets in shifts:
        actor = int(hand[0] == "B")
        column = 5 if hand[1] == "L" else 8
        d[start:start + len(offsets), actor, column] = offsets
    return tc.deform(src, d)


def _sweeps(paired, src, slug):
    def close(m, holds, **overrides):
        opts = dict(reach=48, preserve="all", pull=35, shoulders=True)
        return _solve(paired, m, slug, holds, **dict(opts, **overrides))

    def catch(m, holds, **overrides):
        opts = dict(reach=32, preserve="draped", pull=43, compression=(),
                    wrist_margin=.2, padding=.14, fade=3, contact_limit=.55)
        return close(m, holds, **dict(opts, **overrides))

    if slug == "hook-sweep":
        # Slide off the trouser cuff onto the foot. Leave it free from 81.
        return close(src, [("AR", "BLankle", 45, 60), ("AR", "BLfoot", 57, 80)], fade=2)

    if slug == "hip-toss":
        # Keep the sleeve through the turn, letting go of the waist on landing.
        src = close(src, [
            ("AL", "BRfore", 0, 32), ("AL", "BRupper", 0, 32), ("AR", "Bbelt", 0, 55),
            ("BL", "Achest", 0, 38), ("BR", "Achest", 0, 38)
        ], fade=5)
        return _wrists(src, ("AL", 8, [
            [0, -.12, -.11], [-.06, -.25, -.22], [-.04, -.22, -.17], [0, -.13, -.09], [0, -.06, -.04]
        ]))

    if slug == "double-leg-takedown":
        # The hem covers the thigh on entry. The hands separate to post
        # before they come together for the second hold on the mat.
        src = close(src, [("AL", "BRthigh", 29, 94), ("AR", "BLthigh", 32, 55)], fade=2)
        src = close(src, [("AL", "ARhand", 168, 198)], pull=43, smoothing=.65, fade=2)
        return catch(src, [("AL", "BRthigh", 25, 33), ("AR", "BLthigh", 31, 34)],
                     contact_limit=.35, fade=2)

    if slug == "double-ankle-sweep":
        src = close(src, [("AL", "BRankle", 27, 83), ("AR", "BLankle", 30, 77)], fade=2)
        src = close(src, [
            ("BL", "Achest", 145, 200), ("BR", "Achest", 136, 200), ("AR", "BRfore", 131, 200),
            ("AR", "BRcuff", 133, 144), ("AR", "BRcuff", 168, 200)
        ], preserve="draped", wraps=[(False, 126, 200)], padding=.25)
        src = catch(src, [("AL", "BRankle", 26, 32)], fade=2)
        # The right hand opens six frames before the left one.
        return _wrists(src, ("AR", 78, [[-1.67, .1, .58], [-.65, 0, .15]]))

    if slug == "elevator-sweep":
        src = close(src, [
            ("BR", "Achest", 83, 119), ("BL", "Achest", 91, 117), ("AR", "BLupper", 65, 80),
            ("AL", "Bchest", 109, 126), ("AR", "Bchest", 91, 105)
        ], reach=35, pull=32, preserve="draped", fade=4, compression=(), padding=.12,
            wrist_margin=.2, contact_limit=.6)
        # Follow the upper sleeve into the roll and settle on the jacket.
        src = _wrists(src, ("AR", 81, [[-.08, -.08, -.15], [-.24, -.23, -.36], [-.13, -.09, -.16]]))
        src = _wrists(src, ("BR", 90, [[-.21, .12, .29]]))
        # Keep the partner's elbow bent as the lead rolls onto the
        # shoulder. A straight elbow would flatten the pressed sleeve.
        t = np.arange(len(src))
        bend = tc.ease(t, 92, 96) * tc.ease(t, 101, 97)
        d = np.zeros((len(src), 2, tc.N, 3))
        d[:, 1, 7] = bend[:, None] * [3, 3, 2.5]
        return _solve(paired, tc.deform(src, d), slug, [
            ("BR", "Achest", 94, 99), ("BL", "Achest", 94, 99), ("AR", "Bchest", 94, 99)
        ], reach=24, shoulders=True, pull=35, preserve="draped", compression=(),
            padding=.12, wrist_margin=.2, contact_limit=.65, fade=3, smoothing=.55)

    if slug == "trap-roll-escape":
        # Trap the near arm, release the wrist during the roll and
        # briefly catch it again before the palm lands on the chest.
        src = close(src, [
            ("AL", "BRcuff", 0, 17), ("AL", "BRfore", 0, 45), ("AR", "BLfore", 0, 16),
            ("BL", "Achest", 0, 85), ("BR", "Achest", 0, 83), ("AR", "BRcuff", 39, 73),
            ("AL", "BRupper", 46, 97)
        ], wraps=[(True, 0, 22), (False, 0, 90)], padding=.28, preserve="draped", fade=3)
        src = close(src, [
            ("AL", "BRupper", 80, 97), ("AL", "BRupper", 106, 112),
            ("AR", "Bchest", 89, 112), ("AR", "BRcuff", 97, 103)
        ], wraps=[(False, 80, 112)], padding=.28, preserve="draped", fade=4)
        src = catch(src, [
            ("AL", "BRupper", 88, 97), ("AL", "BRfore", 106, 112), ("AL", "BRupper", 106, 112),
            ("AR", "BRcuff", 97, 104), ("AR", "Bchest", 107, 112)
        ])
        return _wrists(src, ("AL", 107, [
            [-.04, .01, -.02], [-.22, .04, -.14], [0, -.16, .02], [-.01, -.06, .01]
        ]), ("AR", 74, [[0, -.06, .71], [0, -.03, .21]]))

    return src


def fit_transfers(paired, src, slug):
    src = _head_control(paired, src, slug)
    src = _submissions(paired, src, slug)
    return _sweeps(paired, src, slug)
