"""Refine the back of a portrait in head-local centimetres before packing."""

import numpy as np


def _fade(a, b, value):
    t = np.clip((value - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _coverage(points):
    x, y, z = points.T
    # Stop behind the ears. Keep the lower rim tucked in the moving collar.
    # Triangles folding inward under the chin belong to the recessed cap.
    # Leave them inside the skull even when looking up from under the jaw.
    radius = np.hypot(x, z)
    rear = -z / np.maximum(.1, radius)
    return (_fade(.12, .58, rear) * _fade(10., 6., y) *
            _fade(-7.82, -6.24, y) * _fade(3.9, 4.75, radius))


def refine_profile(verts, points, triangles, coverage, spacing):
    # Both incident faces must split at the same point, even at the boundary
    # of the refined patch. Leave unrelated portrait features alone.
    edges = np.stack((triangles, np.roll(triangles, -1, axis=1)), axis=2)
    edges = np.sort(edges.reshape(-1, 2), axis=1)
    a, b = edges.T
    amount = coverage((points[a] + points[b]) * .5)
    length = np.linalg.norm(points[a] - points[b], axis=1)
    split = (amount > 0) & (length > spacing + .68 * (1 - amount))
    if not split.any():
        return verts, points, triangles

    unique, ids = np.unique(edges[split], axis=0, return_inverse=True)
    cut = np.full(split.shape, -1)
    cut[split] = ids + len(verts)
    cut = cut.reshape(-1, 3)

    a, b = unique.T
    mid = verts[a].copy()
    for field in ("normal", "weights"):
        mid[field] = (verts[field][a] + verts[field][b]) * .5
    mid["rgba"] = np.rint((verts["rgba"][a].astype(float) + verts["rgba"][b]) * .5)
    points = np.vstack((points, (points[a] + points[b]) * .5))

    # Rotate each triangle so the cuts are AB, then BC, then CA.
    # The new triangles share the original winding and leave no T-junctions.
    count = (cut >= 0).sum(axis=1)
    out = [triangles[count == 0]]
    for n in (1, 2, 3):
        mask = count == n
        m = cut[mask]
        start = (m >= 0).argmax(axis=1) if n == 1 else (m < 0).argmax(axis=1) + 1
        columns = (start[:, None] + np.arange(3)) % 3
        a, b, c = np.take_along_axis(triangles[mask], columns, axis=1).T
        d, e, f = np.take_along_axis(m, columns, axis=1).T
        pieces = {
            1: [(a, d, c), (d, b, c)],
            2: [(a, d, c), (d, e, c), (d, b, e)],
            3: [(a, d, f), (d, b, e), (f, e, c), (d, e, f)],
        }
        out.extend(np.column_stack(t) for t in pieces[n])
    return np.concatenate((verts, mid)), points, np.vstack(out).astype("<u4")


def round_nape(verts, indices, bind, head, tone, centre, radii):
    axes = [0, 2, 1]
    basis = bind[:3, :3]
    points = (verts["position"][:, axes] - bind[:3, 3] * 100) @ basis
    tri = indices.reshape(-1, 3)
    initial = len(verts)
    for _ in range(3):
        verts, points, tri = refine_profile(verts, points, tri, _coverage, .59)

    mix = _coverage(points)
    ids = np.flatnonzero((mix > 0) | (np.arange(len(verts)) >= initial))
    m = mix[ids, None]
    x, y, z = points.T
    _, cy, cz = centre * 100
    width, height, depth = radii * 100

    # Continue the common ellipsoid under every haircut. Ease the occiput
    # into a narrower oval just above the lower neck ring.
    def radius(h):
        vertical = np.where(h < cy, 22., height)
        scalp = np.sqrt(np.maximum(.01, 1 - ((h - cy) / vertical) ** 2))
        return scalp + _fade(3.1, -8.8, h) * (.654 - scalp)

    def unit(a):
        return a / np.maximum(1e-8, np.linalg.norm(a, axis=1, keepdims=True))

    rx, rz = x / width, (z - cz) / depth
    length = np.maximum(.01, np.hypot(rx, rz))
    slope = (radius(y + .01) - radius(y - .01)) / .02
    normal = unit(np.column_stack([rx / width, -slope * length, rz / depth])[ids])
    verts["normal"][ids] = unit(verts["normal"][ids] * (1 - m) + (normal @ basis.T)[:, axes] * m)

    # Confine the ear's shadow to the ear. A single dark sample on the
    # original broad triangles would stretch across the shaved scalp.
    ear = _fade(.42, 4.41, -z[ids]) * _fade(-5., -2., y[ids])
    rgb = verts["rgba"][ids, :3].astype(float)
    verts["rgba"][ids, :3] = np.rint(rgb + .84 * ear[:, None] * (tone * .976 - rgb))

    scale = mix * (radius(y) / length - 1)
    x += x * scale
    z += (z - cz) * scale
    verts["position"][ids] = (points[ids] @ basis.T + bind[:3, 3] * 100)[:, axes]

    # Evaluate the bend at each new sample. Interpolating only the old
    # rows would leave straight sections when the head turns or tilts.
    follow = .98 * _fade(1.7, -7.65, y[ids])
    spine = .50 * follow * _fade(-.4, -8.2, y[ids])
    weight = np.column_stack((1 - follow, follow - spine, spine))
    verts["joints"][ids, :3] = [head, 53, 4]
    verts["weights"][ids, :3] += m * (weight - verts["weights"][ids, :3])
    return verts, tri.ravel()
