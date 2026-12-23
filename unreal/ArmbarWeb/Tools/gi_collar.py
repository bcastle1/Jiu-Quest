"""Fit the front and sides of the gi collar and the exposed throat in the shared bind pose."""

import numpy as np


def fade(start, end, value):
    t = min(1., max(0., (value - start) / (end - start)))
    return t * t * (3 - 2 * t)


def sleeve_panels(positions, triangles):
    # Follow the lining and outer fabric from each forearm up to the neck.
    # Moving those shoulder roots would invalidate the paired sleeve fit.
    faces = triangles.reshape(-1, 3)
    sleeve = np.abs(positions[:, 0]) > 50
    while True:
        selected = sleeve[faces]
        boundary = selected.any(axis=1) & ~selected.all(axis=1)
        if not boundary.any():
            return sleeve
        sleeve[faces[boundary]] = True


def fit_collar(key, positions, joints, weights, triangles, *, cropped=True):
    """Edit the unfitted local wardrobe once, in Unreal centimetres (+Y forward)."""
    if key not in ("jacket", "body"):
        return
    sleeves = sleeve_panels(positions, triangles) if key == "jacket" else None
    for i, point in enumerate(positions):
        x, y, z = map(float, point)
        width = abs(x)
        if key == "body":
            if z < 124 or y < -34 or width > 8:
                continue
            # Overlap the new V and keep the throat tucked into the head when the chin lifts.
            chest = fade(124, 136, z) * fade(149.5, 145, z) * fade(-33, -28, y) * fade(8, 3, width)
            # The orbit mesh already has a continuous head and neck.
            throat = fade(146, 150.5, z) * fade(-34, -30, y) * fade(6, 3, width) if cropped else 0.
            point[0] = x * (1 + .31 * chest)
            point[1] = y + (1.58 * chest * fade(6.4, 3, width) - .18 * throat)
            point[2] = z + 1.5 * throat
            continue
        if z < 128 or y < -39 or width > 12 or sleeves[i]:
            continue

        # Slope the outer tips down from the nape and narrow the opening.
        front = fade(-39, -28, y) * fade(133, 153, z) * fade(10, 7, width)
        tip = fade(6, 9.2, width) * fade(151, 154, z) * fade(-36, -32, y)
        opening = fade(-31, -23, y) * fade(128, 143, z) * fade(10, 2, width)
        point[0] = (x - (1.72 if x > 0 else -1.72) * tip) * (1 - .39 * opening)
        point[1] = y + (front * (.08 - 2.55 * fade(-28, -19, y)) - .98 * tip)
        point[2] = z - (3.75 * front + 1.18 * tip)

        # Share the turn across the upper spine, neck, head and near clavicle.
        # A rigid head-to-chest seam stretched when a fighter tucked or rolled.
        blend = fade(-36, -32, y) * fade(11.5, 8.8, width) * fade(137, 147, z)
        if not blend:
            continue
        head = .33 * fade(-20, -34, y)
        neck = .56 * fade(-19, -32, y)
        clavicle = .036 * width * fade(-31, -20, y)
        bones = (4, 53, 54, 5 if x > 0 else 29)
        values = [v * blend for v in (1 - head - neck - clavicle, neck, head, clavicle)]
        for bone, weight in zip(joints[i], weights[i]):
            # Fold minor influences into the upper spine to retain four slots.
            slot = bones.index(bone) if bone in bones else 0
            values[slot] += (1 - blend) * float(weight)
        joints[i] = bones
        weights[i] = values


def fit_side_collar(positions, joints, weights, triangles):
    """Lay the raised side edges into the shoulder line after the sleeve fit."""
    sleeves = sleeve_panels(positions, triangles)
    for i, point in enumerate(positions):
        x, y, z = map(float, point)
        if sleeves[i] or abs(x) >= 12 or y >= -27.8 or y <= -48 or z <= 147:
            continue
        side = fade(-27.8, -33, y) * fade(-48, -43, y) * fade(12, 8, abs(x))
        # Keep the base on the shoulder. Only compress the upturned rim.
        point[2] = z - .59 * max(0., z - 149.3) * side
        blend = fade(147, 152, z) * side
        # Let the collar roll with the neck instead of lifting with the jaw.
        # Only redistribute existing spine, neck and head weights.
        bones = list(joints[i])
        if 4 not in bones or 53 not in bones:
            continue
        spine, neck = bones.index(4), bones.index(53)
        row = weights[i]
        if 54 in bones:
            head = bones.index(54)
            transfer = blend * max(0., float(row[head]) - .04)
            row[head] -= transfer
            row[neck] += transfer
        # Keep stronger chest support under grips on the back of the collar.
        transfer = min(float(row[neck]), blend * max(0., .32 - float(row[spine])))
        row[spine] += transfer
        row[neck] -= transfer
