"""Fit the gi, belt and cuffs in the 80-frame opening from Local/armbar.glb."""
import json
import struct

import numpy as np

from gi_cuffs import blend_cuff_skin, fit_cuffs
from gi_bends import fold_trousers, knee_weights, sleeve_weights
from gi_torso import fit_torso
from gi_waist import fit_waist
from gi_trousers import fit_trousers
from gi_hips import hem_weights, hip_weights
from gi_shoulders import blend_shoulders
from gi_collar import fit_collar, fit_side_collar
from gi_upper_arms import drape_sleeves, fit_upper_arms
from pack_armbar import AXES, Armbar, ROOT

OPENING = ROOT.parents[1] / "public/assets/orbit/straight-arm-lock-opening.glb"


def primitive(model, name):
    node = next(n for n in model.doc["nodes"] if n["name"] == name)
    part, = model.doc["meshes"][node["mesh"]]["primitives"]
    return part


def fitted(rig, name, key):
    # Always start from the full export so consecutive runs never add a second
    # ring to a fitted wrist. Keep the original UV seams and tangent signs.
    source = primitive(rig, "Upper" + name)
    attrs = source["attributes"]
    p, n, j, w = (rig.array(attrs[k]).copy() for k in ("POSITION", "NORMAL", "JOINTS_0", "WEIGHTS_0"))
    tri = rig.array(source["indices"]).reshape(-1, 3).copy()
    uv = sorted(k for k in attrs if k.startswith("TEXCOORD_"))
    surface = np.column_stack([rig.array(attrs[k]) for k in [*uv, "TANGENT"]])
    # Carry the same lining and skin shadows into textured materials. A
    # neutral white input isolates the light falloff from the wearer's tone.
    white = np.full((len(p), 4), 255, dtype=np.uint8)
    shadow = fit_cuffs(rig, key, p.copy(), n.copy(), j.copy(), w.copy(), white, tri)[4]
    p, n, j, w, surface, tri = fit_cuffs(rig, key, p, n, j, w, surface, tri)
    if (shadow.shape != (len(p), 4) or shadow.dtype != np.uint8
            or j.min() < 0 or j.max() >= len(rig.doc["skins"][0]["joints"])
            or not np.allclose(w.sum(axis=1), 1, atol=.001)
            or tri.min() < 0 or tri.max() >= len(p) or tri.max() >= 65535):
        raise ValueError(f"Invalid skin or faces on {name}")
    if key == "jacket":
        # sync_opening.mjs keys the same elbow controls as the mounted study.
        sleeve_weights(rig, p[:, 0] * 100, j, w)
    elif key == "pants":
        knee_weights(rig, p[:, AXES] * 100, j, w)
    if key in ("jacket", "body"):
        # This export retains the full head. Fit the lapels and chest without
        # extending the neck under a separate portrait or touching the face.
        rest = p[:, AXES] * 100
        adjusted = rest.copy()
        fit_collar(key, adjusted, j, w, tri, cropped=False)
        if key == "jacket":
            normals = n[:, AXES].copy()
            fit_upper_arms(adjusted, normals, tri)
            blend_shoulders(adjusted, normals, j, w, tri)
            hem_weights(rig, adjusted, j, w)
            drape_sleeves(adjusted, normals, tri, shadow)
            fit_side_collar(adjusted, j, w, tri)
            n[:, AXES] = normals
        changed = (adjusted != rest).any(axis=1)
        p[changed] = adjusted[changed][:, AXES] / 100
    elif key == "pants":
        rest = p[:, AXES] * 100
        depth = rest[:, 1].copy()
        hip_weights(rig, rest, j, w)
        inset = depth != rest[:, 1]
        p[inset, AXES[1]] = rest[inset, 1] / 100
    if key == "body":
        blend_cuff_skin(rig, p[:, AXES] * 100, j, w)
    if key in ("jacket", "pants", "belt") or key.startswith("stripe-"):
        rest = p[:, AXES] * 100
        adjusted = rest.copy()
        normals = n[:, AXES].copy()
        fit_torso(key, adjusted, normals, tri)
        if key == "pants":
            fit_trousers(adjusted, normals, shadow)
            fold_trousers(adjusted, j, w)
        fit_waist(key, adjusted, normals, j, w)
        changed = (adjusted != rest).any(axis=1)
        p[changed] = adjusted[changed][:, AXES] / 100
        n[:, AXES] = normals
    result = {"POSITION": p, "NORMAL": n, "JOINTS_0": j, "WEIGHTS_0": w}
    for i, attr in enumerate(uv):
        result[attr] = surface[:, 2*i:2*i+2]
    tangent = surface[:, -4:]
    # Reorient the tangent only where the normal was fitted or newly created.
    previous = rig.array(attrs["NORMAL"])
    changed = np.ones(len(n), dtype=bool)
    changed[:len(previous)] = (n[:len(previous)] != previous).any(axis=1)
    t = tangent[changed, :3]
    t -= n[changed] * np.sum(t * n[changed], axis=1, keepdims=True)
    tangent[changed, :3] = t / np.linalg.norm(t, axis=1, keepdims=True)
    tangent[changed, 3] = np.where(tangent[changed, 3] < 0, -1, 1)
    result["COLOR_0"] = shadow
    result["TANGENT"] = tangent
    result["indices"] = tri.reshape(-1, 1)
    return result


