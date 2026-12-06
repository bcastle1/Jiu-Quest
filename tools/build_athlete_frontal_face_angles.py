"""Add genuine Fighter Creator front views to the angle atlas using its existing native, pinned captures.

Run after build_athlete_face_angles.mjs. Arguments are the ClaudeLook directory and checked face parser ONNX.
"""

import argparse
import hashlib
import json
from pathlib import Path

import build_athlete_hair_sprites as hair
import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "src/unreal/athleteFaceAngles.json"


def centroid(probability):
    weights = np.maximum(probability - 0.30, 0)
    if weights.sum() < 1:
        return None
    y, x = np.indices(weights.shape)
    return [
        float((x * weights).sum() / weights.sum()),
        float((y * weights).sum() / weights.sum()),
    ]


def frontal(session, white, black, scalp):
    rgb = white.astype("float32") / 255.0
    normalized = (rgb - np.float32([0.485, 0.456, 0.406])) / np.float32(
        [0.229, 0.224, 0.225]
    )
    logits = session.run(
        ["logits"], {"pixel_values": normalized.transpose(2, 0, 1)[None]}
    )[0][0]
    probs = np.exp(logits - logits.max(axis=0))
    probs /= probs.sum(axis=0)

    def at_full(pm):
        return cv2.resize(pm, (512, 512), interpolation=cv2.INTER_CUBIC).clip(0, 1)

    head = at_full(probs[1:14].sum(axis=0))
    grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    alpha = np.clip((hair.guided(grey, head, 4, 0.0005) - 0.11) / 0.77, 0, 1)
    # The native studio is exactly black. Exclude only black pixels accessible from the
    # outside, so genuinely dark parts inside a hairstyle remain opaque.
    native_fg = (np.maximum(white, black).max(axis=2) > 2).astype("uint8") * 255
    flooded = native_fg.copy()
    cv2.floodFill(flooded, None, (0, 0), 255)
    silhouette = np.maximum(native_fg, 255 - flooded)
    edge = cv2.GaussianBlur(silhouette.astype("float32") / 255, (3, 3), 0.55)
    support = cv2.distanceTransform((alpha > 0.28).astype("uint8"), cv2.DIST_L2, 5)
    alpha *= np.maximum(edge, np.clip(support / 6, 0, 1))
    # Native white and black passes share the head and hair. Exclude any jacket a semantic boundary picked up.
    cloth = (white.astype("float32") - black.astype("float32")).min(axis=2)
    alpha *= np.clip((40 - cloth) / 24, 0, 1)
    foreground = alpha > 0.08
    count, indexes, stats, _ = cv2.connectedComponentsWithStats(
        foreground.astype("uint8")
    )
    largest = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    kept = indexes == largest
    neighbourhood = cv2.dilate(kept.astype("uint8"), np.ones((11, 11), "uint8")).astype(
        bool
    )
    for label in range(1, count):
        component = indexes == label
        if stats[label, cv2.CC_STAT_AREA] >= 7 and (component & neighbourhood).any():
            kept |= component
    alpha *= cv2.dilate(kept.astype("uint8"), np.ones((3, 3), "uint8"))
    alpha = (alpha * 255 + 0.5).astype("uint8")
    y, x = np.where(alpha > 5)
    x0, y0, x1, y1 = (
        max(0, int(x.min()) - 1),
        max(0, int(y.min()) - 1),
        min(512, int(x.max()) + 2),
        min(512, int(y.max()) + 2),
    )
    eye_points = [centroid(at_full(probs[i])) for i in (4, 5)]
    eye = np.mean(eye_points, axis=0)
    mouth = centroid(at_full(probs[10:13].sum(axis=0)))
    # The segmentation distinguishes under-chin skin from the neck. Measure the bottom across central chin columns.
    yy, xx = np.indices((512, 512))
    center = mouth[0]
    chin_rows = np.where(
        (abs(xx - center) < 10)
        & (yy > mouth[1])
        & (head > 0.62)
        & (at_full(probs[13]) < 0.5)
    )[0]
    chin = [center, float(np.percentile(chin_rows, 98))]
    groom_probability = hair.guided(grey, at_full(probs[13]), 4, 0.0005)
    groom = np.clip((groom_probability - 0.12) / 0.75, 0, 1)
    # Fade any exposed throat into the destination collar below the jaw, but retain long strands.
    jaw_fade = np.clip((chin[1] + 6 - yy) / 11, 0, 1)
    alpha = (alpha * np.maximum(jaw_fade, groom)).astype("uint8")
    groom = (groom * alpha).astype("uint8")
    brows = hair.guided(grey, at_full(probs[6:8].sum(axis=0)), 3, 0.00025)
    eye_probability = at_full(probs[4:6].sum(axis=0))
    brows = np.clip((brows - 0.12) / 0.75, 0, 1) * np.clip(
        (0.28 - eye_probability) / 0.18, 0, 1
    )
    brows = (brows * alpha).astype("uint8")
    scale = 512 / (hair.REGION[2] - hair.REGION[0])
    crown = (scalp["top"] - hair.REGION[1]) * scale
    skull_cx = (scalp["cx"] - hair.REGION[0]) * scale
    skull = [
        skull_cx - x0,
        (crown + chin[1]) / 2 - y0,
        scalp["width"] * scale,
        chin[1] - crown,
    ]
    assert skull[2] > 120 and skull[3] > 160 and skull[3] < 410
    # Convention is clockwise in decoded image coordinates.
    eyes_by_x = sorted(eye_points)
    delta = np.subtract(eyes_by_x[1], eyes_by_x[0])
    roll = np.degrees(np.arctan2(delta[1], delta[0]))
    img = Image.fromarray(np.dstack([white, alpha])[y0:y1, x0:x1], "RGBA")
    round2 = lambda a: [round(float(v), 2) for v in a]
    local = lambda p: round2(np.asarray(p) - [x0, y0])
    points = {
        "eyes": local(eye),
        "leftEye": local(eyes_by_x[1]),
        "rightEye": local(eyes_by_x[0]),
        "nose": local(centroid(at_full(probs[2]))),
        "chin": local(chin),
    }
    for label, index in (("lipUpper", 11), ("lipLower", 12)):
        detection = centroid(at_full(probs[index]))
        if detection is not None:
            points[label] = local(detection)
    for plane in (8, 9):
        ear = centroid(at_full(probs[plane]))
        if ear is not None:
            points["leftEar" if ear[0] > eye[0] else "rightEar"] = local(ear)
    return (
        img,
        Image.fromarray(groom[y0:y1, x0:x1]),
        Image.fromarray(brows[y0:y1, x0:x1]),
        {
            "yaw": 0,
            "roll": round(float(roll), 2),
            "size": list(img.size),
            "skull": round2(skull),
            "eyes": points["eyes"],
            "chin": points["chin"],
            "landmarks": points,
            "source": {"camera": "portrait", "box": [x0, y0, x1 - x0, y1 - y0]},
        },
    )


