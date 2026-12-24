"""Follow the foot traps and changes of support during sweeps and escapes."""

import numpy as np
import technique_contacts as tc
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
from technique_holds import fit_legs


def turn_insteps(paired, src, *, armbar=False):
    """Turn the insteps about fixed ankle pivots as the feet converge."""
    b = paired.b
    skin = np.concatenate([b.rows[i] for i in b.idx["body"][:12]])
    left = skin[skin["position"][:, 0] > 0]
    right = skin[skin["position"][:, 0] < 0]
    # In the armbar the shins stay over the shoulder and chest. In
    # Fish Hook the feet meet behind the waist as the guard closes.
    start, finish, stop, target, angle_limit = (
        (111, 122, 5.8, 5.8, 0.26) if armbar else (267, 275, 0.70, 0.72, 0.37)
    )
    w = tc.ease(np.arange(len(src)), start, finish)
    frames = np.flatnonzero(w > 0)
    out = src.copy()
    for _ in range(4):
        changes = np.zeros((len(frames), 2, 3))
        for i, frame in enumerate(frames):

            def surface(v, frame=frame):
                point = np.column_stack((v["position"], np.ones(len(v))))
                return np.einsum("pkij,pj,pk->pi", out[frame, v["joints"]], point, v["weights"])

            a, b = surface(left), surface(right)
            distance, nearest = cKDTree(b).query(a)
            j = distance.argmin()
            if distance[j] < stop:
                continue
            u = (b[nearest[j]] - a[j]) / float(distance[j])
            pivots = [
                out[frame, joint] @ [side * 11.43051, -41.45003, 5.64683, 1.0]
                for joint, side in [(57, 1), (62, -1)]
            ]
            gradient = np.array(
                [
                    np.cross(a[j] - pivots[0], u),
                    np.cross(b[nearest[j]] - pivots[1], -u),
                ]
            )
            # The left ankle is already flexed under the cuff. Roll the
            # right foot over it as the guard closes in the performance.
            if not armbar:
                gradient[0] *= 0.02
            changes[i] = gradient * ((distance[j] - target) / max(1.0, (gradient * gradient).sum()))
        changes = gaussian_filter1d(changes, 0.7, axis=0)
        for i, joint in enumerate((57, 62)):
            axis = changes[:, i]
            angle = np.linalg.norm(axis, axis=1)
            scale = np.minimum(1.0, (angle_limit / 4) / np.maximum(0.001, angle)) * w[frames]
            pivot = out[frames, joint] @ [(1 - 2 * i) * 11.43051, -41.45003, 5.64683, 1.0]
            rotation = Rotation.from_rotvec(axis * scale[:, None]).as_matrix()
            foot = out[frames, joint : joint + 2].astype(float)
            foot[:, :, :, 3] -= pivot[:, None]
            foot = rotation[:, None] @ foot
            foot[:, :, :, 3] += pivot[:, None]
            out[frames, joint : joint + 2] = foot
    return out


