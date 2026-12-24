"""Final lower-body fitting for both partners on the 24 Hz take clock."""

import numpy as np
import technique_contacts as tc
from guard_contacts import _ankles, fit_guard, fit_kimura_open
from sweep_contacts import fit_sweep, turn_insteps
from technique_holds import fit_legs

# First column names the moving segment. A is the lead, B the partner.
# Mobile legs may yield during an exchange without being pinned in place.
CONTACTS = {
    "americana-armlock": (
        [
            ("ALfoot", "BRshin", 0, 119),
            ("ARfoot", "mat", 0, 119),
            ("ALfoot", "mat", 0, 119),
            ("ALknee", "mat", 0, 119),
            ("ARknee", "mat", 0, 119),
        ],
        {"reach": 23, "pull": 20, "uncross": True, "preserve": "draped"},
    ),
    "double-leg-takedown": (
        [
            ("ALknee", "mat", 57, 75),
            ("ALknee", "mat", 87, 100),
            ("ALknee", "mat", 111, 127),
            ("ALknee", "mat", 140, 160),
            ("ARknee", "mat", 179, 200),
            ("ALfoot", "mat", 139, 183),
            ("ARfoot", "mat", 76, 101),
            ("ALshin", "BLknee", 26, 38),
            ("ALthigh", "BLthigh", 28, 48),
            ("ALthigh", "BRshin", 60, 121),
            ("ARthigh", "BLshin", 79, 103),
            ("ARfoot", "mat", 129, 157),
        ],
        {
            "reach": 23,
            "mobile": [("AR", 127, 144)],
            "fade": 5,
            "pull": 22,
            "uncross": True,
            "preserve": "draped",
        },
    ),
    "guillotine-defense": (
        [
            ("ARknee", "BLleg", 54, 154),
            ("ARshin", "BLshin", 56, 155),
            ("ARfoot", "mat", 58, 210),
            ("ARknee", "mat", 165, 210),
            ("ALfoot", "mat", 185, 210),
        ],
        {
            "reach": 23,
            "mobile": [("AL", 174, 210)],
            "fade": 5,
            "pull": 22,
            "uncross": True,
            "guard_fit": True,
        },
    ),
    "headlock-escape-2": (
        [
            ("ALshin", "Bhead", 64, 120),
            ("ARknee", "Bhead", 69, 120),
            ("ARknee", "mat", 81, 120),
            ("ARfoot", "mat", 105, 120),
        ],
        {"reach": 23, "fade": 5},
    ),
    "hip-toss": (
        [
            ("BLknee", "mat", 94, 120),
            ("BLfoot", "BRankle", 105, 120),
            ("BLfoot", "mat", 85, 120),
        ],
        {
            "reach": 23,
            "mobile": [("BR", 86, 120)],
            "fade": 5,
            "pull": 22,
            "uncross": True,
            "preserve": "draped",
        },
    ),
    "rear-takedown": (
        [
            ("ALfoot", "BLfoot", 21, 31),
            ("ALknee", "mat", 33, 67),
            ("ALknee", "mat", 81, 104),
            ("ALfoot", "mat", 29, 104),
            ("ARfoot", "mat", 43, 104),
            ("BLknee", "mat", 65, 100),
            ("ALthigh", "BRthigh", 33, 55),
            ("ARfoot", "BLthigh", 69, 104),
            ("BLfoot", "mat", 55, 104),
            ("BRfoot", "BLshin", 60, 102),
        ],
        {
            "reach": 23,
            "mobile": [("BL", 21, 31), ("BL", 46, 104), ("BR", 46, 104)],
            "pull": 22,
            "fade": 5,
            "uncross": True,
            "preserve": "draped",
        },
    ),
    "standing-headlock-defense": (
        [
            ("ALfoot", "BRfoot", 30, 35),
            ("ALknee", "mat", 67, 144),
            ("ARfoot", "mat", 76, 144),
            ("BLfoot", "mat", 82, 108),
            ("BLfoot", "BRfoot", 78, 105),
            ("ARfoot", "BLthigh", 118, 144),
            ("BLknee", "mat", 94, 102),
        ],
        {
            "reach": 23,
            "mobile": [("BL", 52, 110), ("BR", 52, 110)],
            "fade": 5,
            "pull": 22,
            "uncross": True,
            "preserve": "draped",
        },
    ),
}


