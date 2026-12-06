"""Register fast-moving hands and sleeve edges to exact native skinned surfaces."""

from pathlib import Path
import hashlib
import json
import math

import cv2 as cv
import numpy as np
from PIL import Image
from scipy import ndimage

from build_stance_motion import load_source, native_image
from stance_wardrobe_geometry import deform, mesh, project

ROLES = ("Attacker", "Defender")
ARM = ("hand_", "lowerarm_", "pinky_", "ring_", "middle_", "index_", "thumb_")
GRID = (433, 289)


def read(path):
    return json.loads(path.read_bytes())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def surfaces(source, skeleton, assets):
    movie = read(source / "report.json")
    bones = read(skeleton / "report.json")
    assert read(skeleton / "job-result.json")["ok"] and len(bones["captures"]) == len(movie["captures"])
    assert movie["spec"]["sequence"] == bones["spec"]["sequence"]
    rig = movie["spec"]["cameras"][movie["spec"]["camera"]]
    camera = movie["spec"]["camera"]
    fov = movie["spec"]["cameraFov"]
    vertices, triangles = [], []
    mesh_parts = []
    for role in ROLES:
        for asset in assets[role]:
            _, tri, _, names, _, joints, weights = asset[:7]
            arm = np.array([n.startswith(ARM) for n in names])
            # Include the cuffs as well as bare fingers. This sets the
            # proper occlusion at the changing wrist and sleeve boundary.
            selected = tri[(arm[joints] * weights).sum(axis=1)[tri].max(axis=1) > 0.08]
            ids, indices = np.unique(selected.ravel(), return_inverse=True)
            triangles.append(indices.reshape(-1, 3) + sum(len(part[-1]) for part in mesh_parts))
            mesh_parts.append((role, asset, ids))
    files = []
    frames = {row["frame"]: row for row in movie["captures"] if row["camera"] == camera}
    geometry = {row["frame"]: row for row in bones["captures"] if row["camera"] == camera}
    assert sorted(frames) == list(range(len(frames))) and frames.keys() == geometry.keys()
    for frame in sorted(frames):
        expected, captured = frames[frame], geometry[frame]
        assert captured["frame"] == frame and captured["camera"] == camera
        for role in ROLES:
            assert (
                captured["state"]["roles"][role]["allBonesSha256"]
                == expected["state"]["roles"][role]["allBonesSha256"]
            ), f"Native skeleton differs at frame {frame}"
        path = skeleton / f"bones-{camera}-{frame}.json"
        pose = read(path)
        files.append(sha(path.read_bytes()))
        xyz = np.concatenate([deform(asset, pose[role])[ids] for role, asset, ids in mesh_parts])
        xy, z = project(xyz, rig, fov, [0, 0, 2560, 1440], (1280, 720))
        vertices.append(np.column_stack([xy, z]).astype(np.float32))
    return np.concatenate(triangles), vertices, files


