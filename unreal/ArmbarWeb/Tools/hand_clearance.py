"""Keep each athlete's limbs clear of their own gi after the final grip fit."""
import numpy as np
import technique_contacts as tc
from gi_contact import CLOTH_SLOTS
from library_motion import unit


def clear_self_contacts(slug, palette):
    """Apply the final 24 fps contact adjustments in place."""
    _clear_trouser_contacts(slug, palette)
    if slug == 'double-ankle-sweep':
        # After releasing the ankles the left post must clear the rising
        # knee, including the skin just inside the cuff. Keep the height,
        # finger curl and palm angle while easing the post outward.
        u = np.clip((np.arange(len(palette)) - 149.) / 13., 0., 1.)
        delta = (u*u*(3.-2.*u))[:, None] * [.65, 4., 0.]
        # Once the knee passes, follow the outside of the partner's
        # sleeve, allowing room for both the lining and the outer drape.
        v = np.clip((np.arange(len(palette)) - 160.) / 10., 0., 1.)
        delta[:, 0] += 1.55 * v*v*(3.-2.*v)
        # Taper the shift back to zero at the shoulder. Carry the three
        # elbow controls with the forearm, leaving knee controls alone.
        slope = delta / (46.30115 - 21.2012)
        palette[:, 6, :, 0] += slope
        palette[:, 6, :, 3] -= 21.2012 * slope
        hand = [i for i in range(8, 29) if i not in CLOTH_SLOTS]
        palette[:, :, :, 3][:, [7, 12, 16, 20, *hand]] += delta[:, None, :]
        return
    if slug == 'rear-naked-choke':
        # Let the cuff slide back as the base of the thumb passes the hem.
        t = np.arange(70, 81)
        weight = np.exp(-.5 * ((t - 75.4) / 1.65)**2)
        _ease_cuff(palette[70:81], -.035 * weight, .061 * weight)
    if slug == 'elevator-sweep':
        # The wrist bends into the inside edge while posting on the chest.
        t = np.clip((np.arange(110, len(palette)) - 111) / 12, 0., 1.)
        weight = t*t*(3 - 2*t)
        _ease_cuff(palette[110:], -.102 * weight, -.037 * weight)
    if slug in ('elevator-sweep', 'guillotine-choke'):
        if slug == 'elevator-sweep':
            joints, start, end, ramp, amount = (55, 24), 19, 36, 7, .13
        else:
            joints, start, end, ramp, amount = (60, 48), 56, 58, 6, .12
        # The wrist is pinned against the other athlete's jacket. Compress
        # the trouser front in the local thigh frame, fading through the
        # first knee control. Keep the thigh axis at rest Y = -36.3 cm
        # fixed and preserve both hands and the opponent's grip.
        time = np.arange(len(palette))
        u = np.clip(1 - np.maximum(start - time, time - end) / ramp, 0., 1.)
        fold = (amount * u*u*(3.-2.*u))[:, None]
        for joint in joints:
            adjust = -palette[:, joint, :, 1] * fold
            palette[:, joint, :, 1] += adjust
            palette[:, joint, :, 3] += 36.3 * adjust
        return
    if slug != 'triangle-choke':
        return
    # The index grazes the left hem in frame 6. Ease the palm away by
    # 1.4 mm along the panel normal, leaving the curl and the elbow intact.
    u = np.maximum(0., 1. - np.abs(np.arange(len(palette)) - 6) / 5.)
    delta = (u*u*(3.-2.*u))[:, None] * [-.10, .10, .025]
    # Match Sleeve.apply's interpolation along the rest X axis. Exclude
    # the end markers that control the sleeves and knees from this move.
    slope = delta / (70.64873 - 46.30115)
    palette[:, 7, :, 0] += slope
    palette[:, 7, :, 3] -= 46.30115 * slope
    hand = [i for i in range(8, 29) if i not in CLOTH_SLOTS]
    palette[:, :, :, 3][:, hand] += delta[:, None, :]


def _ease_cuff(palette, y, z):
    """Tilt the left cuff along the forearm without moving either joint."""
    elbow = np.array([46.30115, -40., 142.54688])
    wrist = np.array([70.64873, -39.24, 142.54689])
    axis = unit(wrist - elbow)
    # Each shear vanishes along the whole elbow-to-wrist line. Only the
    # fabric and blended edge of the wrist move. The grip stays fixed.
    tangents = np.array([[-axis[1] / axis[0], 1., 0.], [-axis[2] / axis[0], 0., 1.]])
    arm = palette[:, 7].astype(float)
    basis = arm[:, :, :3]
    reach = unit(basis @ axis)
    shift = reach[:, :, None] * (np.stack([y, z], axis=-1) @ tangents)[:, None, :]
    palette[:, 7, :, 3] = arm[:, :, 3] - shift @ wrist
    palette[:, 7, :, :3] = basis + shift


# Actor, knee anchor, eased contact window and knee displacement in Unreal cm.
# Anchor 9 is the left knee, 11 is the right.
_SLEEVE_CLEARANCE = {
    'americana-armlock': (0, 11, (54, 64, 65, 71), (1., -3.75, 0.)),
    'trap-roll-punch-block': (1, 11, (118, 123, 130, 135), (0., .4, 0.)),
    'rear-takedown': (0, 11, (87, 93, 93, 99), (-2., 2., 0.)),
    'purple-omoplata': (0, 9, (160, 166, 168, 173), (1., 1., -1.3)),
    'standing-headlock-defense': (0, 11, (46, 50, 50, 51), (-.7, 0., 0.)),
}


def _clear_trouser_contacts(slug, palette):
    f = np.arange(len(palette))
    if slug in _SLEEVE_CLEARANCE:
        # Keep the knee clear of the passing sleeve. The anchor field carries
        # all three knee controls and tapers to zero at the hip and ankle.
        actor, knee, (start, enter, leave, end), shift = _SLEEVE_CLEARANCE[slug]
        tuck = tc.ease(f, start, enter) * tc.ease(f, end, leave)
        offsets = np.zeros((len(f), 2, tc.N, 3))
        offsets[:, actor, knee] = tuck[:, None] * shift
        palette[:] = tc.deform(palette, offsets)
    elif slug == 'rear-naked-choke':
        # Lift the inside edge of each hem as the heels hook over the hips.
        right = .37 * tc.ease(f, 8, 2) + .097 * tc.ease(f, 65, 71) * tc.ease(f, 80, 73)
        left = -.04 * tc.ease(f, 42, 46) * tc.ease(f, 50, 46)
        _tilt_hem(palette[:, 61], -1, right, 0.)
        _tilt_hem(palette[:, 56], 1, left, 0.)
    elif slug == 'trap-roll-escape':
        # Tilt only across the cuff to preserve calf depth during the roll.
        roll = tc.ease(f, 45, 49) * tc.ease(f, 54, 50)
        _tilt_hem(palette[:, 65 + 61], -1, .16 * roll, 0.)


def _tilt_hem(shin, side, x, y):
    """Tilt the cuff along the shin, fixing both pivots and the entire foot."""
    ankle = np.array([side * 11.43051, -41.45003, 5.64683])
    axis = np.array([0., 5.14, 45.59])
    along = unit(shin[:, :, :3] @ axis)
    # Both tangents vanish on the shin axis. Only the rim changes height.
    slope = x[:, None] * [1., 0., 0.] + np.asarray(y)[..., None] * [0., 1., -axis[1]/axis[2]]
    change = along[:, :, None] * slope[:, None, :]
    shin[:, :, :3] += change
    shin[:, :, 3] -= change @ ankle
