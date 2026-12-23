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

def _drape(points):
    # In the bind pose +Y is the crook of each elbow. Measure around the
    # sleeve so the fabric and lining follow the same creases at UV splits.
    across, y, z = points.T
    x = np.abs(across)
    radial = np.column_stack((y + 39.25, z - 141.8))
    radial /= np.linalg.norm(radial, axis=1, keepdims=True)
    front, outer = radial.T
    side = np.sign(across)

    def pleat(distance, width):
        # A soft rolled edge meeting a narrower hollow on one side.
        d = distance / width
        return np.exp(-.5 * d*d) - .83 * np.exp(-((d - 1.65) / 1.12)**2)

    # Leave the cap smooth at the collar. Two short diagonal gathers
    # spread away from the underarm, with slack below the triceps.
    cap = .59 * pleat(x - 21.9 + 4.3*front + 1.1*outer - .38*side, 1.48)
    cap *= .16 + .84 * outer**2
    cap += .49 * (.78 + .22*outer) * pleat(28.1 - x + 5*front + .35*outer, 1.64)
    cap += (.25 * outer**2 - .18) * np.exp(-.5*((x - 24) / 3.8)**2)
    slack = (.46 - .20*front) * np.exp(-.5*((x - 36.8) / 3.60)**2)

    # Folds fan out from the inside of the bend. The fabric pulled tight
    # over the elbow point has much less relief than the compressed side.
    bend = .65 * pleat(x - 39.1 - 5.3*front - 1.05*outer, 1.67)
    bend += .54 * pleat(46.4 - x - 3.2*front + .97*outer + .23*side, 1.51)
    bend *= _ramp(front, -.94, -.15)[0]
    elbow = _ramp(x, 30, 40)[0] * _ramp(front, .08, .81)[0]
    amount = (cap + slack + bend) * (1 - elbow) - .39*elbow
    amount *= _ramp(x, 17, 21)[0] * _ramp(x, 50.6, 47)[0]
    return radial * amount[:, None]


def drape_sleeves(position, normal, faces, color):
    """Add ease after blending the shoulder seam, before the wrist lining."""
    x = np.abs(position[:, 0])
    use = sleeve_panels(position, faces) & (x > 17) & (x < 50.6)
    cloth = position[use].astype(float)
    # Transform the smoothed normals with the cloth rather than averaging
    # across the folds or splitting the shading at the texture seams.
    # Sample the neighboring edges to avoid a sawtooth highlight on diagonal creases.
    step = 1.15
    jacobian_t = np.stack([(_drape(cloth + d) - _drape(cloth - d)) / (2 * step)
                           for d in np.eye(3) * step], axis=1)
    jacobian_t = np.eye(3) + np.pad(jacobian_t, ((0, 0), (0, 0), (1, 0)))
    shading = np.linalg.solve(jacobian_t, normal[use, :, None])[:, :, 0]
    normal[use] = shading / np.linalg.norm(shading, axis=1, keepdims=True)
    offset = _drape(cloth)
    position[use, 1:] += offset

    # The fabric occludes soft ambient light in the valleys. Sample both
    # sides of each fold, leaving the original tint and alpha intact.
    span = np.array([2.4, 0., 0.])
    hollow = .5 * (_drape(cloth - span) + _drape(cloth + span)) - offset
    depth = np.sum(hollow * normal[use, 1:], axis=1)
    light = 1 - np.clip(.14 * depth, -.037, .165)
    color[use, :3] = np.minimum(255, np.rint(color[use, :3] * light[:, None]))