def fit_frontal_camera(view, spatial):
    # Calibrate a fitted front projection separately from the four native matrices.
    # The physical Creator camera and film crop establish the lens. Detected facial features fit the pose.
    pixels = view["landmarks"]
    names = [k for k in spatial if k in pixels]
    if len(names) < 6:
        return
    pts = np.float64([spatial[k] for k in names])
    pix = np.float64([pixels[k] for k in names])
    scale = (
        (512 / (hair.REGION[2] - hair.REGION[0]))
        * hair.FRAME[0]
        / (hair.CROP[2] - hair.CROP[0])
    )
    x0, y0, _, _ = view["source"]["box"]
    cx = (
        (1200 - hair.CROP[0]) * scale
        - hair.REGION[0] * 512 / (hair.REGION[2] - hair.REGION[0])
        - x0
    )
    cy = (
        (1500 - hair.CROP[1]) * scale
        - hair.REGION[1] * 512 / (hair.REGION[2] - hair.REGION[0])
        - y0
    )
    focal = scale * 1200 / np.tan(np.radians(15))
    K = np.array([[focal, 0, cx], [0, focal, cy], [0, 0, 1]], "float64")
    initial = np.array([[np.pi], [0], [0]], "float64")
    translation = np.array(
        [[0], [(np.median(pix[:, 1]) - cy) * 3.25 / focal], [3.25]], "float64"
    )
    ok, r, t = cv2.solvePnP(
        pts, pix, K, None, initial, translation, True, cv2.SOLVEPNP_ITERATIVE
    )
    if not ok:
        return
    R, _ = cv2.Rodrigues(r)
    P = K @ np.column_stack((R, t))
    tracks = (P @ np.column_stack((pts, np.ones(len(pts)))).T).T
    err = np.linalg.norm(tracks[:, :2] / tracks[:, 2:] - pix, axis=1)
    # Occluded ears or hair can move a parsed centroid. Keep generous residuals out of 3D carving.
    if (
        tracks[:, 2].min() > 0
        and np.median(err) < 0.045 * view["skull"][2]
        and max(err) < 0.14 * view["skull"][2]
        and R[2, 2] < -0.7
    ):
        view["source"].update(
            projection=np.round(P, 8).tolist(),
            projectionType="fit",
            fitErrorPx={
                "median": round(float(np.median(err)), 2),
                "max": round(float(max(err)), 2),
            },
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path)
    parser.add_argument("parser", type=Path)
    parser.add_argument("--groom-output", type=Path)
    args = parser.parse_args()
    assert hashlib.sha256(args.parser.read_bytes()).hexdigest() == hair.MODEL_HASH
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    engine = ort.InferenceSession(
        str(args.parser), options, providers=["CPUExecutionProvider"]
    )
    catalog = json.loads(
        (args.native / "out/roster-audit-20261205/faces.json").read_text()
    )["faces"]
    legacy = json.loads((args.native / "fc/pack/heads.json").read_text())["front"]
    atlas = json.loads(MANIFEST.read_text())
    scalps = json.loads((ROOT / "src/unreal/athleteScalps.json").read_text())
    for id, face in atlas["faces"].items():
        if id == "original":
            white, black = legacy["reference"]["white"], legacy["reference"]["black"]
        elif id == "dean":
            white = legacy["white"]["dean"]
            black = next(
                p
                for p in legacy["variants"]
                if p["face"] == "dean"
                and p["hair"] == "coil-buzz"
                and p["beard"] == "stubble"
                and p["hairColor"] == "black"
            )
        else:
            passes = catalog[id.capitalize()]["passes"]
            white, black = passes["white"], passes["black"]
        image, groom, brows, view = frontal(
            engine, hair.checked_crop(white), hair.checked_crop(black), scalps[id]
        )
        fit_frontal_camera(view, face.get("landmarks3d", {}))
        url = "/assets/unreal-athlete/face-angles/" + id + "/portrait.webp"
        image.save(ROOT / "public" / url[1:], "WEBP", quality=96, method=6, exact=True)
        if args.groom_output:
            (args.groom_output / id).mkdir(parents=True, exist_ok=True)
            groom.save(args.groom_output / id / "portrait.png")
            brows.save(args.groom_output / id / "brows.png")
        view["url"] = url
        face["views"] = [
            v for v in face["views"] if v["source"]["camera"] != "portrait"
        ] + [view]
        face["views"].sort(key=lambda v: v["yaw"])
    MANIFEST.write_text(
        json.dumps(atlas, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    print("Verified and added", len(atlas["faces"]), "native frontal views.")


if __name__ == "__main__":
    main()
