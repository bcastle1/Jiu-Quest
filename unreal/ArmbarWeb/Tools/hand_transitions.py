"""Carry the hands through fast grip transfers at 24 fps."""

import numpy as np
from gi_fingers import BONES, HANDS, PARENTS
from scipy.spatial.transform import RigidTransform, Rotation


# World-space rotation vectors in degrees, fitted to the finished draped
# surfaces. Spreading the turn over nearby frames alone would cut through
# the shoulder on the roll or let go of the forearm early on the triangle.
_TURNS = {
    # Lead's left palm on the partner's right shoulder through frame 110.
    "trap-roll-punch-block": (102, [
        [-4.36203, -1.66559, 0.64450],
        [-9.83737, -2.77878, 3.30700],
        [8.98824, -4.63029, 11.64885],
        [34.35089, 2.49601, 27.96073],
        [35.88937, 20.76791, -11.22214],
        [12.33535, 20.97566, -0.28923],
        [39.57176, -23.12723, 19.27072],
        [25.11301, -12.55888, 9.86922],
        [10.16284, -4.27793, 3.59037],
    ]),
    # Lead lets go of the forearm between frames 61 and 62.
    "triangle-choke": (59, [
        [-1.10574, -0.96169, -1.62403],
        [-3.26317, -2.41236, -1.24428],
        [-6.58245, -3.24885, 5.46635],
        [2.31167, 17.29294, -12.78465],
        [9.93116, -1.45905, -45.33959],
        [5.54403, -3.94218, -24.21280],
        [2.08736, -1.94728, -8.40968],
    ]),
}


def _release_hooks(palette):
    """Open the clasp in each joint's local space as the palms separate."""
    # The fingers are hooked through frame 74 and fully released by 83.
    # Blending each fingertip in world space would cut through the palm as
    # the wrists roll. Interpolate each hinge relative to its moving parent.
    frames = np.arange(75, 83)
    t = (frames - 74) / 9
    t = t * t * (3 - 2 * t)
    ends = np.broadcast_to(np.eye(4), (2, 65, 4, 4)).copy()
    ends[:, :, :3] = palette[[74, 83], :65]
    for hand in range(2):
        for level in range(3):
            children = BONES[hand, :, level]
            parents = PARENTS[hand, :, level]
            local = np.linalg.inv(ends[:, parents]) @ ends[:, children]
            start = RigidTransform.from_matrix(local[0])
            finish = RigidTransform.from_matrix(local[1])
            delta = (start.inv() * finish).as_exp_coords()
            blend = (t[:, None, None] * delta).reshape(-1, 6)
            turns = RigidTransform.from_exp_coords(blend).as_matrix().reshape(len(t), 5, 4, 4)
            posed = palette[frames[:, None], parents].astype(float)
            palette[frames[:, None], children] = posed @ start.as_matrix() @ turns

    # Roll just clear of the belt and jacket as the fingers uncurl. Retain
    # the left post through frame 76 and the right post through frame 77.
    _turn(palette, 0, 76, [[1.75844, -1.45661, 0.43817]])
    _turn(palette, 0, 79, [[-0.74603, -0.01084, -0.45585]])
    _turn(palette, 1, 75, [
        [2.35149, -0.89562, 0.58026],
        [8.91841, -4.73858, 1.69173],
        [15.83285, -8.59485, 1.46396],
        [14.24774, -6.49814, 2.40705],
        [8.1, -3.3, 1.0],
        [2.6, -1.0, 0.4],
        [0.35, -0.15, 0.04],
    ])


def fit_hand_transitions(palette, slug):
    """Refine the transfers on the finished dressed palettes."""
    if slug in _TURNS:
        hand = 0
        start, turns = _TURNS[slug]
    elif slug in ("guillotine-defense", "headlock-escape-2"):
        # Average rotations in the tangent space of the moving palm.
        # Keep the headlock window narrower so the clasp holds through 70.
        if slug == "guillotine-defense":
            hand, start, stop, sigma = 2, 175, 182, 1.15
        else:
            hand, start, stop, sigma = 3, 70, 76, .68
        source = Rotation.from_matrix(palette[:, HANDS[hand], :, :3].astype(float))
        offsets = np.arange(-4, 5)
        weights = np.exp(-0.5 * (offsets / sigma) ** 2)
        turns = []
        for frame in range(start, stop):
            delta = (source[frame + offsets] * source[frame].inv()).as_rotvec()
            turns.append(np.rad2deg(np.average(delta, weights=weights, axis=0)))
    elif slug == "rear-takedown":
        _release_hooks(palette)
        return palette
    else:
        return palette
    _turn(palette, hand, start, turns)
    return palette


def _turn(palette, hand, start, turns):
    frames = np.arange(start, start + len(turns))
    # Fourth slots in the finger chains control the gi. Do not turn them.
    joints = np.r_[HANDS[hand], BONES[hand].ravel()]
    pose = palette[frames[:, None], joints].astype(float)
    x, z = (-70.64872, 142.54688) if hand % 2 else (70.64873, 142.54689)
    wrist = pose[:, 0] @ [x, -39.24, z, 1.0]
    turn = Rotation.from_rotvec(np.deg2rad(turns)).as_matrix()
    pose[..., 3] -= wrist[:, None]
    pose = turn[:, None] @ pose
    pose[..., 3] += wrist[:, None]
    palette[frames[:, None], joints] = pose
