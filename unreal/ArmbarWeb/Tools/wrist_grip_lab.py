"""Pose the wrist controls for the Position Lab, in centimetres."""

import numpy as np
from gi_fingers import BONES
from library_motion import smooth, turn
from scipy.spatial.transform import Rotation

# Bend the three joints of each finger in order from index to little finger.
BENDS = np.array([[65.5, 38.4, 61], [61.4, 47, 49], [50, 49, 45], [37, 43, 45]])
# Directions for the three thumb bones relative to the palm. The monkey grip
# runs along the index finger. The opposed thumb curls back under the wrist.
MONKEY = np.array([[3.97, 1.12, 0.26], [3.73, 0.57, -0.14], [2.06, -0.03, -2.4]])
THUMB = np.array([[0.88, -1.7, -3.57], [1.69, -1.67, -2.5], [2.71, -1.24, 0.47]])


def hand(rest, angles, thumb, offset):
    """Pose a palm in its wrist frame, +X along the fingers, +Y at the thumb."""
    m = np.zeros((65, 3, 4))
    m[7:9, :, :3] = np.eye(3)
    m[7:9, :, 3] = -rest[8]
    for digit, ids in enumerate(BONES[0]):
        for i, j in enumerate(ids):
            parent = 8 if i == 0 else j - 1
            if digit == 4:
                axis = rest[j + 1] - rest[j] if i == 0 else rest[j] - rest[j - 1]
                rotation = turn(axis[None], thumb[i, None], 155)[0]
            else:
                spread = [-2, -1, 0, 1][digit] if not i else 0
                rotation = m[parent, :, :3] @ Rotation.from_euler(
                    "zy", [spread, angles[digit, i]], degrees=True
                ).as_matrix()
            m[j, :, :3] = rotation
            m[j, :, 3] = m[parent] @ np.r_[rest[j], 1] - rotation @ rest[j]
            if digit == 4 and not i:
                m[j, :, 3] += offset
    return m


def grip(rest, opposed, t, second=False):
    reach = smooth(0, 0.72, t)
    curl = smooth(0.25, 1, t)
    if opposed:
        # Keep the web open until the wrist has passed the base of the thumb.
        wide = np.array([[-0.6, 1, -3.4], [0.3, 0, -3.5], [0.7, -0.6, -2.8]])
        thumb = wide + (THUMB - wide) * smooth(0.55, 1, t)
        offset = [0.36, 0.14, 0.54]
    else:
        open_thumb = np.array([[2.8, 2, -1], [3, 1.4, -1], [2.5, 0.8, -1]])
        thumb = open_thumb + (MONKEY - open_thumb) * reach
        offset = [0.50 if second else 0.44, 0.58, 0.76]
    pose = hand(rest, BENDS * (0.1 + 0.9 * curl), thumb, offset)
    entry = np.array([-14, 0, 15]) if second else np.array([-6, 0, 9])
    pose[..., 3] += np.array([-8.84, 0, 4.74]) + entry * (1 - reach)
    return pose


def wrist_poses(rest, opposed, t):
    """Grip the partner first. The second monkey grip closes on our own wrist."""
    partner = hand(
        rest,
        np.array([[22, 42, 25], [26, 48, 33], [28, 51, 36], [34, 55, 38]]),
        np.array([[3, 1.9, -1.8], [2.8, 0.75, -2.5], [2.2, -0.5, -2.5]]),
        [0, 0, 0],
    )
    # Reflect across X=Y to get a right hand perpendicular to the left.
    # Center each grip 4.5 cm before the wrist joint on the captured forearm.
    partner = partner[:, [1, 0, 2]]
    partner[..., 3] += [0, 4.5, 0]
    if opposed:
        return partner, grip(rest, True, t)
    first = grip(rest, False, min(t / 0.55, 1))
    second = grip(rest, False, max((t - 0.45) / 0.55, 0), second=True)
    second = second[:, [1, 0, 2]]
    second[..., 3] += [-8.84 - 4.5, 0, 4.74]
    return partner, first, second
