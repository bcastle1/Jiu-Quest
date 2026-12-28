"""Keep the lead hand clear of its own trousers, jacket and sleeve."""
import numpy as np
from gi_contact import CLOTH_SLOTS
from library_motion import unit


def clear_self_contacts(slug, palette):
    """Apply the final 24 fps contact adjustments in place."""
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
