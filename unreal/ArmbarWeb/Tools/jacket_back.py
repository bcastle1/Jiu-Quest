"""Relax the back of the UpperGiJacket in its GLB bind pose (metres)."""
import numpy as np


def _ramp(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0., 1.)
    return t * t * (3. - 2. * t)


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1.e-10)


def smooth_jacket(p, n, j, w, tri):
    """Return the fitted jacket, retaining the original UV splits and four weights."""
    # Gather UV duplicates at 0.01 mm precision. The separate inner and outer
    # cloth surfaces are only a few mm apart, so use triangle neighbours.
    _, inv, count = np.unique(np.rint(p * 1.e5).astype(np.int32), axis=0,
                              return_inverse=True, return_counts=True)
    inv = inv.ravel()
    size = len(count)

    def gather(values):
        total = np.zeros((size, 3))
        np.add.at(total, inv, values)
        return total / count[:, None]

    pos, ref = gather(p), _unit(gather(n))
    x, y, z = pos.T
    side = abs(x)
    # Keep the collar, lapels, hem and free sleeves in their original shape.
    neck = 1. - _ramp(.073, .144, side)
    mask = (_ramp(1.045, 1.18, y) * (1. - _ramp(1.452, 1.505, y + .037 * neck))
            * _ramp(.354, .425, -z) * (1. - _ramp(.194, .263, side)))
    active = mask > 0
    faces = inv[tri]
    u = faces.ravel()
    v = faces[:, [1, 2, 0]].ravel()
    # Find which panels extend out to the arms. The inner ends of those tubes
    # overlap the torso under the shoulder blades, even at rest.
    sleeve = side > .4
    while True:
        prev = sleeve.copy()
        np.logical_or.at(sleeve, u, prev[v])
        if np.array_equal(prev, sleeve):
            break

    edges = np.unique(np.r_[u * size + v, v * size + u])
    src, dst = np.divmod(edges, size)
    use = active[src] & (src != dst)
    src, dst = src[use], dst[use]
    # Avoid dragging opposite faces of a folded seam through one another.
    align = np.sum(ref[src] * ref[dst], axis=1)
    length = np.linalg.norm(pos[src] - pos[dst], axis=1)
    coeff = _ramp(-.15, .65, align) / np.maximum(length, .008)
    total = np.bincount(src, weights=coeff, minlength=size)
    coeff /= np.maximum(total[src], 1.e-10)

    def soften(values, passes):
        out = values.copy()
        rate = .7 * mask * (total > 0)
        for _ in range(passes):
            for col in out.T:
                avg = np.bincount(src, weights=coeff * col[dst], minlength=size)
                col += rate * (avg - col)
        return out

    # Relax depth without changing the width or height of the garment. Leave
    # room over the shoulder blades and tuck the sleeve ends under the back.
    depth = soften(pos[:, 2:3], 11).ravel()
    overlap = (1. - _ramp(.154, .242, side)) * _ramp(.385, .462, -z)
    depth += mask * np.where(sleeve, .015 * overlap,
                             -.004 * _ramp(.24, .85, abs(ref[:, 2])))
    pos[:, 2] = depth

    # Average the moving joints as well as the surface. Scapular cloth follows
    # the upper spine (4) and clavicles, with arm flexion fading in laterally.
    bones, indices = np.unique(j, return_inverse=True)
    weights = np.zeros((size, len(bones)))
    np.add.at(weights, (inv[:, None], indices.reshape(j.shape)), w)
    weights /= count[:, None]
    local = np.any(weights[active] > 0., axis=0)
    weights[:, local] = soften(weights[:, local], 9)
    arms = np.isin(bones, [6, 30])
    transfer = .82 * mask * (1. - _ramp(.095, .216, side))
    removed = weights[:, arms] * transfer[:, None]
    weights[:, arms] -= removed
    weights[:, bones == 4] += removed.sum(axis=1, keepdims=True)
    best = np.argsort(-weights[active], axis=1)[:, :4]
    four = np.take_along_axis(weights[active], best, axis=1)
    four /= np.maximum(four.sum(axis=1, keepdims=True), 1.e-10)

    # Rebuild area-weighted normals across each welded seam and feather them
    # into the untouched authored shading at the boundary.
    a, b, c = pos[faces].transpose(1, 0, 2)
    face_n = np.cross(b - a, c - a)
    normals = np.zeros_like(pos)
    for corner in faces.T:
        np.add.at(normals, corner, face_n)
    normals[np.sum(normals * ref, axis=1) < 0.] *= -1
    normals = _unit(soften(_unit(normals), 2))
    normals = _unit(ref + mask[:, None] * (normals - ref))

    p, n, j, w = (a.copy() for a in (p, n, j, w))
    use = active[inv]
    region = np.cumsum(active)[inv[use]] - 1
    p[use], n[use] = pos[inv[use]], normals[inv[use]]
    j[use], w[use] = bones[best[region]], four[region]
    return p, n, j, w
