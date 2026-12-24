"""Volume-preserving gi sleeves and trouser legs on the shared JiuQuest rig."""
import numpy as np

from pack_armbar import AXES


# Reuse only unweighted end markers in the fixed-size playback palette.
# Each chain runs from the proximal bone through three cloth controls to
# the distal bone. Fingers, toes and every recorded leg transform stay intact.
ARMS = ((6, 12, 16, 20, 7), (30, 36, 40, 44, 31))
LEGS = ((55, 24, 28, 59, 56), (60, 48, 52, 64, 61))


def _pivots(rig, chains):
    skin = rig.doc["skins"][0]
    inverse = rig.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    for chain in chains:
        for slot in chain[1:-1]:
            if "_leaf_" not in rig.doc["nodes"][skin["joints"][slot]]["name"]:
                raise ValueError("Expected an unused end marker")
        yield chain, np.linalg.inv(inverse[chain[-1]])[AXES, 3].astype(float) * 100


def _spline(d, spacing):
    # Uniform cubic B-spline with clamped endpoints. The slope reaches
    # zero before the next joint and the existing lined cuff.
    u = np.clip(2 + d / spacing, -1, 5)
    k = np.floor(u).astype(int)
    t = u - k
    basis = np.column_stack([(1 - t)**3, 4 - 6*t*t + 3*t**3,
                             1 + 3*t + 3*t*t - 3*t**3, t**3]) / 6
    indices = np.clip(k[:, None] + [-1, 0, 1, 2], 0, 4)
    mass = np.zeros((len(d), 5))
    np.add.at(mass, (np.arange(len(d))[:, None], indices), basis)
    return mass


def _assign(joints, weights, band, chain, mass):
    order = np.argsort(-mass, axis=1)[:, :4]
    joints[band] = np.asarray(chain)[order]
    weights[band] = np.take_along_axis(mass, order, axis=1)
    if not np.allclose(weights[band].sum(1), 1, atol=1e-6):
        raise ValueError("Too many cloth influences")


def sleeve_weights(rig, x_cm, joints, weights):
    """Bind complete cloth sections together, including lining and UV splits."""
    for chain, pivot in _pivots(rig, ARMS):
        distance = np.sign(pivot[0]) * (x_cm - pivot[0])
        band = (distance > -11.5) & (distance < 10)
        d = distance[band]
        _assign(joints, weights, band, chain, _spline(d, 3.3))


def knee_weights(rig, position, joints, weights):
    """Fit each leg independently in Z-up bind centimetres."""
    x, y, z = position.T
    for chain, pivot in _pivots(rig, LEGS):
        d = pivot[2] - z
        band = (x * pivot[0] > 0) & (np.abs(d) < 15)
        mass = _spline(d[band], 4.8)
        # Keep the kneecap round. Behind the joint, let the folded cloth
        # compress as thigh and calf close. Empty the middle control before
        # spreading further so the four-influence limit is never exceeded.
        back = np.clip((pivot[1] - y[band]) / 11, 0, 1)**2
        fold = np.minimum(2 * back, 1) * mass[:, 2]
        mass[:, 2] -= fold
        mass[:, 1] += fold * .5
        mass[:, 3] += fold * .5
        spread = .68 * np.maximum(back - .5, 0)
        for source, end in ((1, 0), (3, 4)):
            amount = mass[:, source] * spread
            mass[:, source] -= amount
            mass[:, end] += amount
        _assign(joints, weights, band, chain, mass)


def fold_trousers(position, joints, weights):
    """Let the rear cotton panels fold together without pulling in the hem."""
    import json
    from pathlib import Path
    from scipy.spatial.distance import cdist

    def ease(t):
        t = np.clip(t, 0, 1)
        return t*t*(3 - 2*t)

    x, y, z = position.T
    d = 51.2368 - z
    t = d / np.where(d > 0, 28, 15.7)
    # Leave the kneecap, side seams, lined ankle and seat on their controls.
    # Behind the knee, share a longer crease over the thigh and shin.
    fold = ease((np.abs(d) - 1.9) / 5) * ease((-y - 36.31 - .064*d - .5) / 5)
    new_joints, new_weights = joints.copy(), weights.copy()
    for side, chain in zip((1, -1), LEGS):
        use = (abs(t) < 1) & (x*side > .15) & (fold > 0)
        source = np.column_stack([(weights[use] * (joints[use] == k)).sum(1) for k in chain])
        source[:, -1] += np.maximum(1 - source.sum(1), 0)
        u = t[use]
        calf = .5 + .5*u*(.73 + .27*u*u)
        target = np.zeros_like(source)
        target[:, 0], target[:, -1] = 1 - calf, calf
        mass = np.maximum(source + (target - source) * fold[use, None], 0)
        order = np.argsort(-mass, axis=1)[:, :4]
        value = np.take_along_axis(mass, order, axis=1)
        new_joints[use] = np.asarray(chain)[order]
        new_weights[use] = value / value.sum(1, keepdims=True)

    # The mask stores how much of the new fold fits at each pressure point
    # on the shared mesh. It was measured against partner, hand and mat
    # contact planes over the 20 takes. Fade each stop out over 4 cm so
    # both sides of a duplicated UV seam receive the same correction.
    stops = json.loads(Path(__file__).with_name("gi_knee_relief.json").read_text(encoding="ascii"))
    points = position[np.array(list(stops), int)]
    affected = np.flatnonzero((z > 22) & (z < 67))
    influence = np.maximum(0, 1 - cdist(position[affected], points) / 4)
    blend = 1 - np.max(influence * (1 - np.array(list(stops.values()))), axis=1)
    for i, amount in zip(affected, blend):
        if amount <= .001:
            continue
        mass = np.zeros(65)
        np.add.at(mass, new_joints[i], new_weights[i] * amount)
        np.add.at(mass, joints[i], weights[i] * (1 - amount))
        if np.count_nonzero(mass > 1e-5) > 4:
            continue
        ids = np.argsort(-mass)[:4]
        joints[i] = ids
        weights[i] = mass[ids] / mass[ids].sum()


