"""Fit the native MetaHuman skin, eyes and groom to the existing game athletes.

Requires NumPy, Pillow and SciPy. Run from the repository root after rebuilding
athleteFaceAngles.json. Inputs are the licensed head meshes, color maps, groom cards and calibrated photographs.
The mesh is in meters, Y up, nose +Z, relative to the paired athletes' Head joint.
"""

import argparse
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, map_coordinates

PUBLIC = Path("public")
OUT = PUBLIC / "assets/unreal-athlete/animated-heads"


def sample(image, x, y):
    return map_coordinates(
        image, [y, x], order=1, mode="constant", cval=0, prefilter=False
    )


def project(p, points):
    # All arrays are (...,3). Camera depth and coordinates are in meters.
    flat = points.reshape(-1, 3)
    projected = flat @ p[:, :3].T + p[:, 3]
    xy = projected[:, :2] / np.maximum(projected[:, 2:], 0.0001)
    x, y = (
        xy.reshape(*points.shape[:-1], 2).T
        if points.ndim == 2
        else np.moveaxis(xy.reshape(*points.shape[:-1], 2), -1, 0)
    )
    return x, y


def portrait_camera(view, landmarks):
    # Frontal studio captures are orthographic at this scale. Match the two pupils
    # and chin independently of the standing cameras' perspective and head pitch.
    left, right = np.array(landmarks["leftEye"]), np.array(landmarks["rightEye"])
    eyes, chin = (left + right) / 2, np.array(landmarks["chin"])
    pix = view["landmarks"]
    if not all(k in pix for k in ["leftEye", "rightEye", "chin"]):
        return None
    le, re, ch = (np.array(pix[k]) for k in ("leftEye", "rightEye", "chin"))
    middle = (le + re) / 2
    dx = (le - re) / (left[0] - right[0])
    dy = (ch - middle - dx * (chin[0] - eyes[0])) / (chin[1] - eyes[1])
    rows = np.array([[dx[0], dy[0], 0], [dx[1], dy[1], 0]])
    return np.vstack(
        (np.column_stack((rows, middle - rows @ eyes)), [0, 0, 0, 1])
    ).astype("float32")


def cameras(face):
    result = []
    for view in face["views"]:
        matrix = view.get("source", {}).get("projection")
        studio = view.get("source", {}).get("camera") == "portrait"
        if matrix is None and studio:
            matrix = portrait_camera(view, face["landmarks3d"])
        if matrix is None:
            continue
        p = np.array(matrix, dtype=np.float32)
        pixels = (
            np.asarray(
                Image.open(PUBLIC / view["url"].lstrip("/")).convert("RGBA"),
                dtype=np.float32,
            )
            / 255
        )
        alpha = pixels[:, :, 3]
        # Extend edge colors under transparent pixels to keep filtered hair edges clean.
        green_spill = (pixels[:, :, 1] > pixels[:, :, 0] * 1.3 + 0.04) & (
            pixels[:, :, 1] > pixels[:, :, 2] * 1.3 + 0.04
        )
        nearest = distance_transform_edt(
            (alpha < 0.35) | green_spill, return_distances=False, return_indices=True
        )
        color = pixels[:, :, :3][tuple(nearest)]
        center = np.array([0, 0, 5]) if studio else -np.linalg.solve(p[:, :3], p[:, 3])
        result.append((view, p, alpha, color, center, studio))
    if len(result) < 4:
        raise ValueError("Four calibrated native cutouts are required")
    return result


def unit(vec):
    return vec / np.maximum(np.linalg.norm(vec, axis=-1, keepdims=True), 1e-9)


def normals_of(vertices, triangles):
    p = vertices[triangles]
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    normals = np.zeros_like(vertices)
    for corner in range(3):
        np.add.at(normals, triangles[:, corner], n)
    # Smooth lighting across the native UV seams.
    _, index = np.unique(vertices.round(5), axis=0, return_inverse=True)
    shared = np.zeros((index.max() + 1, 3))
    np.add.at(shared, index, normals)
    return unit(shared[index])


