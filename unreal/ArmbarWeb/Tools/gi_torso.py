"""Fit the gi to the waist and ribs in the shared Z-up bind pose, in cm."""
import numpy as np

from gi_collar import sleeve_panels


def _smooth(t):
    t = np.clip(t, 0., 1.)
    return t*t*(3 - 2*t)


def _offset(p, jacket):
    x, y, z = p.T
    # The double wrap runs from 98 to 105. Keep the band parallel, release
    # the skirt over the hips and taper up to the full width of the rib cage.
    # Belt ends and rank stripes below the skirt transition hang freely.
    waist = _smooth((z - 83) / 15) * _smooth((133 - z) / 28)
    # Keep the knot broad. Meet the original exposed chest under the V
    # earlier than the sides and back, which carry the longer taper.
    side = _smooth((abs(x) - 3) / 11)
    front = _smooth((y + 34) / 10)
    center = (1 - side) * front
    across = -.191 * x * waist * (1 - .75 * center)
    depth = -.146 * (y + 34) * waist * (1 - center * _smooth((z - 105) / 9))
    if jacket:
        # Short folds from the cinch fan toward the side seams. Let the
        # lining follow the cloth without pulling the lapels off the chest.
        direction = (y + 34) / 14
        height = z - 109.3 - 4.3 * direction - .9 * np.sign(x)
        fold = 1.13 * np.exp(-(height / 2.7)**2) - .42 * np.exp(-((height - 3.7) / 2.1)**2)
        fold += .60 * np.exp(-((height - 10 - .3*x) / 3.2)**2)
        back = _smooth((-y - 34) / 8)
        fold *= side * _smooth((z - 105 - 2 * back) / 3) * _smooth((132 - z) / 9)
        # Tuck the two back corners under the wrap. In a deep forward
        # bend the upper edge otherwise passes through the first fold.
        fold -= .54 * side * back * _smooth((z - 94) / 6) * _smooth((110 - z) / 4)
        across += fold * x / 20
        # Long shallow creases from the outer chest down to the knot.
        pleat = abs(x) - 9 - .27 * (z - 105) + 1.4 * np.sign(x)
        ridge = np.exp(-(pleat / 2.7)**2) - .8 * np.exp(-((pleat - 3) / 2.3)**2)
        depth += fold * direction + .62 * ridge * front * _smooth((z - 105) / 7) * _smooth((132 - z) / 13)
    return np.column_stack((across, depth, np.zeros_like(z)))


def fit_torso(key, position, normal, faces):
    """Move all layers together without changing joint pivots or skin weights."""
    if key not in ("jacket", "pants", "belt"):
        return
    z = position[:, 2]
    use = (z > 83) & (z < 133)
    if key == "jacket":
        use &= ~sleeve_panels(position, faces)
    points = position[use].astype(float)
    jacket = key == "jacket"
    position[use] += _offset(points, jacket)
    # Apply the inverse transpose to the authored normals. Sample the slope
    # across a cloth edge so the lighting stays continuous over the gathers.
    step = .8
    slope = np.stack([(_offset(points+d, jacket) - _offset(points-d, jacket)) / (2*step)
                      for d in np.eye(3)*step], axis=1)
    n = np.linalg.solve(np.eye(3) + slope, normal[use, :, None])[:, :, 0]
    normal[use] = n / np.linalg.norm(n, axis=1, keepdims=True)