def _rotation(matrix):
    # Closest rigid orientation. Strip limb-length scaling before bisecting
    # the turn, otherwise limb extension would skew the fabric.
    u, s, vt = np.linalg.svd(matrix)
    if np.any(s[:, -1] < 1.e-6) or np.any(np.linalg.det(u @ vt) < 0):
        raise ValueError("Ambiguous bend rotation")
    return u @ vt


def cloth_rotations(rig, palette, chains=ARMS + LEGS):
    """Insert quarter turns about each elbow and knee in a take or stance."""
    for chain, pivot in _pivots(rig, chains):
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


def compress_on_mat(palette, garment, chains):
    """Fit loaded joints to the mat while preserving feet and hands."""
    for chain in chains:
        selected = np.isin(garment["joints"], chain[1:-1]) & (garment["weights"] > 0)
        cloth = garment[selected.any(axis=1)]
        points = np.column_stack([cloth["position"], np.ones(len(cloth), "f")])
        # Pre-weight the rest points once. The three helper rows are the
        # adjustable portion of each vertex's height above the mat.
        coeff = np.stack([points * ((cloth["joints"] == bone) * cloth["weights"]).sum(1)[:, None]
                          for bone in chain]).transpose(0, 2, 1)
        for start in (0, 65):
            ids = np.array(chain) + start
            vertical = palette[:, ids, 2]
            z = vertical.reshape(len(palette), -1) @ coeff.reshape(20, -1)
            # The mat is at -3 cm. Allow 5 mm of clearance.
            if chain in LEGS:
                # Keep the knee controls rigid for the textured opening.
                # Limit travel in the authored mount where the mat already
                # hides the underside of the entire shin.
                lift = np.zeros_like(vertical[:, 1:4])
                lift[:, :, 3] = 1
                response = coeff[1:4, 3].sum(0)
                need = np.clip((-2.5 - z) / np.maximum(response, .2), 0, 2.7).max(axis=1)
            else:
                # Compress toward the top of a planted elbow.
                lift = -vertical[:, 1:4].copy()
                lift[:, :, 3] += 11
                response = lift.reshape(len(palette), -1) @ coeff[1:4].reshape(12, -1)
                need = np.clip((-2.5 - z) / np.maximum(response, 5.), 0, .2).max(axis=1)
            # Ease into a post without losing the strongest contact frame.
            pad = np.pad(need, 2, mode="edge")
            strength = np.maximum.reduce([weight * pad[i:i + len(need)]
                                          for i, weight in enumerate((.18, .64, 1, .64, .18))])
            palette[:, ids[1:4], 2] += strength[:, None, None] * lift


def fit_posted_hands(rig, palette):
    """Yield to a planted wrist beside a kneeling leg without moving the hand."""
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    for (chain, pivot), wrist in zip(_pivots(rig, LEGS), (8, 32)):
        rest = np.linalg.inv(inverse[wrist])[AXES, 3] * 100
        for start in (0, 65):
            hand = palette[:, start + wrist] @ np.r_[rest, 1.]
            knee = palette[:, start + chain[2]] @ np.r_[pivot, 1.]
            # Allow roughly 10 cm of trouser radius and 3 cm of wrist.
            # Ease out as the palm leaves the floor, keeping the cuff fixed.
            contact = np.clip((12 - np.maximum(hand[:, 2], knee[:, 2])) / 4, 0, 1)
            delta = knee - hand
            amount = np.clip(13 - np.linalg.norm(delta, axis=1), 0, 6.25) * contact
            pad = np.pad(amount, 2, mode="edge")
            eased = np.maximum.reduce([w * pad[i:i + len(amount)]
                                       for i, w in enumerate((.22, .68, 1, .68, .22))])
            planar = delta[:, :2]
            push = planar * (eased / np.maximum(np.linalg.norm(planar, axis=1), 1))[:, None]
            for slot in chain[1:4]:
                palette[:, start + slot, :2, 3] += push
