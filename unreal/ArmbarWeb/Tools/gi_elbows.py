"""Volume-preserving gi sleeve weights for the shared JiuQuest rig."""
import numpy as np

from pack_armbar import AXES


# The fixed-size playback palette has six unweighted fingertip end markers.
# Use the three free index, middle and pinky slots per side for sleeve rotations.
# The source skeleton and all finger joints with geometry stay intact.
ARMS = ((6, 12, 16, 20, 7), (30, 36, 40, 44, 31))


def _pivots(rig):
    skin = rig.doc["skins"][0]
    inverse = rig.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    for chain in ARMS:
        for slot in chain[1:-1]:
            if "_leaf_" not in rig.doc["nodes"][skin["joints"][slot]]["name"]:
                raise ValueError("Expected an unused end marker")
        yield chain, np.linalg.inv(inverse[chain[-1]])[AXES, 3].astype(float) * 100


def sleeve_weights(rig, x_cm, joints, weights, *, helpers=True):
    """Bind complete cloth sections together, including lining and UV splits."""
    for chain, pivot in _pivots(rig):
        distance = np.sign(pivot[0]) * (x_cm - pivot[0])
        band = (distance > -11.5) & (distance < 10)
        d = distance[band]
        if not helpers:
            # The textured glTF opening plays on the original bone hierarchy.
            t = np.clip((d + 8.5) / 16, 0, 1)
            t = t * t * (3 - 2 * t)
            joints[band] = [chain[0], chain[-1], 0, 0]
            weights[band] = np.column_stack([1 - t, t, np.zeros((len(d), 2))])
            continue

        # Uniform cubic B-spline. Clamp control points at the two ends so
        # the slope eases to zero before the shoulder and lined cuff.
        u = np.clip(2 + d / 3.3, -1, 5)
        k = np.floor(u).astype(int)
        t = u - k
        basis = np.column_stack([(1 - t)**3, 4 - 6*t*t + 3*t**3,
                                 1 + 3*t + 3*t*t - 3*t**3, t**3]) / 6
        indices = np.clip(k[:, None] + [-1, 0, 1, 2], 0, 4)
        mass = np.zeros((len(d), 5))
        np.add.at(mass, (np.arange(len(d))[:, None], indices), basis)
        order = np.argsort(-mass, axis=1)[:, :4]
        joints[band] = np.asarray(chain)[order]
        weights[band] = np.take_along_axis(mass, order, axis=1)


def _rotation(matrix):
    # Closest rigid orientation. Strip limb-length scaling before bisecting
    # the turn, otherwise a stretched forearm would skew the sleeve.
    u, s, vt = np.linalg.svd(matrix)
    if np.any(s[:, -1] < 1.e-6) or np.any(np.linalg.det(u @ vt) < 0):
        raise ValueError("Ambiguous elbow rotation")
    return u @ vt


def sleeve_rotations(rig, palette):
    """Insert quarter turns about the elbow in a technique or stance palette."""
    for chain, pivot in _pivots(rig):
        for start in range(0, palette.shape[1] - 64, 65):
            a, b = (palette[:, start + i].astype(float) for i in (chain[0], chain[-1]))
            ra, rb = _rotation(a[:, :, :3]), _rotation(b[:, :, :3])
            mid = _rotation(ra + rb)
            rotations = (_rotation(ra + mid), mid, _rotation(mid + rb))
            # The two recordings can place the joint a few cm apart. Blend
            # those positions independently of rotation, keeping both ends fixed.
            x, y = a @ np.r_[pivot, 1], b @ np.r_[pivot, 1]
            for slot, rotation, t in zip(chain[1:-1], rotations, (.25, .5, .75)):
                helper = palette[:, start + slot]
                helper[:, :, :3] = rotation
                helper[:, :, 3] = x + t * (y - x) - rotation @ pivot


def compress_on_mat(palette, jacket):
    """Flatten only the underside of the sleeve as a bent arm takes weight."""
    for chain in ARMS:
        selected = np.isin(jacket["joints"], chain[1:-1]) & (jacket["weights"] > 0)
        cloth = jacket[selected.any(axis=1)]
        points = np.column_stack([cloth["position"], np.ones(len(cloth), "f")])
        # Pre-weight the rest points once. The three helper rows are the
        # adjustable portion of each vertex's height above the mat.
        coeff = np.stack([points * ((cloth["joints"] == bone) * cloth["weights"]).sum(1)[:, None]
                          for bone in chain]).transpose(0, 2, 1)
        for start in (0, 65):
            ids = np.array(chain) + start
            vertical = palette[:, ids, 2]
            z = vertical.reshape(len(palette), -1) @ coeff.reshape(20, -1)
            # Compress toward the top of the elbow. Leave the cuff and
            # shoulder on their own tracks even when the whole arm is down.
            lift = -vertical[:, 1:4].copy()
            lift[:, :, 3] += 11
            response = lift.reshape(len(palette), -1) @ coeff[1:4].reshape(12, -1)
            # Both players draw the mat at -3 cm. Leave 5 mm of clearance.
            need = np.clip((-2.5 - z) / np.maximum(response, 5.), 0, .2).max(axis=1)
            # Ease into a post without losing the strongest contact frame.
            pad = np.pad(need, 2, mode="edge")
            strength = np.maximum.reduce([weight * pad[i:i + len(need)]
                                          for i, weight in enumerate((.18, .64, 1, .64, .18))])
            palette[:, ids[1:4], 2] += strength[:, None, None] * lift
