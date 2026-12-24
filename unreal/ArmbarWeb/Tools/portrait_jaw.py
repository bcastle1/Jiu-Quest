"""Soften the mandibular rim and carry it into the skinned throat in head-local cm."""

import numpy as np

from portrait_nape import _fade, refine_profile


def _coverage(p):
    x, y, z = p.T
    r = np.hypot(x, z)
    # Stop before the lips, ears and the rear neck. Inside the closed
    # underside the last rows sink back into the body under the collar.
    return (_fade(3.65, 5.84, -y) * _fade(1.1, 3.7, z) *
            _fade(2.35, 3.95, r) * _fade(9.7, 8.65, r))


def _smooth(points, edges, factor):
    # Average on the welded mesh. Split texture islands must follow the
    # same curve, otherwise the jaw opens at the corners during a turn.
    _, first, weld = np.unique(points.round(4), axis=0, return_index=True, return_inverse=True)
    a, b = np.unique(weld[edges], axis=0).T
    count = np.maximum(1, np.bincount(a, minlength=len(first)))
    p = points[first].copy()
    for _ in range(3):
        total = np.zeros_like(p)
        np.add.at(total, a, p[b])
        p += factor[first, None] * (total / count[:, None] - p)
    return p[weld]


def round_jaw(verts, indices, bind, head, tone):
    axes = [0, 2, 1]
    basis = bind[:3, :3]
    p = (verts["position"][:, axes] - bind[:3, 3] * 100) @ basis
    tri = indices.reshape(-1, 3)
    initial = len(p)
    for step in (.78, .46, .33, .33):
        verts, p, tri = refine_profile(verts, p, tri, _coverage, step)
        edges = np.stack((tri, np.roll(tri, -1, 1)), axis=-1).reshape(-1, 2)
        p = _smooth(p, edges, .29 * _coverage(p))

    ids = np.flatnonzero((_coverage(p) > 0) | (np.arange(len(p)) >= initial))
    amount = _coverage(p[ids])
    x, y, z = p[ids].T
    r = np.hypot(x, z)
    front = z / np.maximum(.01, r)
    # Use a diagonal parameter that increases both under the jaw and
    # down the throat. Round the meeting of the two surfaces instead of
    # leaving the flat closing fan intersecting the top of the torso.
    s = -y - r
    throat = 5.78 + .35 * (s - 2.5) - .38 * (1 - front)
    d = throat - r
    width = 1.86
    offset = np.maximum(d, 0) + .25 / width * np.maximum(width - np.abs(d), 0) ** 2
    offset *= amount * _fade(4.65, 3.08, s)
    radius = r + offset
    height = -y + offset
    scale = radius / np.maximum(.01, r)
    p[ids] = np.column_stack((x * scale, -height, z * scale))
    verts["position"][ids] = (p[ids] @ basis.T + bind[:3, 3] * 100)[:, axes]

    # Match the neck and upper-spine influences at the front of the body.
    # Leave the chin itself on the skull so it follows the mouth.
    follow = _fade(-.56, 3.32, s)
    spine = .365 * follow * _fade(-1.8, 3.4, s)
    weights = np.column_stack((1 - .80 * follow, .80 * follow - spine, spine))
    verts["joints"][ids, :3] = [head, 53, 4]
    verts["weights"][ids, :3] += amount[:, None] * (weights - verts["weights"][ids, :3])

    # Let the light turn under the chin before it reaches the common
    # neck normal. Avoid stretching the dark beard samples down the throat.
    under = _fade(4.9, 6.98, height) * _fade(2.7, -.1, s)
    radial = np.column_stack((p[ids, 0], -1.94 - 10.5 * under, p[ids, 2] + .48))
    normal = (radial @ basis.T)[:, axes]

    def unit(a):
        return a / np.maximum(1.e-8, np.linalg.norm(a, axis=1, keepdims=True))

    mix = amount[:, None]
    verts["normal"][ids] = unit(verts["normal"][ids] * (1 - mix) + unit(normal) * mix)
    shade = .912 - .074 * under
    rgb = verts["rgba"][ids, :3].astype(float)
    verts["rgba"][ids, :3] = np.rint(rgb + mix * (shade[:, None] * tone - rgb))
    return verts, tri.ravel()
