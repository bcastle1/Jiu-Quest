"""Shape both gi sleeves in the shared Z-up rest pose, in centimetres."""
import numpy as np

from gi_collar import sleeve_panels


def _ramp(x, start, end):
    t = np.clip((x - start) / (end - start), 0., 1.)
    return t*t*(3 - 2*t), 6*t*(1 - t)/(end - start)


def fit_upper_arms(position, normal, faces):
    # The sleeve caps overlap the chest. Follow both layers of the
    # sleeves from the forearms without widening the lapels.
    side = np.abs(position[:, 0])
    use = sleeve_panels(position, faces) & (side > 13) & (side < 45.5)
    x = side[use]
    cap, dc = _ramp(x, 13, 22)
    taper, dt = _ramp(x, 45.5, 33.5)
    # The upper sleeve is flatter vertically. Round it about the centre
    # of the cloth, just below the bone, then meet the original elbow.
    gain = np.array([.22, .29])
    scale = 1 + (cap * taper)[:, None] * gain
    slope = ((dc * taper + cap * dt) * np.sign(position[use, 0]))[:, None] * gain
    radial = position[use, 1:] - [-39.25, 141.5]
    position[use, 1:] += radial * (scale - 1)

    # Inverse transpose of the varying section scale. Keep the authored
    # folds and turn their normals with the slope of the shoulder and arm.
    n = normal[use].astype(float)
    n[:, 1:] /= scale
    n[:, 0] -= np.sum(n[:, 1:] * radial * slope, axis=1)
    normal[use] = n / np.linalg.norm(n, axis=1, keepdims=True)
