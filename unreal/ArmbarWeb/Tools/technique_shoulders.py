"""Relax the two athletes' shoulder girdles after retargeting, in Unreal cm."""
import numpy as np

from library_motion import ease, mv, smooth, turn, unit
from pack_armbar import AXES


def length(v):
    return np.linalg.norm(v, axis=-1)


def clearance(samples, motion, clav):
    """Height of the lowest point of this upper sleeve above the mat."""
    weights = samples["weights"] * np.isin(samples["joints"], [clav, clav + 1])
    sleeve = samples[weights.sum(1) > .05]
    rest = np.column_stack([sleeve["position"], np.ones(len(sleeve), "f")])
    # Pre-weight each bind point once, then skin just the vertical coordinate.
    ids, index = np.unique(sleeve["joints"], return_inverse=True)
    coeff = np.zeros((len(ids), 4, len(sleeve)), "f")
    np.add.at(coeff.transpose(2, 0, 1), (np.arange(len(sleeve))[:, None], index.reshape(-1, 4)),
              rest[:, None] * sleeve["weights"][:, :, None])
    return (motion[:, ids, 2].reshape(len(motion), -1) @ coeff.reshape(-1, len(sleeve))).min(1)


def anticipate(limit):
    # Ease into a constraint a few frames before contact. The eased value
    # cannot exceed the limit, even on a one-frame post or a fast landing.
    neighbours = np.lib.stride_tricks.sliding_window_view(np.pad(limit, 3, mode="edge"), 7)
    return ease(neighbours.min(1), 4)


def fit_shoulders(asset, motion, samples):
    """Keep the original elbow, wrist and finger tracks through every grip."""
    fitted = motion.copy()
    for actor, skin in enumerate(asset.doc["skins"]):
        inverse = asset.array(skin["inverseBindMatrices"]).astype(float).reshape(-1, 4, 4)
        bind = np.linalg.inv(inverse.transpose(0, 2, 1))[:, AXES, 3] * 100
        start = actor * len(bind)
        source = motion[:, start:start + len(bind)].astype(float)
        target = fitted[:, start:start + len(bind)]
        joints = mv(source[..., :3], bind) + source[..., 3]
        chest = source[:, 4, :, :3]
        forward, up = chest[:, :, 1], chest[:, :, 2]

        for clav in (5, 29):
            arm = clav + 1
            root, socket, elbow, wrist = joints[:, clav:clav+4].transpose(1, 0, 2)
            collar = socket - root
            humerus = elbow - socket
            # Resolve the slope in the moving chest frame, including rolls.
            # Leave room for a raised arm and don't pull a post off the mat.
            local = mv(chest.transpose(0, 2, 1), collar)
            elevation = (unit(humerus) * up).sum(1)
            free = 1 - smooth(.02, .68, elevation)
            support = clearance(samples, motion, start + clav)
            free *= 1 - .55 * smooth(.90, 1, length(wrist - socket) /
                                      (length(humerus) + length(wrist - elbow)))
            drop = np.clip(8.1 + local[:, 2], 0, 6.5)
            roll = np.clip(1.3 - local[:, 1], 0, 4.3)
            correction = ease(free[:, None] * np.stack([roll, drop], axis=1), 4)
            delta = correction[:, :1] * forward - correction[:, 1:] * up
            # Swing around the inner end of the clavicle. Refine the scale
            # after projecting back onto its arc to limit elbow compression.
            shifted = unit(collar + delta) * length(collar)[:, None] - collar
            scale = np.ones(len(motion))
            for _ in range(2):
                arc = unit(collar + shifted * scale[:, None]) * length(collar)[:, None]
                change = np.abs(length(elbow - root - arc) - length(humerus))
                scale *= np.minimum(1, 2.3 / np.maximum(change, .01))
            shifted *= anticipate(np.minimum(scale, smooth(.5, 5, support)))[:, None]
            swing = turn(collar, collar + shifted, 25)
            new_socket = root + mv(swing, collar)
            counter = turn(humerus, elbow - new_socket, 20)
            for joint, pivot, rotation in ((clav, root, swing), (arm, new_socket, counter)):
                basis = rotation @ source[:, joint, :, :3]
                target[:, joint, :, :3] = basis
                target[:, joint, :, 3] = pivot - mv(basis, bind[joint])
    return fitted