def texture_mesh(vertices, normals, uv, triangles, size):
    # Rasterize the actual surface position and normal into the native UV islands.
    xyz = np.zeros((size, size, 3), dtype="float32")
    norm = np.zeros_like(xyz)
    valid = np.zeros((size, size), dtype=bool)
    coords = uv * size - 0.5
    for idx in triangles:
        a, b, c = coords[idx]
        lo = np.maximum(0, np.ceil(np.minimum(np.minimum(a, b), c)).astype(int))
        hi = np.minimum(size - 1, np.floor(np.maximum(np.maximum(a, b), c)).astype(int))
        if (hi < lo).any():
            continue
        dx = b - a
        dy = c - a
        det = dx[0] * dy[1] - dx[1] * dy[0]
        if abs(det) < 0.0001:
            continue
        y, x = np.mgrid[lo[1] : hi[1] + 1, lo[0] : hi[0] + 1]
        u = ((x - a[0]) * dy[1] - (y - a[1]) * dy[0]) / det
        v = (dx[0] * (y - a[1]) - dx[1] * (x - a[0])) / det
        keep = (u >= 0) & (v >= 0) & (u + v <= 1)
        if not keep.any():
            continue
        iy, ix = y[keep], x[keep]
        weights = np.stack((1 - u[keep] - v[keep], u[keep], v[keep]), axis=1)
        xyz[iy, ix] = weights @ vertices[idx]
        norm[iy, ix] = weights @ normals[idx]
        valid[iy, ix] = True
    nearest = distance_transform_edt(
        ~valid, return_distances=False, return_indices=True
    )
    return xyz[tuple(nearest)], norm[tuple(nearest)]


def eye_opening(vertices, triangles, start, count):
    # Project only the small ocular window. The visible iris sits lower than the
    # center of the globe on these MetaHuman neutral heads.
    eye = vertices[np.unique(triangles[start : start + count])]
    center = (eye.min(0) + eye.max(0)) / 2
    g = 64
    pitch = 0.00055
    square = (vertices[:, :2] - center[:2]) / pitch + g / 2
    xy = square[triangles]
    candidates = np.where(
        (xy.min(axis=1) < g).all(axis=1) & (xy.max(axis=1) >= 0).all(axis=1)
    )[0]
    z = np.full((g, g), -1.0)
    owner = np.full((g, g), -1, dtype=int)
    for i in candidates:
        pts = xy[i]
        lo = np.clip(np.ceil(pts.min(0)).astype(int), 0, g - 1)
        hi = np.clip(np.floor(pts.max(0)).astype(int), 0, g - 1)
        if (hi < lo).any():
            continue
        a, b, c = pts
        dx = b - a
        dy = c - a
        det = dx[0] * dy[1] - dx[1] * dy[0]
        if abs(det) < 1.0e-7:
            continue
        yy, xx = np.mgrid[lo[1] : hi[1] + 1, lo[0] : hi[0] + 1]
        u = ((xx - a[0]) * dy[1] - (yy - a[1]) * dy[0]) / det
        v = (dx[0] * (yy - a[1]) - dx[1] * (xx - a[0])) / det
        a, b, c = vertices[triangles[i], 2]
        depth = a + u * (b - a) + v * (c - a)
        mask = (u >= 0) & (v >= 0) & (u + v <= 1) & (depth > z[yy, xx])
        z[yy[mask], xx[mask]] = depth[mask]
        owner[yy[mask], xx[mask]] = i
    yy, xx = np.where((owner >= start) & (owner < start + count))
    if not len(xx):
        raise ValueError("The selected eye mesh is covered")
    return center, center[:2] + (np.array([xx.mean(), yy.mean()]) - g / 2) * pitch