def sync(rig, opening):
    doc = opening.doc
    # Each actor references the same bind-space streams but retains its own
    # skeleton, motion, textures and materials.
    views = [opening.view(i) for i in range(len(doc["bufferViews"]))]
    parts = [("Body", "body"), ("GiJacket", "jacket"), ("GiPantsMesh", "pants"), ("Belt", "belt")]
    parts.extend((f"BeltStripe_{i}", f"stripe-{i}") for i in range(1, 5))
    for name, key in parts:
        upper, lower = (primitive(opening, player + name) for player in ("Upper", "Lower"))
        attrs = upper["attributes"]
        if attrs != lower["attributes"] or upper["indices"] != lower["indices"]:
            raise ValueError(f"Expected shared opening geometry for {name}")
        arrays = fitted(rig, name, key)
        if key in ("body", "jacket", "pants") and "COLOR_0" not in attrs:
            attrs["COLOR_0"] = lower["attributes"]["COLOR_0"] = len(doc["accessors"])
            doc["accessors"].append({"bufferView": len(views), "componentType": 5121,
                                     "normalized": True, "type": "VEC4"})
            doc["bufferViews"].append({"buffer": 0, "target": 34962})
            views.append(None)
        for attr, index in {**attrs, "indices": upper["indices"]}.items():
            data = arrays[attr]
            accessor = doc["accessors"][index]
            slot = accessor["bufferView"]
            if attr == "COLOR_0":
                accessor["count"] = len(data)
                views[slot] = data.tobytes()
                continue
            original = opening.array(index)
            if (len(views[slot]) != original.nbytes or original.shape[1] != data.shape[1]
                    or not np.isfinite(data).all()
                    or (attr != "indices" and len(data) != len(arrays["POSITION"]))):
                raise ValueError(f"Invalid opening stream {name}.{attr}")
            values = np.ascontiguousarray(data, dtype=original.dtype)
            views[slot] = values.tobytes()
            accessor["count"] = len(values)
            if attr == "POSITION":
                accessor["min"] = values.min(axis=0).tolist()
                accessor["max"] = values.max(axis=0).tolist()

    # Body rings grow several streams. Repack aligned views without changing
    # accessor IDs or copying stale geometry into subsequent rebuilds.
    binary = bytearray()
    for meta, payload in zip(doc["bufferViews"], views):
        meta.update(byteOffset=len(binary), byteLength=len(payload))
        binary.extend(payload)
        binary.extend(b"\0" * (-len(binary) % 4))
    doc["buffers"][0]["byteLength"] = len(binary)
    header = json.dumps(doc, separators=(",", ":"), allow_nan=False).encode("utf8")
    header += b" " * (-len(header) % 4)
    prefix = struct.pack("<4sIII4s", b"glTF", 2, 28 + len(header) + len(binary), len(header), b"JSON")
    return prefix + header + struct.pack("<I4s", len(binary), b"BIN\0") + binary


if __name__ == "__main__":
    OPENING.write_bytes(sync(Armbar(ROOT / "Local/armbar.glb"), Armbar(OPENING)))
