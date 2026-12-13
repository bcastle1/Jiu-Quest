"""Check the local armbar export against the shipped 3D opening. Requires NumPy."""

import json
from pathlib import Path
import struct

import numpy as np


ROOT = Path(__file__).resolve().parents[3]


def animation(path, frames):
    data = path.read_bytes()
    magic, version, total, size, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, total, kind) == (b"glTF", 2, len(data), b"JSON")
    model = json.loads(data[20:20 + size])
    binary = memoryview(data)[28 + size:]
    nodes = model["nodes"]
    motion, = model["animations"]

    def vectors(index):
        accessor = model["accessors"][index]
        view = model["bufferViews"][accessor["bufferView"]]
        assert accessor["componentType"] == 5126 and accessor["count"] == frames
        width = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[accessor["type"]]
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        assert view.get("byteStride", width * 4) == width * 4
        return np.frombuffer(binary, dtype="<f4", count=frames * width, offset=offset).reshape(frames, width)

    tracks = {}
    for channel in motion["channels"]:
        sampler = motion["samplers"][channel["sampler"]]
        np.testing.assert_allclose(vectors(sampler["input"])[:, 0], np.arange(frames) / 24, atol=1e-6)
        target = channel["target"]
        name = nodes[target["node"]]["name"]
        value = vectors(sampler["output"])
        assert np.isfinite(value).all(), name
        if target["path"] == "rotation":
            np.testing.assert_allclose(np.linalg.norm(value, axis=1), 1, atol=1e-6)
        tracks[name, target["path"]] = value
    return model, tracks


def main():
    old, opening = animation(ROOT / "public/assets/orbit/straight-arm-lock-opening.glb", 80)
    full, tracks = animation(Path(__file__).resolve().parents[1] / "Local/armbar.glb", 321)
    assert [skin["name"] for skin in full["skins"]] == ["Upper", "Lower"]
    assert len(full["meshes"]) == len(old["meshes"]) - 2
    assert opening.keys() <= tracks.keys()
    reference = {node["name"]: node for node in old["nodes"]}
    for (name, channel), values in tracks.items():
        # Some joints only start moving after frame 80. Compare those with
        # the static default pose that was stored in the opening viewer.
        expected = opening.get((name, channel), reference[name][channel])
        np.testing.assert_allclose(values[:80], np.broadcast_to(expected, values[:80].shape),
                                   rtol=0, atol=1e-6, err_msg=f"{name} {channel}")
    for role in ("Upper", "Lower"):
        for bone in ("Head", "upperarm_l", "upperarm_r"):
            turns = tracks[role + "_" + bone, "rotation"][80:]
            assert np.ptp(turns, axis=0).max() > 1e-3, (role, bone)
    print(f"Verified {len(tracks)} tracks, 321 frames at 24 fps, both athletes and the 80-frame opening.")


if __name__ == "__main__":
    main()