def raster(positions, triangles, width, height):
    # Perspective-correct triangle coverage. Retain its id and barycentric
    # weights so the same physical piece of skin maps between two poses.
    tri = positions[triangles]
    lower = np.maximum(0, np.ceil(tri[:, :, :2].min(axis=1)).astype(int))
    upper = np.minimum([width - 1, height - 1], np.floor(tri[:, :, :2].max(axis=1)).astype(int))
    sizes = upper - lower + 1
    useful = np.where((sizes[:, 0] > 0) & (sizes[:, 1] > 0) & (np.min(tri[:, :, 2], axis=1) > 0))[0]
    packed = np.full(width * height, np.iinfo(np.uint64).max, np.uint64)
    for group in np.array_split(useful, max(1, math.ceil(len(useful) / 256))):
        if not len(group):
            continue
        yy, xx = np.mgrid[: sizes[group, 1].max(), : sizes[group, 0].max()]
        x = lower[group, 0, None, None] + xx
        y = lower[group, 1, None, None] + yy
        a, b, c = tri[group, 0], tri[group, 1], tri[group, 2]
        xb = (b[:, 0] - a[:, 0])[:, None, None]
        yb = (b[:, 1] - a[:, 1])[:, None, None]
        xc = (c[:, 0] - a[:, 0])[:, None, None]
        yc = (c[:, 1] - a[:, 1])[:, None, None]
        px = x - a[:, 0, None, None]
        py = y - a[:, 1, None, None]
        area = xb * yc - yb * xc
        safe = np.where(np.abs(area) > 0.00001, area, 1)
        v = (px * yc - py * xc) / safe
        u = (py * xb - px * yb) / safe
        w = 1 - v - u
        ok = (
            (xx < sizes[group, 0, None, None])
            & (yy < sizes[group, 1, None, None])
            & (np.abs(area) > 0.00001)
            & (u >= 0)
            & (v >= 0)
            & (w >= 0)
        )
        f, iy, ix = np.where(ok)
        if not len(f):
            continue
        ix3 = (f, iy, ix)
        depth = 1 / (w[ix3] / a[f, 2] + v[ix3] / b[f, 2] + u[ix3] / c[f, 2])
        at = y[ix3] * width + x[ix3]
        value = (np.rint(depth * 10000).astype(np.uint64) << 32) | group[f].astype(np.uint64)
        np.minimum.at(packed, at, value)
    at = np.where(packed != np.iinfo(np.uint64).max)[0]
    y, x = np.divmod(at, width)
    triangle = (packed[at] & np.uint64(0xFFFFFFFF)).astype(int)
    corners = tri[triangle]
    a, b, c = corners[:, 0], corners[:, 1], corners[:, 2]
    xb = b[:, 0] - a[:, 0]
    yb = b[:, 1] - a[:, 1]
    xc = c[:, 0] - a[:, 0]
    yc = c[:, 1] - a[:, 1]
    px = x - a[:, 0]
    py = y - a[:, 1]
    area = xb * yc - yb * xc
    v = (px * yc - py * xc) / area
    u = (py * xb - px * yb) / area
    weights = np.column_stack([1 - v - u, v, u]) / corners[:, :, 2]
    weights /= weights.sum(axis=1)[:, None]
    return (y, x), triangle, weights


def remap(image, coord):
    return cv.remap(
        image,
        np.ascontiguousarray(coord, dtype=np.float32),
        None,
        cv.INTER_LINEAR,
        borderMode=cv.BORDER_REPLICATE,
    )


