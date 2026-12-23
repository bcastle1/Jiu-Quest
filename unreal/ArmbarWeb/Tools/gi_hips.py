"""Blend the jacket hem and trouser seat on the JiuQuest rig (Z-up cm)."""
import numpy as np


def _smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def _fit(rig, position, joints, weights, trousers):
    skin = rig.doc["skins"][0]
    inverse = rig.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    # The bind matrices use glTF metres with Y up. The inside leg seams
    # meet ten centimetres below the thigh pivot.
    rise = np.linalg.inv(inverse[55])[1, 3] * 100 - 10
    z = position[:, 2]
    band = (z > rise - 17.5) & (z < rise + 12)
    x, y, z = position[band].T
    d = rise - z
    ids, mass = joints[band], weights[band]
    left = np.where(ids == 55, mass, 0).sum(1)
    right = np.where(ids == 60, mass, 0).sum(1)
    spine = np.where((ids >= 2) & (ids <= 4), mass, 0).sum(1)

    # On the jacket, blend continuously across the centre of the hem.
    # On the trousers the two inner seams can cross the midline in bind
    # pose. Follow the original leg down each seam, even where X is zero.
    across = x
    if trousers:
        across = x + np.sign(left - right) * (np.hypot(x, d) - abs(x)) * _smooth(d / 2)

    # Both layers follow the same curve over the hips. Keep support from
    # the pelvis in the middle and let the outer panels turn with the leg.
    thigh = _smooth((24 + d) / 32) * (.55 + .45 * _smooth(abs(across) / 18))
    share = _smooth(.5 + across / 25)
    fade = _smooth((12 + d) / 6) * _smooth((17.5 - d) / 6)
    # Keep the side vents and the back of the lower thigh close to the
    # original grip surface. Fade into the shared fit toward the seams.
    if trousers:
        fade *= 1 - .4 * _smooth((-y - 37) / 9) * _smooth((85 - z) / 12)
    else:
        fade *= 1 - _smooth((abs(x) - 12) / 7)
    left += fade * (thigh * share - left)
    right += fade * (thigh * (1 - share) - right)

    # Follow the knot near the front centre so a rising thigh cannot
    # pull the hem across both belt tails. Release the lower thighs first.
    link = _smooth((y + 38) / 16) * (1 - _smooth(abs(across) / 20)) * fade
    link *= .78 * _smooth((z - 71) / 13) if trousers else .92
    spine += link * (.86 - spine)
    left *= 1 - link
    right *= 1 - link
    pelvis = np.maximum(0, 1 - left - right - spine)
    fitted = np.column_stack((pelvis, spine, left, right))
    joints[band] = [1, 2, 55, 60]
    weights[band] = fitted / fitted.sum(1, keepdims=True)


def hem_weights(rig, position, joints, weights):
    _fit(rig, position, joints, weights, False)


def hip_weights(rig, position, joints, weights):
    _fit(rig, position, joints, weights, True)
    # Keep the seat just inside the jacket through a deep hip fold. Ease
    # back to the original surface before the waistband and lower thigh.
    _, y, z = position.T
    y += 1.1 * _smooth((-y - 37) / 8) * _smooth((z - 74) / 9) * _smooth((104 - z) / 5)
