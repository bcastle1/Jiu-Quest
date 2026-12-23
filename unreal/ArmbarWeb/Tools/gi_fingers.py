"""Incremental finger flexion in the paired gi rig's skinning palette."""

import numpy as np
from library_motion import mv, unit
from pack_armbar import AXES
from scipy.spatial.transform import Rotation

HANDS = np.array([8, 32, 73, 97])
# Index through little finger, then thumb. Only the three articulated joints
# of each digit are fingers. The fourth slots are now elbow and knee controls.
BONES = HANDS[:, None, None] + np.array([1, 5, 13, 9, 17])[:, None] + np.arange(3)
PARENTS = BONES - 1
PARENTS[:, :, 0] = HANDS[:, None]


class Fingers:
    def __init__(self, rig):
        skin = rig.doc["skins"][0]
        inverse = rig.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
        self.pivot = np.linalg.inv(inverse.astype(float))[BONES % 65][..., AXES, 3] * 100
        # Palm lies below the fingers in bind space. The thumb opposes the
        # fingers by rolling inward at its base, then crossing the palm.
        self.axis = np.zeros_like(self.pivot)
        self.axis[:, :4, :, 1] = 1.0
        self.axis[:, 4] = unit(np.array([[-0.75, 0.65, -0.18], [0.2, 0.45, -0.87], [0, 0, -1]]))
        self.axis[1::2, ..., 1:] *= -1.0

    @staticmethod
    def palm(palette):
        return unit(-palette[:, HANDS][..., 2])

    def angles(self, palette):
        """Signed local hinge angles in radians, shaped (frames, 4, 5, 3)."""
        local = palette[:, PARENTS, :, :3].swapaxes(-1, -2) @ palette[:, BONES, :, :3]
        skew = local - local.swapaxes(-1, -2)
        sine = (skew[..., [2, 0, 1], [1, 2, 0]] * self.axis).sum(-1)
        return 2 * np.arctan2(sine, 1 + local.trace(axis1=-2, axis2=-1))

    def flex(self, palette, curl):
        """Close (+) or open (-) in place. Supply extra radians per hand
        (frames, 4), or per digit (frames, 4, 5) for contact-specific curls.
        """
        curl = np.asarray(curl)
        if curl.ndim == 2:
            curl = curl[..., None] * [0.90, 1.0, 1.06, 1.10, 0.32]
        # A closing grip bends the middle knuckle first and the tip follows.
        # On release undo the existing flexion, without hyperextending a tip.
        current = self.angles(palette)
        capacity = np.maximum(np.deg2rad([80.0, 98.0, 66.0]) - current, 0.0)
        capacity[:, :, 4] = np.maximum(np.deg2rad([33.0, 32.0, 42.0]) - current[:, :, 4], 0.0)
        positive = np.maximum(current, 0.0)
        opened = positive * np.maximum(
            curl[..., None] / np.maximum(positive.sum(-1, keepdims=True), 1.0e-6), -1.0
        )
        closed = np.minimum(curl[..., None] * [0.31, 0.43, 0.26], capacity)
        change = np.where(curl[..., None] > 0.0, closed, opened)
        local = Rotation.from_rotvec((self.axis * change[..., None]).reshape(-1, 3))
        bends = local.as_matrix().reshape(*change.shape, 3, 3)

        # Source takes include small local translations. Use the child joint's
        # actual posed pivot and carry its full parent offset through each turn.
        old = palette[:, BONES].astype(float)
        centers = mv(old[..., :3], self.pivot) + old[..., 3]
        delta, shift = np.eye(3), 0.0
        for i in range(3):
            bone = old[..., i, :, :3]
            center = centers[..., i, :]
            moved = mv(delta, center) + shift
            posed = delta @ bone @ bends[..., i, :, :]
            delta = posed @ bone.swapaxes(-1, -2)
            shift = moved - mv(delta, center)
            old[..., i, :, :3] = posed
            old[..., i, :, 3] = moved - mv(posed, self.pivot[..., i, :])
        active = np.any(change != 0, axis=-1)
        palette[:, BONES] = np.where(active[..., None, None, None], old, palette[:, BONES])

    def space(self, palette):
        """Recover knuckle spacing and let the thumb oppose a curled index."""
        hand = palette[:, HANDS].astype(float)
        fingers = palette[:, BONES].astype(float)
        across, along = hand[..., 1], hand[..., 0]
        base = self.pivot[:, :, 0]
        center = mv(fingers[..., 0, :, :3], base) + fingers[..., 0, :, 3]
        # The recorded hands are narrower and shorter than the skinned hand.
        # Restore most of the lateral spacing but only enough length to keep
        # the webbing round. The thumb sits on a separate saddle joint.
        error = mv(hand[:, :, None, :, :3], base) + hand[:, :, None, :, 3] - center
        side = (error * across[:, :, None]).sum(-1, keepdims=True) * across[:, :, None]
        reach = (error * along[:, :, None]).sum(-1, keepdims=True) * along[:, :, None]
        offset = 0.74 * side + 0.22 * reach
        offset[:, :, 4] = 0.18 * side[:, :, 4]
        center += offset
        fingers[..., 3] += offset[..., None, :]

        pad = self.pivot[:, :, 2] + 0.7 * (self.pivot[:, :, 2] - self.pivot[:, :, 1])

        def pads():
            return mv(fingers[..., 2, :, :3], pad) + fingers[..., 2, :, 3]

        def swing(joints, pivot, vector):
            turn = Rotation.from_rotvec(vector.reshape(-1, 3)).as_matrix().reshape(*vector.shape, 3)
            joints[..., 3] -= pivot[..., None, :]
            joints[:] = turn[..., None, :, :] @ joints
            joints[..., 3] += pivot[..., None, :]

        # Resolve adjacent pad pairs together. Swing each ray at the knuckle
        # to preserve the recorded bend and phalange lengths.
        for _ in range(3):
            tips = pads()[:, :, :4]
            roots = center[:, :, :4]
            separation = ((tips[:, :, :-1] - tips[:, :, 1:]) * across[:, :, None]).sum(-1)
            push = np.maximum(2.2 - separation, 0.0) * 0.6
            share = np.diff(np.pad(push, ((0, 0), (0, 0), (1, 1))), axis=2)
            axis = np.cross(tips - roots, across[:, :, None])
            turn = share / np.maximum((axis * axis).sum(-1), 5.0)
            swing(fingers[:, :, :4], roots, axis * turn[..., None])

        # Sweep the thumb pad outward just enough to clear the index, including
        # its proximal joints. Account for thumb thickness off the bone axis.
        tips = pads()
        index = fingers[:, :, 0]
        line = mv(index[..., :3], self.pivot[:, 0]) + index[..., 3]
        distance = tips[:, :, 4, None] - np.concatenate([line, tips[:, :, :1]], axis=2)
        lateral = (distance * across[:, :, None]).sum(-1)
        radial2 = (distance * distance).sum(-1) - lateral**2
        need = (np.sqrt(np.maximum(0.0, 3.1**2 - 0.65 * radial2)) - lateral).max(-1)
        axis = np.cross(tips[:, :, 4] - center[:, :, 4], across)
        angle = np.clip(1.2 * need / np.maximum(np.linalg.norm(axis, axis=-1), 2.5), 0.0, 0.55)
        swing(fingers[:, :, 4], center[:, :, 4], unit(axis) * angle[..., None])
        palette[:, BONES] = fingers