def solve_hand_field(source, current, source_vertices, target_vertices, triangles, optical, points):
    # The photographed pose decides visibility. Use the projected triangle
    # only where its actual source colour is credible in this frame.
    y0, x0, ph, pw = points
    at, tri, weights = raster(target_vertices - [x0, y0, 0], triangles, pw, ph)
    yy, xx = np.mgrid[y0 : y0 + ph, x0 : x0 + pw].astype(np.float32)
    xy = np.dstack([xx, yy])
    source_tri = source_vertices[triangles[tri]]
    z = (source_tri[:, :, 2] * weights).sum(axis=1)
    q = (source_tri[:, :, :2] * source_tri[:, :, 2, None] * weights[:, :, None]).sum(axis=1) / z[:, None]
    projected = np.zeros((ph, pw, 2), np.float32)
    projected[at] = q - xy[at]
    covered = np.zeros((ph, pw), bool)
    covered[at] = True
    distance, idx = ndimage.distance_transform_edt(~covered, return_indices=True)
    physical = xy + projected[idx[0], idx[1]]
    use = distance < 8
    reference = current[y0 : y0 + ph, x0 : x0 + pw]
    original = xy + optical
    actual = reference.astype(np.float32)

    def cost(coords):
        err = np.mean(np.abs(remap(source, coords).astype(np.float32) - actual), axis=2)
        return 0.62 * cv.GaussianBlur(err, (0, 0), 1.25) + 0.38 * cv.GaussianBlur(err, (0, 0), 3.0)

    best = original.copy()
    best_cost = cost(original)

    def consider(candidate, allow, penalty):
        error = cost(candidate) + penalty
        improve = allow & (error < best_cost)
        best[improve] = candidate[improve]
        best_cost[improve] = error[improve]

    consider(physical, use, 0.6)
    # For newly exposed skin or sleeve edges the exact surface can have been
    # behind another object at the selected pose. Check nearby visible texels
    # from that same hand, without carrying a dark cutout into the wrist.
    for dx, dy in (
        (0, -3),
        (0, 3),
        (-3, 0),
        (3, 0),
        (-3, -3),
        (3, -3),
        (-3, 3),
        (3, 3),
        (0, 6),
        (0, -6),
        (6, 0),
        (-6, 0),
    ):
        consider(physical + [dx, dy], use, 1 + 0.08 * (abs(dx) + abs(dy)))
    # A moving hand can expose the fixed wall. Match genuine empty source
    # pixels so the old wrist cannot persist on the wall in the new pose.
    clear = np.max(source, axis=2) < 9
    empty = np.max(reference, axis=2) < 12
    if empty.any():
        bx = max(0, x0 - 90)
        by = max(0, y0 - 90)
        xr = min(1280, x0 + pw + 90)
        yr = min(720, y0 + ph + 90)
        empty_src = clear[by:yr, bx:xr]
        if empty_src.any():
            _, nearest = ndimage.distance_transform_edt(~empty_src, return_indices=True)
            op = np.rint(original).astype(int)
            py = np.clip(op[:, :, 1] - by, 0, yr - by - 1)
            px = np.clip(op[:, :, 0] - bx, 0, xr - bx - 1)
            room = np.stack([nearest[1, py, px] + bx, nearest[0, py, px] + by], axis=2).astype(np.float32)
            consider(room, empty, 1.3)
    # The reference photographed both actors in distinct wardrobe colours.
    # Leave unseen or differently lit surfaces to the optical estimate.
    return (best - xy).astype(np.float32)