def hair_palette(views):
    samples = []
    for _, alpha, rgb, _, studio, groom in views:
        if groom is None:
            continue
        chosen = rgb[(groom > 0.8) & (alpha > 0.85)]
        if len(chosen) > 20:
            samples.append(chosen)
            if studio:
                samples.append(chosen)
    return (
        np.quantile(np.concatenate(samples), [0.43, 0.82], axis=0)
        if samples
        else np.array([[0.16, 0.12, 0.10], [0.24, 0.20, 0.18]])
    )


def glb(parts, textures):
    binary = bytearray()
    views, accessors = [], []

    def chunk(data):
        binary.extend(bytes((-len(binary)) % 4))
        offset = len(binary)
        binary.extend(data)
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)})
        return len(views) - 1

    def accessor(values, fmt, kind, vector, bounds=False):
        output = np.ascontiguousarray(values, dtype=fmt)
        row = {
            "bufferView": chunk(output.tobytes()),
            "componentType": kind,
            "count": len(output),
            "type": vector,
        }
        if bounds:
            row.update(min=output.min(axis=0).tolist(), max=output.max(axis=0).tolist())
        accessors.append(row)
        return len(accessors) - 1

    primitives = []
    for positions, normals, uv, indices, material in parts:
        attrs = {
            "POSITION": accessor(positions, "<f4", 5126, "VEC3", True),
            "NORMAL": accessor(normals, "<f4", 5126, "VEC3"),
            "TEXCOORD_0": accessor(uv, "<f4", 5126, "VEC2"),
        }
        triangles = accessor(
            indices.reshape(-1),
            "<u4" if len(positions) > 65535 else "<u2",
            5125 if len(positions) > 65535 else 5123,
            "SCALAR",
        )
        primitives.append(
            {"attributes": attrs, "indices": triangles, "material": material}
        )
    images = []
    materials = []
    for i, (texture, hair) in enumerate(textures):
        encoded = io.BytesIO()
        if hair:
            Image.fromarray(texture).save(encoded, format="PNG", optimize=True)
        else:
            Image.fromarray(texture).save(
                encoded, format="JPEG", quality=94, subsampling=0
            )
        images.append(
            {
                "bufferView": chunk(encoded.getvalue()),
                "mimeType": "image/png" if hair else "image/jpeg",
            }
        )
        material = {
            "name": "FighterGroom" + str(i) if hair else "FighterFace",
            "doubleSided": True,
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": i},
                "roughnessFactor": 0.72 if hair else 0.93,
                "metallicFactor": 0,
            },
        }
        if hair:
            material.update(alphaMode="MASK", alphaCutoff=0.18)
        materials.append(material)
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": primitives}],
        "materials": materials,
        "textures": [{"source": i} for i in range(len(images))],
        "images": images,
        "buffers": [{"byteLength": len(binary)}],
        "accessors": accessors,
        "bufferViews": views,
    }
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * ((-len(text)) % 4)
    binary.extend(bytes((-len(binary)) % 4))
    return (
        struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(binary))
        + struct.pack("<I4s", len(text), b"JSON")
        + text
        + struct.pack("<I4s", len(binary), b"BIN\x00")
        + binary
    )