def fit_sweep(paired, src, slug):
    if slug == "trap-roll-escape":
        # Lower the knees as the partner settles. Catch the foot for the roll, then let it
        # go.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("BLknee", "mat", 0, 44),
                ("BRknee", "mat", 0, 68),
                ("BLfoot", "ARthigh", 0, 27),
                ("BRfoot", "ALthigh", 33, 62),
            ],
            reach=24,
            fade=6,
            pull=18,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALshin", "BRfoot", 73, 79),
            ],
            reach=18,
            fade=5,
            mobile=[("BR", 73, 79)],
            pull=24,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALknee", "mat", 90, 112),
                ("ARknee", "mat", 99, 110),
            ],
            reach=26,
            fade=6,
            pull=18,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ARshin", "ALshin", 84, 85),
            ],
            reach=15,
            fade=4,
            pull=12,
            contact_limit=None,
            preserve="draped",
            uncross=True,
            mobile=[("AL", 84, 85)],
        )
        return src

    if slug == "hook-sweep":
        # Clear the insteps on the opening two-foot post. Switch the left foot to the knee
        # before planting.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "Bwaist", 0, 37),
                ("ARfoot", "Bwaist", 0, 67),
                ("ALfoot", "BRknee", 50, 61),
                ("ARfoot", "BLknee", 75, 84),
                ("ALshin", "BRfoot", 87, 127),
            ],
            reach=20,
            fade=6,
            smoothing=1.5,
            pull=24,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "Bwaist", 0, 36),
                ("ARfoot", "Bwaist", 0, 37),
            ],
            reach=18,
            fade=5,
            smoothing=1.5,
            pull=22,
            preserve="draped",
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALshin", "BRfoot", 92, 94),
            ],
            reach=16,
            fade=4,
            pull=14,
            contact_limit=None,
            preserve="draped",
            uncross=True,
            mobile=[("AR", 92, 94)],
        )
        return src

    if slug == "double-ankle-sweep":
        # Keep the gripped ankles fixed while the lead drives the hips, then plants.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "Bwaist", 0, 28),
                ("ARfoot", "Bwaist", 0, 43),
                ("ARfoot", "mat", 74, 94),
                ("ALfoot", "Bwaist", 59, 153),
            ],
            reach=22,
            fade=6,
            pull=18,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALknee", "mat", 171, 200),
                ("ARknee", "mat", 171, 200),
            ],
            reach=24,
            fade=6,
            pull=22,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "ARfoot", 0, 16),
            ],
            reach=20,
            fade=5,
            pull=18,
            contact_limit=None,
            preserve="draped",
            mobile=[("AR", 0, 16)],
        )
        return src

    if slug == "trap-roll-punch-block":
        # Maintain both foot traps through the bridge while restoring the placement of the
        # soles.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "BRfoot", 108, 142),
                ("ARfoot", "BLfoot", 109, 138),
                ("ALfoot", "mat", 113, 146),
                ("ARfoot", "mat", 112, 138),
            ],
            reach=24,
            fade=5,
            pull=18,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "ARfoot", 164, 167),
            ],
            reach=16,
            fade=7,
            pull=12,
            contact_limit=None,
            preserve="draped",
            uncross=True,
            mobile=[("AR", 158, 167)],
        )
        return src

    if slug == "elevator-sweep":
        # Maintain the rising shin under the thigh as the lifting sweep rolls through.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "ARfoot", 0, 14),
            ],
            reach=42,
            fade=5,
            mobile=[("AR", 0, 14)],
            pull=19,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ARshin", "BLthigh", 54, 94),
                ("BLthigh", "ARshin", 55, 96),
                ("ALfoot", "BRshin", 87, 93),
            ],
            reach=20,
            fade=6,
            pull=24,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "ARfoot", 0, 15),
            ],
            reach=25,
            fade=4,
            pull=34,
            contact_limit=0.6,
            preserve="all",
            guard_fit=True,
            mobile=[("AR", 0, 15)],
        )
        return src

    if slug == "elbow-escape-fish-hook":
        # Transfer the shin hook from right to left. Close the guard after both feet clear
        # the legs.
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ARfoot", "BRshin", 57, 75),
                ("ALfoot", "BRshin", 106, 185),
            ],
            reach=20,
            fade=5,
            pull=24,
            contact_limit=None,
            mobile=[("BR", 57, 75)],
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ALfoot", "ARfoot", 275, 323),
            ],
            reach=46,
            fade=11,
            preserve="all",
            mobile=[("AR", 275, 323)],
            pull=27,
            contact_limit=None,
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("ARfoot", "BRshin", 55, 86),
            ],
            reach=18,
            fade=12,
            pull=14,
            contact_limit=None,
            preserve="draped",
            uncross=True,
            mobile=[("AL", 53, 87), ("BR", 54, 87)],
        )
        src = fit_legs(
            paired,
            src,
            slug,
            [
                ("BRfoot", "mat", 48, 64),
                ("ARfoot", "BRshin", 58, 70),
            ],
            reach=33,
            fade=7,
            pull=23,
            contact_limit=None,
            preserve="draped",
            mobile=[("AR", 48, 64), ("AL", 48, 65)],
        )
        return turn_insteps(paired, src)

    return src
