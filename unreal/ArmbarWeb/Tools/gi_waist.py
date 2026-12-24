"""Fit the waist layers and free belt ends on the study rig (Z-up centimetres)."""
import numpy as np

from gi_torso import _smooth

# The original belt wrap uses this blend of spine_01 and pelvis.
SPINE = .94253981


def _offset(key, points):
    x, y, z = points.T
    zero = np.zeros_like(z)
    if key == "jacket":
        # Seat the two lapels inside the elliptical double wrap.
        r = np.hypot(x / 16.7463, (y + 34.427) / 12.2976)
        tuck = np.maximum(r - .960, 0) * _smooth((z - 93) / 5) * _smooth((110 - z) / 4)
        return np.column_stack((-tuck * x, -tuck * (y + 34.427), zero))
    if key == "pants":
        # Compress the front of the thigh under the skirt in a high guard.
        fold = _smooth((y + 36) / 9) * _smooth((z - 65.8) / 4) * _smooth((90 - z) / 10)
        # Roll the inside panel underneath the jacket as the knee rises.
        # Preserve the side seams, the seat and the entire knee panel.
        front = y - 1.82 * fold
        centre = _smooth((21 - abs(x)) / 9) * _smooth((front + 43) / 9)
        tuck = centre * _smooth((z - 66) / 10) * _smooth((96 - z) / 10)
        return np.column_stack((zero, front - y - 4.5 * tuck, zero))
    # Keep enough free length to show the rank stripes, with a curved
    # return over the front of the skirt. The knot and band stay fixed.
    drop = 100 - z
    return np.column_stack((zero, 3.55 * _smooth(drop / 21), .35 * drop))


def fit_waist(key, position, normal, joints, weights):
    tails = key == "belt" or key.startswith("stripe-")
    if not tails and key not in ("jacket", "pants"):
        return
    z = position[:, 2]
    mask = (z < 100) & (position[:, 1] > -22) if tails else (z > 66) & (z < 114)
    points = position[mask].astype(float)
    x, y, z = points.T

    if tails:
        # Share some lift between the thighs when the legs cross. Use
        # exactly the same falloff on the stripe meshes and their backing.
        lift = .39 * _smooth((100 - z) / 23)
        weights[mask] *= 1 - lift[:, None]
        joints[mask, 2] = np.where(x > 0, 55, 60)
        joints[mask, 3] = np.where(x > 0, 60, 55)
        weights[mask, 2] = .68 * lift
        weights[mask, 3] = .32 * lift
    else:
        # Both layers follow the wrap through waist bends. Release the
        # back toward the pelvis and the upper jacket toward the ribs.
        ids = joints[mask]
        if key == "pants":
            # Retain each inside seam's leg assignment. Distribute the
            # transition over the whole thigh to avoid a stretched row.
            t = np.clip((z - 65.8) / 20.8, 0, 1)
            link = .74 * t + .26 * _smooth(t)
            spine = SPINE * _smooth((z - 78) / 20)
            mass = weights[mask] * ((ids == 55) | (ids == 60))
            mass = mass / np.maximum(.0001, mass.sum(1, keepdims=True))
        else:
            link = _smooth((z - 66) / 17) * _smooth((114 - z) / 7)
            spine = SPINE - .65 * _smooth((-y - 23) / 14) * _smooth((98 - z) / 18)
            mass = weights[mask].astype(float)
        anchored = (ids == 1) * (1 - spine[:, None]) + (ids == 2) * spine[:, None]
        fitted = (1 - link[:, None]) * mass + link[:, None] * anchored
        # The last knee row shares the thigh inset, but retains all
        # four knee controls through 67 cm.
        skin = z >= 67
        weights[np.flatnonzero(mask)[skin]] = fitted[skin] / fitted[skin].sum(axis=1, keepdims=True)

    position[mask] += _offset(key, points)
    # Transform the authored normals with the local slope of the fabric.
    step = .5
    slope = np.stack([(_offset(key, points + d) - _offset(key, points - d)) / (2 * step)
                      for d in np.eye(3) * step], axis=1)
    n = np.linalg.solve(np.eye(3) + slope, normal[mask, :, None])[:, :, 0]
    normal[mask] = n / np.linalg.norm(n, axis=1, keepdims=True)

# Compression intervals on the 24 fps timeline. Each pair is (forward, up)
# in cm in the belt frame at the pelvis, left thigh and right thigh.
PRESSURE = {
    "double-ankle-sweep": [(111, 141, 4, (2.1, -3), (0, 3), (0, 3))],
    "elbow-escape-fish-hook": [(64, 65, 6, (2, -3), (2, 0), (2, 0))],
    "hook-sweep": [
        # Release the near cuff as the far thigh rolls under the knot.
        (83, 89, 5, (6, -3), (-2, 2), (4, -2)),
        (95, 95, 3, (1, 0), (0, 0), (0, 0)),
    ],
    "standing-headlock-defense": [(48, 51, 5, (2.1, 0), (0, 0), (0, 0))],
}


def fold_waist(palette, slug):
    """Ease the raised thigh under the knot during the four deepest folds."""
    if slug not in PRESSURE:
        return
    frame = np.arange(len(palette))
    basis = (1 - SPINE) * palette[:, 1, :, 1:3] + SPINE * palette[:, 2, :, 1:3]
    for first, last, fade, hip, left, right in PRESSURE[slug]:
        strength = _smooth(1 + np.minimum(frame - first, last - frame) / fade)
        palette[:, 1, :, 3] += (basis @ hip) * strength[:, None]
        # Fade the offset to zero at the knee so the planted shins and
        # their cuffs stay on the original contact path.
        for joint, leg in ((55, left), (60, right)):
            slope = (basis @ leg) * strength[:, None] / 24
            palette[:, joint, :, 2] += slope
            palette[:, joint, :, 3] -= slope * 51.2368

    if slug == "double-ankle-sweep":
        # Compress the back hem as the second fighter lands. The front
        # edge remains at the waist and the mat no longer cuts the skirt.
        rise = 4.3 * _smooth((frame - 58) / 10) / 26
        palette[:, 66, 2, 1] -= rise
        palette[:, 66, 2, 3] -= 24 * rise
