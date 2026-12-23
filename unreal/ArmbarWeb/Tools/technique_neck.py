"""Fit the cervical joints in each athlete's moving chest frame, in Unreal cm."""

import numpy as np
from scipy.spatial.transform import Rotation

from library_motion import ease, mv, smooth
from technique_shoulders import anticipate
from pack_armbar import AXES


def soften(value, start, limit):
    """Smoothly approach a limit, leaving the middle of the motion untouched."""
    excess = np.maximum(value - start, 0)
    return value - excess + (limit - start) * np.tanh(excess / (limit - start))


def fit_necks(asset, palette, jacket, surface, slug, sleeves):
    # Use the rigid skull hull from the grip solver, across all portraits.
    v = surface.v
    skull = v["position"][(v["weights"] * (v["joints"] == 54)).sum(1) > .999999]
    lips = jacket[[3443, 3756]]
    points = np.column_stack([lips["position"], np.ones(len(lips))])
    weights = lips["weights"]

    def follow(bone):
        return (weights * (lips["joints"] == bone)).sum(1)

    for actor, skin in enumerate(asset.doc["skins"]):
        inverse = asset.array(skin["inverseBindMatrices"]).astype(float).reshape(-1, 4, 4)
        bind = np.linalg.inv(inverse.transpose(0, 2, 1))[:, AXES, 3] * 100
        start = actor * len(bind)
        pose = palette[:, start:start + len(bind)]
        chest = pose[:, 4, :, :3].astype(float)
        local = chest.transpose(0, 2, 1)
        neck, head = pose[:, 53], pose[:, 54]
        base = pose[:, 4] @ np.r_[bind[4], 1]
        root = neck @ np.r_[bind[53], 1]
        pivot = head @ np.r_[bind[54], 1]

        frames = np.arange(len(pose))
        # The trapped athlete ducks under a bent arm. Give the neck room to
        # turn into the hold and the other athlete room to keep the overhook.
        tucked = slug == "guillotine-defense" and actor == 0
        caught = slug == "guillotine-choke" and actor == 1
        # Keep the sightline to the lower athlete as the reversal finishes.
        reach = smooth(77, 96, frames) if slug == "trap-roll-escape" and actor == 0 else 0
        flexion = 32 if tucked or caught else 23
        # Resolve yaw from the ear-to-ear axis. The forward axis goes through
        # vertical in the mounted arm lock and would flip the heading there.
        for joint, side, down, back in ((head, 21, flexion, 36 + 16 * reach), (neck, 10, 11, 13)):
            angles = Rotation.from_matrix(local @ joint[:, :, :3]).as_euler('ZYX', degrees=True)
            _, roll, pitch = angles.T
            roll[:] = np.sign(roll) * soften(abs(roll), side * .55, side)
            pitch[:] = soften(-soften(-pitch, down * .42, down), back * .56, back)
            joint[:, :, :3] = chest @ Rotation.from_euler('ZYX', angles, degrees=True).as_matrix()

        # Restore any missing support between the shoulders and the head.
        # Keep the recorded arc. Limit side shear and forward displacement
        # when a compressed neck would otherwise point across a shoulder.
        up = chest[:, :, 2]
        link = mv(local, pivot - root)
        link[:, 0] = np.sign(link[:, 0]) * soften(abs(link[:, 0]), 2, 3.2)
        link[:, 1] = soften(-soften(-link[:, 1], 1.6, 3), 3.5, 5.25)
        link[:, 2] = -soften(-link[:, 2], -8.6, -7.9)
        level = mv(local, root - base)[:, 2]
        root += up * ease(np.maximum(18.9 - level, 0), 3)[:, None]
        pivot = root + mv(chest, link)
        if tucked or caught:
            if tucked:
                draw = smooth(35, 58, frames) * .38 + .62 * smooth(143, 177, frames)
                direction = .63 * chest[:, :, 0] + .78 * chest[:, :, 1]
                length = 3.15
            else:
                draw = smooth(1, 9, frames) * (1 - smooth(22, 42, frames)) + smooth(60, 79, frames)
                direction = .35 * chest[:, :, 0] + .94 * chest[:, :, 1]
                length = 3.1
            slide = draw[:, None] * direction
            root += (.44 if tucked else .62) * length * slide
            pivot += length * slide
            # Move the wrapping right shoulder and elbow with the entry.
            # Leave its wrist in place for the final hand contact solve.
            sleeve = sleeves[1]
            other = (1 - actor) * len(bind)
            delta = np.zeros((len(pose), 3, 3))
            delta[:, 0] = -(4.2 if tucked else 1.6) * slide
            delta[:, 1] = -(7.3 if tucked else 2.4) * slide
            sleeve.apply(palette[:, other:other + len(bind)], delta)
        neck[:, :, 3] = root - neck[:, :, :3] @ bind[53]
        head[:, :, 3] = pivot - head[:, :, :3] @ bind[54]

        # Solve the clearance to each moving lapel along the sternum.
        # Part of the collar moves with each joint, so only the remaining
        # fraction of the lift opens space below the chin.
        lip = np.einsum("fvjkl,vl,vj->fvk", pose[:, lips["joints"]], points, weights)
        chin = head @ [0., -27., 149.6, 1.]
        gap = np.einsum("fi,fvi->fv", up, chin[:, None] - lip)
        share = .48
        gain = 1 - follow(54) - share * follow(53)
        clearance = .15 if tucked or caught else .55
        lift = np.maximum(((clearance - gap) / gain).max(1), 0)
        move = up * -anticipate(-lift)[:, None]
        neck[:, :, 3] += share * move
        head[:, :, 3] += move

        # On rolls, lift away from the mat in the plane perpendicular to
        # the chest axis so the chin cannot be driven back into the gi.
        low = (head[:, 2, :3] @ skull.T + head[:, 2, 3:]).min(1)
        away = [0., 0., 1.] - up * up[:, 2:]
        lift = np.maximum(.15 - low, 0) / np.maximum(away[:, 2], .10)
        move = away * -anticipate(-lift)[:, None]
        neck[:, :, 3] += share * move
        head[:, :, 3] += move
