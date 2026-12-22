"""Cuff joint corrections for the retargeted technique takes."""
import numpy as np

from library_motion import mv, turn, unit
from pack_armbar import AXES


def _ease_wrist(actor, joint, bind, pivot, reach):
    """Ease extreme backward folds around the wrist, keeping the fingers together."""
    palm = mv(actor[:, joint, :, :3], bind[joint + 5] - bind[joint])
    angle = np.arccos(np.clip((unit(reach) * unit(palm)).sum(axis=1), -1, 1))
    excess = np.maximum(0., np.rad2deg(angle) - 103.)
    correction = excess - 8. * np.tanh(excess / 8.)
    active = np.flatnonzero(correction > .0001)
    if not len(active):
        return
    rotate = turn(palm[active], reach[active], correction[active])
    group = actor[active, joint:joint + 21].astype(float)
    group[:, :, :, 3] -= pivot[active, None]
    group = rotate[:, None] @ group
    group[:, :, :, 3] += pivot[active, None]
    actor[active, joint:joint + 21] = group


def fit_limb_pivots(rig, palette):
    """Fit sleeves and trousers to the retargeted joints in Unreal centimetres."""
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"])
    rest = np.linalg.inv(inverse.reshape(-1, 4, 4).transpose(0, 2, 1))
    bind = (rest[:, AXES, 3] * 100).astype(float)
    for start in (0, 65):
        actor = palette[:, start:start + 65]
        for joint in (8, 32, 57, 62):
            parent = actor[:, joint - 1].astype(float)
            end = actor[:, joint].astype(float)
            root, tip = bind[joint - 1:joint + 1]
            pivot = mv(end[:, :, :3], tip) + end[:, :, 3]
            reach = pivot - (mv(parent[:, :, :3], root) + parent[:, :, 3])
            # Independently retargeted bones sometimes disagree on the shared
            # pivot. Keep elbow/knee and wrist/ankle fixed, preserve twist and
            # change length only along the limb, leaving the cuff round.
            axis = tip - root
            basis = parent[:, :, :3]
            basis = turn(mv(basis, axis), reach, 180) @ basis
            basis += (reach - mv(basis, axis))[:, :, None] * (axis / (axis @ axis))
            actor[:, joint - 1, :, :3] = basis
            actor[:, joint - 1, :, 3] = pivot - mv(basis, tip)
            if joint in (8, 32):
                _ease_wrist(actor, joint, bind, pivot, reach)
