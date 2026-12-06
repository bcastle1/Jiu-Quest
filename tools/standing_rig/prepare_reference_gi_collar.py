"""Generate a native gi position patch from the source mesh and fitted-gi readback."""

import argparse
import json
import math
from pathlib import Path


def smooth(start, end, value):
    t = min(1.0, max(0.0, (value - start) / (end - start)))
    return t * t * (3.0 - 2.0 * t)


def collar_position(position):
    x, y, z = position
    support = (
        (1 - smooth(4.5, 13.5, abs(x)))
        * (1 - smooth(-1.0, 6.0, y))
        * smooth(143.0, 154.0, z)
    )
    return [x, y + 0.05 * support, z + 1.5 * support]


def triangle_normal(points, indices):
    a, b, c = (points[i] for i in indices)
    x, y, z = (v - u for u, v in zip(a, b))
    p, q, r = (v - u for u, v in zip(a, c))
    return y * r - z * q, z * p - x * r, x * q - y * p


def prepare(original_path, accepted_path, out):
    original = json.loads(Path(original_path).read_text(encoding="utf-8-sig"))
    accepted = json.loads(Path(accepted_path).read_text(encoding="utf-8-sig"))
    original_vertices = original["vertices"]
    fitted_vertices = accepted["vertices"]
    if len(original_vertices) != len(fitted_vertices):
        raise ValueError("The original and fitted jackets have different vertex counts")
    current = [v["positionCm"] for v in fitted_vertices]
    target = []
    edits = []
    for i, (vertex, fitted) in enumerate(zip(original_vertices, fitted_vertices)):
        if vertex["id"] != i or fitted["id"] != i:
            raise ValueError(f"Jacket vertex IDs differ at vertex {i}")
        old = vertex["positionCm"]
        new = collar_position(current[i])
        target.append(new)
        distance = math.dist(new, old)
        if distance >= 10:
            raise ValueError(f"Jacket vertex {i} exceeds the native fit bound")
        if distance > 1e-5:
            edits.append({"id": i, "region": "jacket", "fromCm": old, "toCm": new})
    for tri in original["triangles"]:
        indices = tri["vertices"]
        before = triangle_normal(current, indices)
        after = triangle_normal(target, indices)
        if (
            math.hypot(*before) > 1e-5
            and sum(a * b for a, b in zip(before, after)) <= 0
        ):
            raise ValueError(f"The collar inverted triangle {indices}")
    patch = {
        "sourceMesh": original["sourceMesh"],
        "expectedMeshHash": original["meshHash"],
        "maxDisplacementCm": 10.0,
        "vertices": edits,
    }
    Path(out).write_text(json.dumps(patch, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("accepted", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    prepare(args.original, args.accepted, args.out)
