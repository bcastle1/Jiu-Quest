"""Read the baked joints from the paired RotoEdge FBX 7.7 exports.

These exports use 24 fps, local Euler keys and a skin bind pose. No vendor
geometry, scripts, materials or references are imported into the viewer.
"""
import struct
import zlib
from collections import defaultdict
from functools import lru_cache

import numpy as np

TICKS_PER_FRAME = 46_186_158_000 // 24
SCALARS = {"Y": "<h", "C": "<?", "I": "<i", "F": "<f", "D": "<d", "L": "<q"}
ARRAYS = {"b": "i1", "c": "u1", "f": "<f4", "d": "<f8", "i": "<i4", "l": "<i8"}


def nodes(data, start=27, end=None):
    limit = len(data) if end is None else end
    while start + 25 <= limit:
        stop, n, length, width = struct.unpack_from("<QQQB", data, start)
        if not stop:
            break
        pos = start + 25
        if not pos + width + length <= stop <= limit:
            raise ValueError("Malformed FBX node")
        label = data[pos:pos + width].decode()
        pos += width
        yield label, pos, n, pos + length, stop
        start = stop


def children(data, node):
    return nodes(data, *node[-2:])


def props(data, node):
    _, pos, count, limit, _ = node
    values = []
    for _ in range(count):
        tag = chr(data[pos])
        pos += 1
        if tag in SCALARS:
            fmt = SCALARS[tag]
            values.append(struct.unpack_from(fmt, data, pos)[0])
            pos += struct.calcsize(fmt)
        elif tag == "S":
            size, = struct.unpack_from("<I", data, pos)
            pos += 4
            values.append(data[pos:pos + size].decode("utf-8", "replace"))
            pos += size
        elif tag in ARRAYS:
            n, compressed, size = struct.unpack_from("<III", data, pos)
            pos += 12
            buf = data[pos:pos + size]
            pos += size
            if compressed:
                buf = zlib.decompress(buf)
            values.append(np.frombuffer(buf, dtype=ARRAYS[tag], count=n))
        else:
            raise ValueError(f"Unexpected animation property {tag}")
    if pos != limit:
        raise ValueError("Malformed FBX property block")
    return values


def parameters(data, node):
    return {p[0]: p[4:] for section in children(data, node) if section[0] == "Properties70"
            for ch in children(data, section) if ch[0] == "P" for p in [props(data, ch)]}


def euler(angles, order=0):
    radians = np.deg2rad(np.asarray(angles).reshape(-1, 3))
    rot = np.eye(3)
    for axis in ("XYZ", "XZY", "YZX", "YXZ", "ZXY", "ZYX")[order]:
        i = "XYZ".index(axis)
        j, k = (i + 1) % 3, (i + 2) % 3
        sn, cs = np.sin(radians[:, i]), np.cos(radians[:, i])
        m = np.tile(np.eye(3), (len(radians), 1, 1))
        m[:, j, j] = m[:, k, k] = cs
        m[:, j, k], m[:, k, j] = -sn, sn
        rot = m @ rot
    return rot


def proper_rotation(m):
    left, _, right = np.linalg.svd(m)
    left[..., :, -1] *= np.sign(np.linalg.det(left @ right))[..., None]
    return left @ right


def extract(data, required):
    """Return bind matrices, joint positions and rotation deltas by joint."""
    if not data.startswith(b"Kaydara FBX Binary") or struct.unpack_from("<I", data, 23)[0] != 7700:
        raise ValueError("Expected a binary FBX 7.7 take")
    top = {node[0]: node for node in nodes(data)}
    items = list(children(data, top["Objects"]))
    types = ("Model", "AnimationCurve", "AnimationCurveNode", "AnimationStack")
    objects = {props(data, n)[0]: n for n in items if n[0] in types}
    names = {i: props(data, n)[1].split("\0")[0].split(":")[-1]
             for i, n in objects.items() if n[0] == "Model"}
    parents = {}
    curves = defaultdict(dict)
    for link in children(data, top["Connections"]):
        kind, src, dst, *args = props(data, link)
        if src in objects and dst in objects:
            if kind == "OO" and src in names and dst in names:
                parents[src] = dst
            elif kind == "OP":
                curves[dst][args[0]] = src
    stack = parameters(data, next(n for n in items if n[0] == "AnimationStack"))
    first, last = [round(stack[p][0] / TICKS_PER_FRAME) for p in ("LocalStart", "LocalStop")]
    if not 1 <= last - first + 1 <= 1440:
        raise ValueError("Unexpected clip duration")
    frames = np.arange(first, last + 1)
    timestamps = frames * TICKS_PER_FRAME

    def keys(i, field, default):
        result = np.tile(np.asarray(default, dtype=float), (len(frames), 1))
        if field in curves[i]:
            for key, curve in curves[curves[i][field]].items():
                arrays = {n[0]: props(data, n)[0] for n in children(data, objects[curve])
                          if n[0] in ("KeyTime", "KeyValueFloat")}
                if len(arrays["KeyValueFloat"]):
                    result[:, "XYZ".index(key[-1])] = np.interp(
                        timestamps, arrays["KeyTime"], arrays["KeyValueFloat"])
        return result

    @lru_cache(maxsize=None)
    def world(i):
        p = parameters(data, objects[i])
        loc, angles, scale = [keys(i, name, p.get(name, [base] * 3))
                              for name, base in (("Lcl Translation", 0), ("Lcl Rotation", 0),
                                                 ("Lcl Scaling", 1))]
        m = np.tile(np.eye(4), (len(frames), 1, 1))
        m[:, :3, 3] = loc
        m[:, :3, :3] = (euler(p.get("PreRotation", [0] * 3))
                         @ euler(angles, p.get("RotationOrder", [0])[0])
                         @ euler(p.get("PostRotation", [0] * 3)).transpose(0, 2, 1)) * scale[:, None, :]
        return world(parents[i]) @ m if i in parents else m

    pose = max((n for n in items if n[0] == "Pose"),
               key=lambda n: sum(1 for _ in children(data, n)))
    bind_by_id = {}
    for pose_node in children(data, pose):
        if pose_node[0] == "PoseNode":
            row = {ch[0]: props(data, ch)[0] for ch in children(data, pose_node)}
            bind_by_id[row["Node"]] = row["Matrix"].reshape(4, 4).T

    def bind(i):
        if i in bind_by_id:
            return bind_by_id[i]
        parent = parents[i]
        return bind(parent) @ np.linalg.inv(world(parent)[0]) @ world(i)[0]

    ids = {name: i for i, name in names.items()
           if name in required and props(data, objects[i])[2] == "LimbNode"}
    if missing := set(required) - ids.keys():
        raise ValueError(f"Missing FBX joints: {sorted(missing)}")
    rest = {name: bind(i) for name, i in ids.items()}
    pos = {name: world(i)[:, :3, 3].copy() for name, i in ids.items()}
    delta = {name: proper_rotation(world(i)[:, :3, :3]) @ proper_rotation(rest[name][:3, :3]).T
             for name, i in ids.items()}
    world.cache_clear()
    return rest, pos, delta