def refine(shot, source_dir, skeleton_dir, asset_paths, input_atlases, out):
    cv.setNumThreads(3)
    assert shot["moveId"] in {"match_greeting", "stance_capoeira"}
    data = shot["motion"]
    native = load_source(source_dir)
    n = len(native)
    assert len(native) == shot["frames"]
    body = mesh(asset_paths["body"])
    assets = {role: [body, mesh(*asset_paths[role])] for role in ROLES}
    tri, vertices, hashes = surfaces(source_dir, skeleton_dir, assets)
    pixels = [native_image(native[i]) for i in range(n)]
    initial = input_atlases / Path(data["atlas"]).name
    assert sha(initial.read_bytes()) == shot["verification"]["atlasSha256"]
    image = np.asarray(Image.open(initial))
    gw, gh = GRID
    old_w, old_h = data["gridWidth"], data["gridHeight"]
    cols = data["columns"]
    x, y, w, h = np.asarray(shot["crop"], dtype=np.float32) / 2
    factor = float(shot["width"] / w)
    gx, gy = np.meshgrid(
        np.linspace(x - 0.5, x + w - 0.5, gw, dtype="float32"),
        np.linspace(y - 0.5, y + h - 0.5, gh, dtype="float32"),
    )
    source_for = np.zeros(n, int)
    for key in shot["keys"]:
        source_for[key["startFrame"] :] = key["sourceFrame"]
    fields = []
    for i, src in enumerate(source_for):
        initial_field = (
            (
                image[
                    (i // cols) * old_h : (i // cols + 1) * old_h,
                    (i % cols) * old_w : (i % cols + 1) * old_w,
                    :2,
                ].astype(np.float32)
                - 128
            )
            * data["scale"]
            / factor
        )
        field = cv.remap(
            initial_field, (gx - x + 0.5) / w * (old_w - 1), (gy - y + 0.5) / h * (old_h - 1), cv.INTER_LINEAR
        )
        if i != src:
            targets = np.array([native[i][2][role]["hand_" + side] for role in ROLES for side in ("l", "r")])
            lower = np.maximum(0, np.floor(targets.min(axis=0) - 56).astype(int))
            upper = np.minimum([1280, 720], np.ceil(targets.max(axis=0) + 56).astype(int))
            x0, y0 = map(int, lower)
            pw, ph = map(int, upper - lower)
            yy, xx = np.mgrid[y0 : y0 + ph, x0 : x0 + pw].astype(np.float32)
            baseline = cv.remap(
                initial_field,
                (xx - x + 0.5) / w * (old_w - 1),
                (yy - y + 0.5) / h * (old_h - 1),
                cv.INTER_LINEAR,
            )
            measured = solve_hand_field(
                pixels[src], pixels[i], vertices[src], vertices[i], tri, baseline, (y0, x0, ph, pw)
            )
            # Use a smooth influence away from each wrist. This leaves the
            # actual head, lower body, floor and garment movement untouched.
            weight = np.zeros((ph, pw), np.float32)
            for tx, ty in targets:
                weight = np.maximum(weight, np.clip((55 - np.hypot(xx - tx, yy - ty)) / 10, 0, 1))
            delta = (measured - baseline) * weight[:, :, None]
            field += cv.remap(delta, gx - x0, gy - y0, cv.INTER_LINEAR)
        fields.append(field * factor)
    bound = max(float(np.abs(f).max()) for f in fields)
    precision = max(1 / 32, math.ceil(32 * bound / 126) / 32)
    atlas = np.zeros((math.ceil(n / cols) * gh, cols * gw, 3), np.uint8)
    atlas[:, :, :2] = 128
    for i, field in enumerate(fields):
        atlas[(i // cols) * gh : (i // cols + 1) * gh, (i % cols) * gw : (i % cols + 1) * gw, :2] = np.clip(
            np.rint(field / precision) + 128, 0, 255
        ).astype(np.uint8)
    out.mkdir(parents=True, exist_ok=True)
    path = out / (shot["moveId"].replace("_","-") + "-skeletal-hand-field.png")
    Image.fromarray(atlas).save(path, optimize=True)
    return path, precision, bound, hashes


def native_measurements(shot, native, atlas):
    """Compare the decoded published map to the native photograph at every wrist."""
    g = shot["motion"]
    width, height = g["gridWidth"], g["gridHeight"]
    columns = g["columns"]
    crop = np.asarray(shot["crop"], dtype=np.float32) / 2
    scale = shot["width"] / float(crop[2])
    starts = {key["startFrame"]: key["sourceFrame"] for key in shot["keys"]}
    n = shot["frames"]
    wrist_errors, samples = [], []
    central_frames = {n // 6, n // 3, n // 2, 2 * n // 3, 5 * n // 6, n - 1}
    for i in range(n):
        if i in starts:
            source = starts[i]
        if i == source:
            continue
        source_rgb = native_image(native[source])
        actual = native_image(native[i])
        field = (
            (
                atlas[
                    (i // columns) * height : (i // columns + 1) * height,
                    (i % columns) * width : (i % columns + 1) * width,
                    :2,
                ].astype(np.float32)
                - 128
            )
            * g["scale"]
            / scale
        )

        def reconstruct(yy, xx):
            mx = (xx - crop[0] + 0.5) / crop[2] * (width - 1)
            my = (yy - crop[1] + 0.5) / crop[3] * (height - 1)
            local = cv.remap(field, mx, my, cv.INTER_LINEAR)
            return cv.remap(source_rgb, xx + local[:, :, 0], yy + local[:, :, 1], cv.INTER_LINEAR)

        hand_errors = []
        for role in ROLES:
            for side in ("l", "r"):
                x, y = np.rint(native[i][2][role]["hand_" + side]).astype(int)
                yy, xx = np.mgrid[y - 31 : y + 31, x - 31 : x + 31].astype(np.float32)
                target = actual[y - 31 : y + 31, x - 31 : x + 31]
                hand_errors.append(float(np.abs(reconstruct(yy, xx).astype(np.int16) - target).mean()))
        wrist_errors.append(max(hand_errors))
        if i in central_frames:
            x, y, w, h = np.rint(crop).astype(int)
            yy, xx = np.mgrid[y : y + h, x : x + w].astype(np.float32)
            target = cv.cvtColor(actual[y : y + h, x : x + w], cv.COLOR_BGR2GRAY).astype(float)
            original = cv.cvtColor(source_rgb[y : y + h, x : x + w], cv.COLOR_BGR2GRAY).astype(float)
            warped = cv.cvtColor(reconstruct(yy, xx), cv.COLOR_BGR2GRAY).astype(float)
            active = np.abs(target - original) >= 8
            samples.append(
                {
                    "frame": i,
                    "changingPixels": int(active.sum()),
                    "frozenMAE": round(float(np.abs(original - target)[active].mean()), 3),
                    "warpedMAE": round(float(np.abs(warped - target)[active].mean()), 3),
                }
            )
    return samples, {
        "measuredFrames": len(wrist_errors),
        "mean": round(float(np.mean(wrist_errors)), 3),
        "p95": round(float(np.percentile(wrist_errors, 95)), 3),
        "maximum": round(max(wrist_errors), 3),
    }


def publish(args):
    shot = read(args.motion)
    assets = {
        "body": args.body,
        "Attacker": (args.lead_mesh, args.lead_fit),
        "Defender": (args.other_mesh, args.other_fit),
    }
    initial = args.atlases / Path(shot["motion"]["atlas"]).name
    native = load_source(args.movie)
    _, initial_error = native_measurements(shot, native, np.asarray(Image.open(initial)))
    path, precision, bound, hashes = refine(shot, args.movie, args.skeleton, assets, args.atlases, args.out)
    digest = sha(path.read_bytes())
    name = (
        "-".join([shot["moveId"].replace("_", "-"), shot["performerSide"], shot["camera"], digest[:12]])
        + ".png"
    )
    final = args.out / name
    path.replace(final)
    proof = shot["verification"]
    input_digest = proof["atlasSha256"]
    shot["motion"].update(
        atlas="/assets/stance-motion/" + name, gridWidth=GRID[0], gridHeight=GRID[1], scale=precision
    )
    proof["atlasSha256"] = digest
    proof["maxOffsetPixels"] = round(bound, 3)
    proof["frameErrors"], corrected = native_measurements(shot, native, np.asarray(Image.open(final)))
    assert corrected["p95"] < initial_error["p95"] and corrected["maximum"] < initial_error["maximum"]
    evidence = {
        "skeletonResultSha256": sha((args.skeleton / "job-result.json").read_bytes()),
        "skeletonReportSha256": sha((args.skeleton / "report.json").read_bytes()),
        "poseTransformFilesSha256": sha("".join(hashes).encode("ascii")),
        "movieBodyFaceAndOutfitComparisons": len(hashes) * len(ROLES) * 3,
        "inputAtlasSha256": input_digest,
        "meshAndFitSha256": {
            name: sha(getattr(args, name).read_bytes())
            for name in ("body", "lead_mesh", "lead_fit", "other_mesh", "other_fit")
        },
        "worstWristPatchMAE": {"optical": initial_error, "skeletal": corrected},
    }
    proof["skeletalHands"] = evidence
    args.report.parent.mkdir(parents=True, exist_ok=True)
    pending = args.report.with_suffix(".pending")
    pending.write_text(json.dumps(shot, indent=2) + "\n", encoding="utf-8")
    pending.replace(args.report)
    print(final.name, evidence["worstWristPatchMAE"], flush=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("motion", type=Path, help="Optical motion report for the original native frames")
    parser.add_argument("movie", type=Path, help="Verified native movie render")
    parser.add_argument("skeleton", type=Path, help="Frame-matched read_stance_motion_geometry.py output")
    for name in ("body", "lead-mesh", "lead-fit", "other-mesh", "other-fit", "atlases", "out", "report"):
        parser.add_argument("--" + name, type=Path, required=True)
    publish(parser.parse_args())
