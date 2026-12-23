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


def share_wrist_twist(rig, palette, slug):
    """Carry large turns of the hand down the forearm without moving either end."""
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"])
    bind = np.linalg.inv(inverse.reshape(-1, 4, 4).transpose(0, 2, 1))[:, AXES, 3].astype(float) * 100
    for start in (0, 65):
        for joint in (8, 32):
            wrist = start + joint
            arm = palette[:, wrist - 1].astype(float)
            a, b = bind[joint - 1:joint + 1]
            # Separate the roll around the forearm from the bend of the hand.
            # Strip retargeting scale before extracting the signed twist.
            u, _, vt = np.linalg.svd(arm[:, :, :3])
            relative = (u @ vt).transpose(0, 2, 1) @ palette[:, wrist, :, :3]
            axis = unit(b - a)
            y = unit(np.cross([0, 0, 1], axis))
            z = np.cross(axis, y)
            angle = np.arctan2(z @ relative @ y - y @ relative @ z,
                               y @ relative @ y + z @ relative @ z)
            excess = np.maximum(0, np.abs(np.rad2deg(angle)) - 78)
            roll = np.sign(angle) * np.deg2rad(excess - 16 * np.tanh(excess / 16))
            # In Omoplata the opponent has the right cuff pinned in the
            # gripping hand. Keep more of the turn at the wrist there.
            if slug == "purple-omoplata" and wrist == 97:
                roll *= .58
            # The mounted partner's wrists are held against the pants.
            if slug == "straight-armlock-mount" and start == 65:
                roll *= .82
            used = np.flatnonzero(np.abs(roll) > 1.e-6)
            if not len(used):
                continue
            # Rotate around the posed elbow-to-wrist line, keeping both
            # pivots, the elbow controls, palm and all finger tracks intact.
            basis = arm[used, :, :3]
            direction = unit(basis @ axis)
            c = np.cos(roll[used])[:, None, None]
            s = np.sin(roll[used])[:, None, None]
            along = direction[:, :, None]
            rotated = (c * basis + s * np.cross(along, basis, axis=1)
                       + (1 - c) * along * (along.transpose(0, 2, 1) @ basis))
            # Compress the fabric where the turning cuff bears against
            # a grip, the other sleeve, or the jacket during the escape.
            if slug == "guillotine-defense" and wrist == 97:
                pressure = np.minimum(.35 * np.abs(roll[used]), .13)
            elif (slug == "guillotine-defense" and wrist == 73
                  or slug == "purple-omoplata" and wrist == 97
                  or slug == "straight-armlock-mount" and start == 65):
                pressure = np.minimum(.21 * np.abs(roll[used]), .15)
            elif (slug == "straight-armlock-mount" and wrist == 8
                  or slug == "standing-headlock-defense" and wrist in (8, 73)
                  or slug in ("elevator-sweep", "kimura-guard") and wrist == 97):
                pressure = np.minimum(.14 * np.abs(roll[used]), .09)
            else:
                pressure = np.zeros(len(used))
            rotated -= pressure[:, None, None] * (rotated @ (np.eye(3) - np.outer(axis, axis)))
            palette[used, wrist - 1, :, 3] = arm[used, :, 3] + (basis - rotated) @ b
            palette[used, wrist - 1, :, :3] = rotated


def fit_cuff_contacts(palette, slug, sleeves):
    """Settle the final rolled cuff against the hair or the free hand."""
    frame = np.arange(len(palette))
    left = sleeves[0]
    if slug == "rear-naked-choke":
        # During the chin tuck the left sleeve rests against the partner's
        # temple. Ease the fabric inward without moving the wrist or elbow.
        elbow, wrist = left.pivots[1:]
        axis = unit(wrist - elbow)
        pressure = .12 * np.exp(-.5 * ((frame - 98) / 12.) ** 4)
        arm = palette[:, left.root + 1]
        radial = arm[:, :, :3].astype(float) @ (np.eye(3) - np.outer(axis, axis))
        change = pressure[:, None, None] * radial
        arm[:, :, :3] -= change
        arm[:, :, 3] += change @ wrist
    elif slug == "double-leg-takedown":
        # Lift the fingertips past the other cuff at the end of the drive.
        delta = np.zeros((len(palette), 3, 3))
        delta[:, 2] = np.exp(-.5 * ((frame - 196) / 1.5) ** 2)[:, None] * [0., .224, .112]
        left.apply(palette[:, :65], delta)