def build(face, native, grooms, name):
    reader = cameras(face)
    views = []
    for view, *entry in reader:
        source = view["source"]
        key = source["camera"] + ("-" + source["role"] if "role" in source else "")
        mask = grooms / name / (key + ".png")
        groom = (
            np.asarray(Image.open(mask).convert("L"), dtype="float32") / 255
            if mask.exists()
            else None
        )
        if groom is not None and groom.shape != entry[1].shape:
            raise ValueError("Unregistered groom cut " + str(mask))
        views.append((*entry, groom))
    model = json.loads((native / (name + ".json")).read_text())
    all_vertices = np.array(model["vertices"], dtype="float32")
    all_uvs = np.array(model["uvs"], dtype="float32")
    faces = np.asarray(model["faces"], dtype="int32")
    all_normals = normals_of(all_vertices, faces)
    verts = []
    normals = []
    uvs = []
    indexes = []
    used = 0
    for i, group in enumerate(["skin", "leftEye", "rightEye"]):
        start, count = model["groups"][group]
        tri = faces[start : start + count]
        ids, idx = np.unique(tri, return_inverse=True)
        uv = all_uvs[ids].copy()
        if i == 0:
            uv[:, 1] *= 0.875
        else:
            uv = (uv - uv.min(axis=0)) / np.maximum(0.0001, np.ptp(uv, axis=0))
            uv[:, 0] = uv[:, 0] * 0.48 + 0.01 + (i - 1) * 0.5
            uv[:, 1] = uv[:, 1] * 0.11 + 0.885
        verts.append(all_vertices[ids])
        normals.append(all_normals[ids])
        uvs.append(uv)
        indexes.append(idx.reshape(-1, 3) + used)
        used += len(ids)
    pos = np.concatenate(verts)
    ns = np.concatenate(normals)
    uv = np.concatenate(uvs)
    tri = np.concatenate(indexes)
    tex_xyz, tex_normal = texture_mesh(pos, ns, uv, tri, 640)
    texture = np.zeros((640, 640, 3), dtype="uint8")
    hair_dir = native.parent / "native-hair" / name
    groom_data = json.loads((hair_dir / "hair.json").read_text())
    palette = hair_palette(views)
    skinpath = native.parent / "native-skin" / (name + ".png")
    if not skinpath.is_file():
        raise FileNotFoundError(skinpath)
    skinmap = Image.open(skinpath).convert("RGB")
    native_color = np.asarray(skinmap.resize((640, 560), Image.Resampling.LANCZOS))
    if native_color.std() <= 8:
        raise ValueError("Unlit native face color readback is empty")
    texture[:560] = native_color
    # Card-only grooms use their own pigment below the strands. Preserve skin
    # color around the facial features, where multiple view projections overlap.
    if groom_data["type"] == "cards" and not groom_data.get("scalpTexture"):
        phys = tex_xyz[:560].reshape(-1, 3)
        outward = unit(tex_normal[:560].reshape(-1, 3))
        groom_amount = np.zeros(len(phys))
        amount_total = np.zeros(len(phys))
        for projection, alpha, _, center, _, groom in views:
            if groom is None:
                continue
            px, py = project(projection, phys)
            direction = unit(center - phys)
            incidence = np.clip(
                np.sum(direction * outward, axis=1), 0, 1
            ) ** 4 * sample(alpha, px, py)
            groom_amount += sample(groom, px, py) * incidence
            amount_total += incidence
        root = np.clip(groom_amount / np.maximum(0.00001, amount_total), 0, 1)
        side_back = np.clip((0.055 - phys[:, 2]) / 0.042, 0, 1)
        height = np.clip((phys[:, 1] - 0.025 + 0.065 * side_back) / 0.024, 0, 1)
        opacity = (root * height * 0.91).reshape(560, 640, 1)
        texture[:560] = native_color * (1 - opacity) + 255 * palette[0] * opacity
    # The native head has open eye sockets and independent eyeballs. Register the
    # native iris to the visible opening of each actual globe; the standing rig's
    # reference joints can sit several millimeters behind a different preset.
    studio = next(v for v in face["views"] if v["source"]["camera"] == "portrait")
    eyes_dir = native.parent / "native-eyes"
    eye_material = json.loads((eyes_dir / (name + ".json")).read_text())
    centers = []
    openings = []
    for group in ["leftEye", "rightEye"]:
        center, opening = eye_opening(all_vertices, faces, *model["groups"][group])
        centers.append(center)
        openings.append(opening)
    brow_path = grooms / name / "brows.png"
    if brow_path.exists():
        image = np.asarray(
            Image.open(PUBLIC / studio["url"].lstrip("/")).convert("RGB"),
            dtype="float32",
        )
        matte = np.asarray(Image.open(brow_path).convert("L"), dtype="float32") / 255
        if image.shape[:2] != matte.shape:
            raise ValueError("Mismatched portrait eyebrow registration")
        pixels = [np.array(studio["landmarks"][key]) for key in ("leftEye", "rightEye")]
        delta = pixels[0] - pixels[1]
        screen_right = delta / np.linalg.norm(delta)
        screen_up = np.array([screen_right[1], -screen_right[0]])
        scale = np.linalg.norm(delta) / np.linalg.norm(openings[0] - openings[1])
        points = tex_xyz[:560]
        for eye, screen, center in zip(openings, pixels, centers):
            offset = points[:, :, :2] - eye
            px = screen[0] + scale * (
                offset[:, :, 0] * screen_right[0] + offset[:, :, 1] * screen_up[0]
            )
            py = screen[1] + scale * (
                offset[:, :, 0] * screen_right[1] + offset[:, :, 1] * screen_up[1]
            )
            weight = sample(matte, px, py) * np.clip(
                (points[:, :, 2] - center[2] + 0.020) / 0.020, 0, 1
            )
            weight *= np.clip((0.035 - np.abs(offset[:, :, 0])) / 0.008, 0, 1)
            brow = np.stack([sample(image[:, :, k], px, py) for k in range(3)], axis=-1)
            opacity = 0.90 * weight[:, :, None]
            texture[:560] = texture[:560] * (1 - opacity) + brow * opacity
    for j, group in enumerate(["leftEye", "rightEye"]):
        rows = slice(560, None)
        cols = slice(j * 320, (j + 1) * 320)
        eye = tex_xyz[rows, cols]
        cx, cy, cz = centers[j]
        dx = eye[:, :, 0] - openings[j][0]
        dy = eye[:, :, 1] - openings[j][1]
        eye_info = eye_material["left" if j == 0 else "right"]
        source = (
            eye_info["textures"]["Iris Basecolor Baked"] or eye_info["textures"]["Iris"]
        )

        def map_path(tex):
            individual = eyes_dir / (name + "-" + tex + ".tga")
            return individual if individual.is_file() else eyes_dir / (tex + ".tga")

        raw = np.asarray(
            Image.open(map_path(source)).convert("RGB").resize((192, 192)),
            dtype="float32",
        )
        radius = 0.0072
        rx = np.clip((dx / radius + 1) * 95.5, 0, 191)
        ry = np.clip((1 - dy / radius) * 95.5, 0, 191)
        iris = np.stack([sample(raw[:, :, k], rx, ry) for k in range(3)], axis=-1)
        tint = eye_info["colors"].get("Iris Color Multiply", [1, 1, 1])
        if not eye_info["textures"]["Iris Basecolor Baked"]:
            iris *= np.clip(np.array(tint), 0.08, 1) ** 0.38
        r = np.hypot(dx, dy)
        coverage = np.clip((radius - r) / 0.00065, 0, 1) * np.clip(
            (eye[:, :, 2] - cz) / 0.006, 0, 1
        )
        white = (
            np.array([171, 164, 158])
            * np.clip(
                np.array(
                    eye_info["colors"].get("Sclera Color Multiply", [0.66, 0.61, 0.55])
                ),
                0.22,
                1,
            )
            ** 0.43
        )
        sclera = np.clip(1 - 0.17 * r / 0.014, 0.82, 1)[:, :, None] * white
        highlight = (
            np.exp(-((dx / radius + 0.32) ** 2 + (dy / radius - 0.38) ** 2) / 0.012)
            * 75
        )
        texture[rows, cols] = np.clip(
            (iris + highlight[:, :, None]) * coverage[:, :, None]
            + sclera * (1 - coverage[:, :, None]),
            0,
            255,
        )
    if groom_data["type"] == "scalp" or groom_data.get("scalpTexture"):
        scalp = (
            Image.open(
                hair_dir / (groom_data.get("scalpTexture") or groom_data["texture"])
            )
            .convert("RGBA")
            .getchannel("A")
        )
        mask = (
            np.asarray(
                scalp.resize((640, 560), Image.Resampling.LANCZOS), dtype="float32"
            )
            / 255
        )
        if np.ptp(mask) > 0.1:
            factor = mask[:, :, None] * 0.90
            texture[:560] = texture[:560] * (1 - factor) + palette[0] * 255 * factor
    textures = [(texture, False)]
    landmarks = face["landmarks3d"]
    eyes = (centers[0] + centers[1]) / 2
    chin = np.array(landmarks["chin"])
    scale = np.clip(0.104 / max(0.07, eyes[1] - chin[1]), 0.88, 1.14)

    def attach(v):
        return (v - eyes) * scale + np.array([0, 0.047, 0.086])

    parts = [(attach(pos), ns, uv, tri, 0)]
    if groom_data["type"] == "cards":
        gv = np.asarray(groom_data["vertices"], dtype="float32")
        gu = np.asarray(groom_data["uvs"], dtype="float32")
        gt = np.asarray(groom_data["faces"], dtype="int32")
        gn = normals_of(gv, gt)
        for section in groom_data["sections"]:
            alpha = Image.open(hair_dir / section["coverage"]).convert("L")
            alpha.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            coverage = np.asarray(alpha, dtype="float32") / 255
            # The native card atlas contains individual strands and gaps. Modulate
            # the native groom color by strand density while keeping that exact coverage.
            # Pigment varies across thin strands and dense ribbons. The two color
            # samples come from the same original groom under studio light.
            t = np.clip((coverage - 0.25) * 0.44, 0, 0.42)[:, :, None]
            shade = (palette[0] * (1 - t) + palette[1] * t) * 255
            rgba = np.dstack(
                (np.uint8(np.clip(shade, 0, 255)), np.uint8(coverage * 255))
            )
            tex = len(textures)
            textures.append((rgba, True))
            first = section["first"]
            part = gt[first : first + section["count"]]
            used, indices = np.unique(part, return_inverse=True)
            parts.append(
                (attach(gv[used]), gn[used], gu[used], indices.reshape(-1, 3), tex)
            )
    return glb(parts, textures)