def fit_mount(paired, src):
    # Guide the left foot under the right calf as the legs unwind. This
    # puts both shins on the recorded side before clearing the trouser hems.
    frames = np.arange(len(src))
    prep = tc.ease(frames, 299, 312)[:, None]
    exit = tc.ease(frames, 305, 319)[:, None]
    d = np.zeros((len(src), 2, tc.N, 3))
    d[:, 0, 9] = prep * [-3, 2, -6] + exit * [-4, 2, -6]
    d[:, 0, 10] = prep * [-4, 2, -8] + exit * [-4, 1, 3]
    d[:, 0, 11] = prep * [3, -1, 0] + exit * [3, -1, 0]
    d[:, 0, 12] = prep * [3, -2, 0] + exit * [6, -2, 0]
    return fit_legs(
        paired,
        tc.deform(src, d),
        "straight-armlock-mount",
        [
            ("ALknee", "mat", 0, 143),
            ("ARknee", "mat", 0, 132),
            ("ARfoot", "mat", 115, 144),
            ("ALfoot", "mat", 157, 166),
            ("ALshin", "Bwaist", 0, 149),
            ("ALshin", "Bhead", 187, 296),
            ("ARshin", "Bchest", 186, 298),
            ("ALfoot", "mat", 177, 294),
            ("ARfoot", "mat", 175, 296),
            ("ALshin", "ARshin", 311, 320),
            ("ARfoot", "ALshin", 314, 320),
        ],
        fade=9,
        reach=34,
        pull=16,
        contact_limit=None,
        guard_fit=True,
        preserve=None,
    )


def fit_legs_and_feet(paired, src, slug, motion, wardrobe):
    """Fit both fighters after the last grip transfer, keeping hand controls fixed."""
    if slug in CONTACTS:
        windows, options = CONTACTS[slug]
        return fit_legs(paired, src, slug, windows, **options)
    if slug == "straight-armlock-mount":
        return fit_mount(paired, src)
    if slug in {
        "kimura-guard",
        "guillotine-choke",
        "rear-naked-choke",
        "purple-omoplata",
        "straight-armlock-guard",
        "triangle-choke",
    }:
        result = fit_guard(paired, src, slug, motion, wardrobe)
        if slug == "straight-armlock-guard":
            result = fit_legs(
                paired,
                result,
                slug,
                [
                    ("ARshin", "Bchest", 91, 127),
                    ("ARankle", "ALankle", 98, 127),
                    ("ARfoot", "ALfoot", 110, 127),
                ],
                fade=7,
                reach=40,
                pull=10,
                guard_fit=True,
                preserve="all",
                contact_limit=None,
            )
            return _ankles(turn_insteps(paired, result, armbar=True), slug, wardrobe)
        # The partner tucks the shins together under a closed guard. Keep
        # the knees down and untangle the insteps before the legs open.
        if slug == "kimura-guard":
            result = fit_legs(
                paired,
                result,
                slug,
                [("BLknee", "mat", 0, 120), ("BRknee", "mat", 0, 120)],
                reach=23,
                fade=7,
                pull=16,
                uncross=True,
                preserve="draped",
            )
            result = _ankles(result, slug, wardrobe, actor=1)
            return fit_kimura_open(paired, result, motion, wardrobe)
        if slug == "triangle-choke":
            result = fit_legs(
                paired,
                result,
                slug,
                [("BLknee", "mat", 52, 117), ("BRknee", "mat", 52, 117)],
                reach=23,
                fade=9,
                pull=12,
                uncross=True,
                preserve="draped",
            )
        return result
    return fit_sweep(paired, src, slug)
