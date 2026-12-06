"""Pack the native face and eye surfaces, skin basecolors, groom card UV/opacity, and baked scalps.

Run from the checkout after exporting Unreal heads, cards and skin, and building the photographed angles with
both builders' groom-output arguments pointing to <staging>/native-grooms. Inputs and intermediate assets
remain in staging. Outputs are native-heads/<id>.json, native-skin/<id>.png and native-hair/<id>/hair.json.
Coordinates are meters centered between the ears (+X anatomical left, +Y towards the crown, +Z towards the nose).
Card UV (0,0) is top left. Negative winding in UV space does not change the card's two-sided appearance.
Requires NumPy, Pillow and SciPy.
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import least_squares


def read(path):
    return json.loads(path.read_bytes())


def norm(p):
    return p / np.linalg.norm(p)


def vec(p):
    return np.asarray(p, float)


def point(j, n):
    return vec(j[n])


def pack_head(id, path, out):
    source = json.loads(path.read_bytes())
    joints = source["joints"]
    left = point(joints, "FACIAL_L_Ear")
    right = point(joints, "FACIAL_R_Ear")
    origin = (left + right) / 2
    h = norm(left - right)
    g = (point(joints, "FACIAL_L_Eye") + point(joints, "FACIAL_R_Eye")) / 2 - origin
    forward = norm(g - h * np.dot(g, h))
    up = norm(np.cross(h, forward))
    if up[2] < 0:
        up *= -1
    axes = np.array([h, up, forward])
    v = (vec(source["vertices"]) - origin) @ axes.T / 100
    tris = np.array(source["triangles"])
    mats = np.array(source["materialIds"])
    chinName = "FACIAL_C_Chin1" if "FACIAL_C_Chin1" in joints else "FACIAL_C_Chin"
    chin = (point(joints, chinName) - origin) @ axes.T / 100
    eye = [
        (point(joints, "FACIAL_" + s + "_Eye") - origin) @ axes.T / 100
        for s in ("L", "R")
    ]
    ranges = {
        m: (v[tris[mats == m]].min(axis=(0, 1)), v[tris[mats == m]].max(axis=(0, 1)))
        for m in np.unique(mats)
    }
    skin = max(ranges, key=lambda m: np.prod(ranges[m][1] - ranges[m][0]))
    selected = {skin: "skin"}
    for m, (lo, hi) in ranges.items():
        if m == skin:
            continue
        center = (lo + hi) / 2
        spans = hi - lo
        if spans.max() <= 0.047 and 0.017 <= spans[0] <= 0.043 and spans[1] >= 0.008:
            d = [np.linalg.norm(center - e) for e in eye]
            if min(d) < 0.045:
                selected[m] = ("leftEye", "rightEye")[int(np.argmin(d))]
    assert len(selected) == 3, (id, selected, ranges)
    vert = []
    uv = []
    faces = []
    groups = {}
    keys = {}

    def index(p, tex):
        a = tuple(map(float, np.round(p, 6)))
        b = tuple(map(float, np.round(tex, 6)))
        key = (a, b)
        if key not in keys:
            keys[key] = len(vert)
            vert.append(a)
            uv.append(b)
        return keys[key]

    def level(p):
        # A short tapered neck below the chin. Preserve the jaw line, ears, scalp and back of the head.
        return float(p[1] - (chin[1] - 0.014 + max(0, -p[2]) * 0.16))

    for m, group in selected.items():
        start = len(faces)
        local = tris[mats == m]
        positions = v[local]
        center = (
            np.array([0, 0.015, 0])
            if group == "skin"
            else eye[0 if group == "leftEye" else 1]
        )
        centroids = positions.mean(axis=1)
        s = np.cross(
            positions[:, 1] - positions[:, 0], positions[:, 2] - positions[:, 0]
        )
        surf = np.einsum("ij,ij->i", s, centroids - center)
        test = surf[centroids[:, 1] > chin[1] + 0.025] if group == "skin" else surf
        reverse = np.median(test) < 0
        for t in np.flatnonzero(mats == m):
            if source["uvs"][int(t)] is None:
                raise ValueError("Missing UVs " + id)
            triangle = [(v[i], vec(z)) for i, z in zip(tris[t], source["uvs"][int(t)])]
            clipped = []
            for a, b in zip(triangle, triangle[1:] + triangle[:1]):
                da, db = level(a[0]), level(b[0])
                if da >= 0:
                    clipped.append(a)
                if (da >= 0) != (db >= 0):
                    fraction = da / (da - db)
                    clipped.append(tuple(x + fraction * (y - x) for x, y in zip(a, b)))
            for k in range(1, len(clipped) - 1):
                tri = [index(*p) for p in (clipped[0], clipped[k], clipped[k + 1])]
                if len(set(tri)) == 3:
                    faces.append(tri[::-1] if reverse else tri)
        groups[group] = [start, len(faces) - start]
    assert all(n >= 12 for _, n in groups.values()), groups
    body = {
        "vertices": vert,
        "faces": faces,
        "uvs": uv,
        "groups": groups,
        "lod": source["lod"],
    }
    temp = out / (id + ".part")
    temp.write_text(json.dumps(body, separators=(",", ":")))
    temp.replace(out / (id + ".json"))
    print(id, len(vert), len(faces), groups, flush=True)


def projected(P, xyz):
    clip = xyz @ P[:, :3].T + P[:, 3]
    return clip[:, :2] / clip[:, 2:3], clip[:, 2]


def extent(pixel):
    return np.r_[np.quantile(pixel, 0.004, axis=0), np.quantile(pixel, 0.996, axis=0)]


def pack_groom(id, ROOT, RAW, OUT, atlas, styles):
    style = styles[id]
    raw = read(RAW / (style + ".json"))
    target = OUT / id
    target.mkdir(exist_ok=True)
    baked = next((key for key in raw["extras"] if key.endswith("_baked")), None)
    if baked:
        with Image.open(RAW / (baked + ".tga")) as tex:
            assert "A" in tex.getbands(), baked
            tex.resize((1024, 1024), Image.Resampling.LANCZOS).save(
                target / "scalp.png"
            )
    if not raw["groups"]:
        if not baked:
            raise ValueError("Missing baked scalp " + id)
        (target / "hair.json").write_text(
            json.dumps(
                {
                    "type": "scalp",
                    "style": style,
                    "texture": "scalp.png",
                    "coverageChannel": "alpha",
                }
            )
        )
        print(id, "baked scalp", flush=True)
        return
    legacy = ROOT / "mesh-legacy-high" / (id + ".json")
    rawskin = read(legacy if legacy.is_file() else ROOT / "mesh-lod3" / (id + ".json"))
    joints = rawskin["joints"]
    get = lambda name: np.asarray(joints["FACIAL_" + name])
    ear = (get("L_Ear") + get("R_Ear")) / 2
    x = norm(get("L_Ear") - get("R_Ear"))
    z = (get("L_Eye") + get("R_Eye")) / 2 - ear
    z = norm(z - x * np.dot(z, x))
    y = norm(np.cross(x, z))
    if y[2] < 0:
        y = -y
    axes = np.array([x, y, z])
    all_raw = np.concatenate([np.asarray(g["mesh"]["vertices"]) for g in raw["groups"]])
    card_ref = np.array([0.0, 1.3, np.quantile(all_raw[:, 2], 0.997) - 13.0])
    # Source meshes are in the compatible template body's centimeter coordinates.
    groups = []
    sample = []
    rng = np.random.default_rng(10)
    for g in raw["groups"]:
        if "LAYOUT2" not in g["layout"] or not g["textures"][1]:
            raise ValueError("Unexpected card layout " + id)
        texture = Image.open(RAW / (g["textures"][1] + ".tga")).getchannel("R")
        coverage = texture.resize((1024, 1024), Image.Resampling.LANCZOS)
        texname = "coverage-" + str(g["group"]) + ".png"
        coverage.save(target / texname)
        mesh = g["mesh"]
        vs = (np.array(mesh["vertices"]) - card_ref) @ axes.T / 100
        face = np.asarray(mesh["faces"])
        uv = np.asarray(mesh["uvs"])
        pos = vs[face]
        area = np.linalg.norm(
            np.cross(pos[:, 1] - pos[:, 0], pos[:, 2] - pos[:, 0]), axis=1
        )
        chosen = rng.choice(len(face), 20000, replace=True, p=area / area.sum())
        bary = rng.random((len(chosen), 2))
        m = bary.sum(axis=1) > 1
        bary[m] = 1 - bary[m]
        weights = np.column_stack((bary, 1 - bary.sum(axis=1)))[:, :, None]
        pts = (pos[chosen] * weights).sum(axis=1)
        uvs = (uv[chosen] * weights).sum(axis=1) % 1
        ids = np.rint(uvs * 1023).astype(int)
        good = np.asarray(coverage)[ids[:, 1], ids[:, 0]] > 55
        sample.extend(pts[good])
        groups.append((vs, face, uv, texname))
    sample = np.asarray(sample)
    count = min(3600, len(sample))
    sample = sample[rng.choice(len(sample), count, replace=False)]
    views = []
    for view in atlas[id]["views"]:
        cam = view["source"]
        if cam.get("projectionType") != "native":
            continue
        mask = np.asarray(
            Image.open(
                ROOT
                / "native-grooms"
                / id
                / (cam["camera"] + "-" + cam["role"] + ".png")
            ).convert("L")
        )
        y, x = np.where(mask > 50)
        if len(y) < 20:
            continue
        # Keep the upper and side contours. A long haircut can disappear behind the gi at its bottom.
        crop_line = None
        pixels = np.column_stack((x, y))
        if style == "Hair_L_StraightBangs":
            # Long strands lie on the neutral athlete's shoulders, while the real cards are
            # in their unconstrained rest pose. Register the cap, preserving the original lengths.
            crop_line = view["skull"][1] + 0.12 * view["skull"][3]
            pixels = pixels[pixels[:, 1] <= crop_line]
        views.append(
            (
                np.asarray(cam["projection"]),
                extent(pixels),
                view["skull"][2],
                crop_line,
            )
        )
    assert len(views) >= 3

    def residual(params):
        t = params[:3]
        scale = params[3:]
        pts = sample * scale + t
        e = []
        for P, bounds, width, crop_line in views:
            xy, _d = projected(P, pts)
            if crop_line is not None:
                top_points = xy[xy[:, 1] <= crop_line]
                xy = top_points if len(top_points) > 10 else xy
            diff = (extent(xy) - bounds) / width
            e.extend(diff * np.array([1.2, 1.6, 1.2, 0.28]))
        # The fitting is a small rigid translation and moderate fit to the specific scalp.
        return np.r_[e, (scale - 1) * 0.18]

    fit = least_squares(
        residual,
        np.array([0, 0, 0, 1, 1, 1.0]),
        bounds=(
            [-0.045, -0.09, -0.065, 0.72, 0.70, 0.70],
            [0.045, 0.09, 0.065, 1.35, 1.35, 1.35],
        ),
        diff_step=0.0005,
        max_nfev=60,
        x_scale=[0.02, 0.03, 0.025, 1, 1, 1],
    )
    t = fit.x[:3]
    sc = fit.x[3:]
    vv = []
    coords = []
    triangles = []
    sections = []
    for verts, f, uv, texname in groups:
        verts = verts * sc + t
        lookup = {}
        start = len(triangles)
        for tri, tex in zip(f, uv):
            entry = []
            for vertex, uvp in zip(tri, tex):
                uvp = tuple(np.round(uvp, 6))
                k = (int(vertex), uvp)
                if k not in lookup:
                    lookup[k] = len(vv)
                    vv.append(np.round(verts[vertex], 6).tolist())
                    coords.append(uvp)
                entry.append(lookup[k])
            triangles.append(entry)
        sections.append(
            {"first": start, "count": len(triangles) - start, "coverage": texname}
        )
    result = {
        "type": "cards",
        "style": style,
        "lod": 2,
        "vertices": vv,
        "faces": triangles,
        "uvs": coords,
        "sections": sections,
        "fit": {
            "translation": t.tolist(),
            "scale": sc.tolist(),
            "maxBoundaryFraction": float(abs(residual(fit.x)[:-3]).max()),
        },
    }
    if baked:
        result.update(scalpTexture="scalp.png", scalpCoverageChannel="alpha")
    dest = target / "hair.json"
    temp = dest.with_suffix(".part")
    temp.write_text(json.dumps(result, separators=(",", ":")))
    temp.replace(dest)
    print(
        id,
        len(triangles),
        len(sections),
        result["fit"]["maxBoundaryFraction"],
        flush=True,
    )


def add_groom_tint(id, repo, stage, views):
    # Card Compact's optional color slot is empty on these native styles. Retain the
    # donor's measured groom color and highlights as sRGB bytes for the renderer.
    values = []
    for view in views:
        cam = view["source"]
        name = (
            "portrait"
            if cam["camera"] == "portrait"
            else cam["camera"] + "-" + cam["role"]
        )
        mask = np.asarray(
            Image.open(stage / "native-grooms" / id / (name + ".png")).convert("L")
        )
        color = np.asarray(
            Image.open(repo / "public" / view["url"].lstrip("/")).convert("RGB")
        )
        take = color[mask > 170]
        if len(take) > 0:
            values.append(take)
    pixels = np.vstack(values)
    luma = pixels @ np.array([0.21, 0.72, 0.07])
    shades = {}
    for name, q in [("shadow", 20), ("base", 55), ("highlight", 82)]:
        lo, hi = np.percentile(luma, [q - 4, q + 4])
        shades[name] = (
            np.rint(np.median(pixels[(luma >= lo) & (luma <= hi)], axis=0))
            .astype(int)
            .tolist()
        )
    path = stage / "native-hair" / id / "hair.json"
    result = read(path)
    result["groomSrgb"] = shades
    temp = path.with_suffix(".part")
    temp.write_text(json.dumps(result, separators=(",", ":")))
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staging", type=Path)
    parser.add_argument("--faces", nargs="+")
    args = parser.parse_args()
    root = args.staging
    repo = Path(__file__).resolve().parents[1]
    atlas = read(repo / "src/unreal/athleteFaceAngles.json")["faces"]
    styles = read(root / "groom-raw/styles.json")
    head_dir = root / "native-heads"
    head_dir.mkdir(exist_ok=True)
    hair_dir = root / "native-hair"
    hair_dir.mkdir(exist_ok=True)
    for id in args.faces or list(atlas):
        high = root / "mesh-legacy-high" / (id + ".json")
        source = high if high.is_file() else root / "mesh-lod3" / (id + ".json")
        pack_head(id, source, head_dir)
        pack_groom(id, root, root / "groom-raw", hair_dir, atlas, styles)
        add_groom_tint(id, repo, root, atlas[id]["views"])
        persistent = root / "native-skin" / (id + ".tga")
        if persistent.is_file():
            with Image.open(persistent) as image:
                image.convert("RGB").resize(
                    (1024, 1024), Image.Resampling.LANCZOS
                ).save(persistent.with_suffix(".png"))
        with Image.open(root / "native-skin" / (id + ".png")) as image:
            assert (
                image.size == (1024, 1024)
                and np.asarray(image.convert("RGB")).std() > 12
            )
        eyes_dir = root / "native-eyes"
        eye_file = eyes_dir / (id + ".json")
        if eye_file.is_file():
            for side in read(eye_file).values():
                for name in side["textures"].values():
                    if not name:
                        continue
                    with Image.open(eyes_dir / (name + ".tga")) as image:
                        image.thumbnail((512, 512), Image.Resampling.LANCZOS)
                        image.save(eyes_dir / (name + ".png"))


if __name__ == "__main__":
    main()