def skin_swatches(staging, names):
    # Both actors use the paired skin material. Match its authored Standard swatch
    # against the same unlit cheek sample on each MetaHuman.
    samples = {}
    for name in names:
        photo = (
            Image.open(staging / "native-skin" / (name + ".png"))
            .convert("RGB")
            .resize((256, 256))
        )
        pixels = np.asarray(photo)
        cheeks = np.concatenate(
            (
                pixels[116:141, 89:107].reshape(-1, 3),
                pixels[116:141, 149:167].reshape(-1, 3),
            )
        )
        samples[name] = np.median(cheeks, axis=0)
    standard = np.array([217, 155, 113])
    result = {}
    for name, value in sorted(samples.items()):
        channels = np.clip(
            np.round(standard * (value / samples["original"]) ** 0.9), 0, 255
        ).astype(int)
        result[name] = "#" + "".join(f"{c:02x}" for c in channels)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path, help="Normalized native head meshes")
    parser.add_argument(
        "grooms", type=Path, help="Registered single-channel groom masks"
    )
    parser.add_argument("face", nargs="*")
    args = parser.parse_args()
    faces = json.loads(Path("src/unreal/athleteFaceAngles.json").read_text())["faces"]
    OUT.mkdir(parents=True, exist_ok=True)
    for name in args.face or faces:
        data = build(faces[name], args.native, args.grooms, name)
        (OUT / (name + ".glb")).write_bytes(data)
        print(name, len(data), flush=True)
    if not args.face:
        Path("src/unreal/animationSkinColors.json").write_text(
            json.dumps(skin_swatches(args.native.parent, faces), indent=2) + "\n"
        )
