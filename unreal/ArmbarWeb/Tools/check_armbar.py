"""Check the local armbar export against the shipped 3D opening. Requires NumPy."""

import gzip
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
    return model, tracks, binary


def check_study(model, tracks, binary):
    # Arm stretch and the detached cloth controls change the local hierarchy.
    # Compare final skin matrices with the packed study, in Y-up metres.
    manifest = json.loads((ROOT / "src/unreal/studyAssets.json").read_text("utf8"))
    path = ROOT / "public/assets/study-cast" / manifest["take-straight-armlock-mount"]
    raw = gzip.decompress(path.read_bytes())
    count, = struct.unpack_from("<I", raw, 8)
    poses = np.frombuffer(raw, "<f4", offset=104 + 16 * count).reshape(count, 134, 3, 4)
    expected = poses[:80, :130, [0, 2, 1]][..., [0, 2, 1, 3]].copy()
    expected[..., 3] /= 100
    world = {}

    def visit(index, parent):
        node = model["nodes"][index]

        def channel(key, default):
            value = tracks.get((node["name"], key), node.get(key, default))
            return np.broadcast_to(value, (80, len(default)))

        rotation = channel("rotation", [0, 0, 0, 1])
        x, y, z, w = (rotation / np.linalg.norm(rotation, axis=1, keepdims=True)).T
        local = np.tile(np.eye(4), (80, 1, 1))
        local[:, :3, 0] = np.column_stack((1-2*(y*y+z*z), 2*(x*y+w*z), 2*(x*z-w*y)))
        local[:, :3, 1] = np.column_stack((2*(x*y-w*z), 1-2*(x*x+z*z), 2*(y*z+w*x)))
        local[:, :3, 2] = np.column_stack((2*(x*z+w*y), 2*(y*z-w*x), 1-2*(x*x+y*y)))
        local[:, :3, :3] *= channel("scale", [1, 1, 1])[:, None, :]
        local[:, :3, 3] = channel("translation", [0, 0, 0])
        world[index] = parent @ local
        for child in node.get("children", []):
            visit(child, world[index])

    for root in model["scenes"][model.get("scene", 0)]["nodes"]:
        visit(root, np.eye(4))
    assert [skin["name"] for skin in model["skins"]] == ["Upper", "Lower"]
    for i, skin in enumerate(model["skins"]):
        accessor = model["accessors"][skin["inverseBindMatrices"]]
        view = model["bufferViews"][accessor["bufferView"]]
        assert (accessor["type"], accessor["count"], accessor["componentType"]) == ("MAT4", 65, 5126)
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        inverse = np.frombuffer(binary, "<f4", offset=offset, count=65 * 16).reshape(65, 4, 4)
        actual = np.stack([world[j] for j in skin["joints"]], axis=1) @ inverse.transpose(0, 2, 1)
        np.testing.assert_allclose(actual[:, :, :3], expected[:, i*65:(i+1)*65],
                                   rtol=0, atol=1e-5, err_msg=skin["name"])


def main():
    old, opening, binary = animation(ROOT / "public/assets/orbit/straight-arm-lock-opening.glb", 80)
    full, tracks, _ = animation(Path(__file__).resolve().parents[1] / "Local/armbar.glb", 321)
    assert [skin["name"] for skin in full["skins"]] == ["Upper", "Lower"]
    assert len(full["meshes"]) == len(old["meshes"]) - 2
    # Keep the original export as the reference for every untouched channel.
    # The mounted study supplies posture, hair compression, arms, grip and
    # cloth controls. Check all 130 final transforms together.
    fitted = set()
    if opening.keys() - tracks.keys():
        def fitted_motion(name):
            for path in ("rotation", "translation"):
                key = name, path
                if key in opening and (key not in tracks or not np.array_equal(opening[key], tracks[key][:80])):
                    fitted.add(key)

        for role in ("Upper", "Lower"):
            for node in (f"{role}_hair", f"{role}_hair_basis"):
                fitted.update((node, path) for path in ("rotation", "translation", "scale")
                              if (node, path) in opening)
            for bone in ("Head", "neck_01", "spine_03", "spine_02", "spine_01", "pelvis"):
                fitted_motion(f"{role}_{bone}")
            for side in ("l", "r"):
                for bone in ("clavicle", "upperarm", "lowerarm", "hand",
                             "index_04_leaf", "middle_04_leaf", "pinky_04_leaf",
                             "ring_04_leaf", "thumb_04_leaf", "ball_leaf"):
                    name = f"{role}_{bone}_{side}"
                    for path in ("rotation", "translation"):
                        fitted.add((name, path))
                    for node in (name, name + "_sleeve_basis"):
                        fitted.update((node, path) for path in ("rotation", "translation", "scale")
                                      if (node, path) in opening)
                # A fixed phalanx in the original clip can now curl or shift
                # during a grip. Keep untouched channels in the native check.
                for digit in ("thumb", "index", "middle", "ring", "pinky"):
                    for link in (1, 2, 3):
                        fitted_motion(f"{role}_{digit}_{link:02d}_{side}")
        assert fitted <= opening.keys()
        check_study(old, opening, binary)
    assert opening.keys() - fitted <= tracks.keys()
    reference = {node["name"]: node for node in old["nodes"]}
    for (name, channel), values in tracks.items():
        if (name, channel) in fitted:
            continue
        # Some joints only start moving after frame 80. Compare those with
        # the static default pose that was stored in the opening viewer.
        expected = opening.get((name, channel), reference[name][channel])
        np.testing.assert_allclose(values[:80], np.broadcast_to(expected, values[:80].shape),
                                   rtol=0, atol=1e-6, err_msg=f"{name} {channel}")
    for role in ("Upper", "Lower"):
        for bone in ("Head", "upperarm_l", "upperarm_r"):
            turns = tracks[role + "_" + bone, "rotation"][80:]
            assert np.ptp(turns, axis=0).max() > 1e-3, (role, bone)
    print(f"Verified {len(tracks.keys() - fitted)} native tracks, 321 frames at 24 fps, "
          f"both athletes and the 80-frame opening. {len(fitted)} fitted tracks use the mounted study.")


if __name__ == "__main__":
    main()
