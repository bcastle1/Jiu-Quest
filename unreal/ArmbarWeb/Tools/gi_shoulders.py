"""Blend the separate sleeve cap and chest panels of the shared gi."""
import numpy as np

from gi_collar import sleeve_panels


def _fade(t):
    t = np.clip(t, 0., 1.)
    return t * t * (3 - 2 * t)


def blend_shoulders(position, normal, joints, weights, faces):
    """Fit the shoulder seams in bind centimetres, with Z up."""
    x, y, z = position.T
    side = np.abs(x)
    sleeve = sleeve_panels(position, faces)
    # Keep the lapels, emblem, lower jacket and elbow controls untouched.
    blend = (_fade((side - 12)/4) * _fade((33 - side)/7)
             * _fade((z - 126)/9) * _fade((-27 - y)/4))
    blend[sleeve] = _fade((33 - side[sleeve])/7)
    active = np.flatnonzero(blend > 0)
    support = np.flatnonzero((side > 4) & (side < 34.5) & (z > 121))
    # Weight by cloth area so the lining and the denser UV seams do not
    # pull the fit toward either panel.
    a, b, c = position[faces].transpose(1, 0, 2)
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    area = np.bincount(faces.ravel(), np.repeat(area, 3), minlength=len(x))
    bones, indices = np.unique(joints, return_inverse=True)
    skin = np.zeros((len(x), len(bones)))
    np.add.at(skin, (np.arange(len(x))[:, None], indices.reshape(joints.shape)), weights)
    result = np.empty_like(skin[active])
    shading = np.empty_like(normal[active])
    for start in range(0, len(active), 256):
        block = slice(start, start + 256)
        ids = active[block]
        delta = position[ids, None] - position[support]
        d2 = np.einsum("ijk,ijk->ij", delta, delta)
        # Nearby layers should move together, even across disconnected seams.
        kernel = np.exp(-d2 / (2 * 3.45**2)) * area[support]
        kernel *= (x[ids, None] * x[support] > 0)
        kernel /= kernel.sum(1, keepdims=True)
        result[block] = kernel @ skin[support]
        # Average the surface direction only with faces on the same side.
        agree = normal[ids] @ normal[support].T
        kernel *= _fade((agree + .12) / .52)
        shading[block] = kernel @ normal[support]
    alpha = blend[active, None]
    delta = result - skin[active]
    # Keep the contact surface where palms wrap the top and back of the cap.
    grip = np.maximum(_fade((z - 140)/6), _fade((-y - 39)/3)) * _fade((side - 8)/5)
    # Limit weight transfer under the biceps, leaving the inner seam free.
    lower = _fade((side - 17)/6) * _fade((140 - z)/4)
    variation = np.abs(delta).sum(1) / 2
    limit = np.minimum(1, .025 / np.maximum(variation, 1.e-6))
    amount = 1 - sleeve[active] * lower[active] * (1 - limit)
    amount *= 1 - sleeve[active] * grip[active]
    fitted = skin[active] + alpha * amount[:, None] * delta
    best = np.argsort(-fitted, axis=1)[:, :4]
    four = np.take_along_axis(fitted, best, axis=1)
    joints[active] = bones[best]
    weights[active] = four / four.sum(1, keepdims=True)
    shading /= np.maximum(np.linalg.norm(shading, axis=1, keepdims=True), 1.e-8)
    out = normal[active] + alpha * (shading - normal[active])
    normal[active] = out / np.linalg.norm(out, axis=1, keepdims=True)
