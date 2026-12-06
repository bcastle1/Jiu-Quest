"""Bake registered wardrobe and hand deltas from the published paired Maya films.

Requires OpenCV, NumPy and Pillow. The two synchronized colorway renders
identify the visible owner of each cloth or skin pixel at a crossing.
"""

import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from pack_film_face_atlases import allocate
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "public/assets/clip-face-tracks"
TRACKS = ROOT / "src/unreal/clipFaceTracks"
TAKES = ("fighter", "opponent")
BATCH = 12
SIZE = (1280, 720)


def ease(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def normalize(v):
    return v / max(1.0, np.linalg.norm(v))


def soft_mask(mask, radius=1):
    return cv2.GaussianBlur(mask.astype(np.float32), (radius * 2 + 1,) * 2, 0.7)


def sample(channel, mx, my):
    return cv2.remap(
        channel,
        np.asarray(mx, dtype=np.float32),
        np.asarray(my, dtype=np.float32),
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE,
    )


def body_field(points, color_difference, skin, upper):
    # Each field is evaluated in source camera pixels. A hidden hand can
    # contribute only where its own skin is visible in the paired captures.
    sign = 1 if upper else -1
    coords = np.array(list(points.values()))
    left, top = np.maximum(0, np.floor(coords.min(axis=0) - 75)).astype(int)
    right, bottom = np.minimum(SIZE, np.ceil(coords.max(axis=0) + 75)).astype(int)
    crop = np.s_[top:bottom, left:right]
    difference = color_difference[crop] * sign
    flesh = skin[crop]
    clothes = (difference > 13) & ~flesh
    other = ((difference < -12) & ~flesh) | ((difference > 7) & flesh)
    own_skin = (difference < -6) & flesh
    # The shared black belts do not exchange colors. Bridge only short gaps
    # bounded by the same garment so a belt follows the jacket carrying it.
    cloth = cv2.morphologyEx(
        clothes.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    )
    cloth = soft_mask((cloth > 0) & ~other & ~flesh)
    # Robustly include the original antialiased fingertip boundary; a few
    # chroma-subsampled dark pixels at the edge can have neither skin tone.
    small = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    solid = cv2.morphologyEx(own_skin.astype(np.uint8), cv2.MORPH_CLOSE, small)
    hand_mask = soft_mask(cv2.dilate(solid, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))), 2)
    protected_skin = soft_mask(cv2.erode(other.astype(np.uint8), small), 2)
    other = soft_mask(other)
    y, x = np.mgrid[top:bottom, left:right].astype(np.float32)
    lx, ly = x - left, y - top
    hip = (points["Hip_L"] + points["Hip_R"]) / 2
    shoulder = (points["Shoulder_L"] + points["Shoulder_R"]) / 2
    up = normalize(shoulder - hip)
    across = np.array([-up[1], up[0]])
    height = max(60.0, np.linalg.norm(shoulder - hip))
    # The side-on waist has depth even when the two hip joints project
    # onto one another. Keep the field close to the photographed garment.
    half = float(
        np.clip(abs(np.dot(points["Hip_L"] - points["Hip_R"], across)) * 0.64 + 20.0, 35.0, 76.0)
    )
    sideways = (x - hip[0]) * across[0] + (y - hip[1]) * across[1]
    along = ((x - hip[0]) * up[0] + (y - hip[1]) * up[1]) / height
    # A little fullness above the belt, followed by a gradual hem-to-thigh taper.
    widening = 0.066 * np.exp(-(((along - 0.32) / 0.31) ** 2)) - 0.050 * np.exp(
        -(((along + 0.08) / 0.23) ** 2)
    )
    offset = sideways * widening * (1 - ease((abs(sideways) / half - 0.87) / 0.50))
    dx = across[0] * offset
    dy = across[1] * offset
    remapped_cloth = sample(cloth, (lx - dx).astype("f"), (ly - dy).astype("f"))
    garment = np.maximum(cloth, remapped_cloth) * (1 - other)
    dx *= garment
    dy *= garment

    # Use the registered wrist as the pivot and all five distal landmarks
    # to bound the hand. The material masks protect faces, feet and the rival.
    wrist_edges = own_skin & (cv2.dilate(clothes.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0)
    hand_dx = np.zeros_like(x)
    hand_dy = np.zeros_like(y)
    hand_weights = np.zeros_like(x)
    hand_gate = np.zeros_like(x)
    for side in ("L", "R"):
        wrist = points["Wrist_" + side].copy()
        digits = np.array(
            [points[name + "Finger3_" + side] for name in ("Thumb", "Index", "Middle", "Ring", "Pinky")]
        )
        # The photographed hand may differ slightly from its deformation rig.
        # Register to the nearby skin/gi seam, giving distant fragments little weight.
        wx, wy = wrist
        roi = (abs(x - wx) < 24) & (abs(y - wy) < 24) & wrist_edges
        if np.any(roi):
            weights = np.exp(-((x[roi] - wx) ** 2 + (y[roi] - wy) ** 2) / (2 * 11.0**2))
            wrist += 0.8 * np.array(
                [np.average(x[roi] - wx, weights=weights), np.average(y[roi] - wy, weights=weights)]
            )
        axis = normalize(digits.mean(axis=0) - wrist)
        axis_len = max(19.0, np.max((digits - wrist) @ axis))
        side_len = max(16.0, np.max(np.abs((digits - wrist) @ [-axis[1], axis[0]])))
        u = (x - wrist[0]) * axis[0] + (y - wrist[1]) * axis[1]
        v = -(x - wrist[0]) * axis[1] + (y - wrist[1]) * axis[0]
        support = (
            ease((u + 10) / 12)
            * (1 - ease((u - axis_len - 6) / 20))
            * (1 - ease((abs(v) - side_len - 4) / 15))
        )
        local_dx = (wrist[0] - x) * 0.087
        local_dy = (wrist[1] - y) * 0.087
        fitted_skin = sample(hand_mask, lx - local_dx, ly - local_dy)
        # Scale the geometry before applying the ownership mask. Scaling the
        # displacement by a jagged material alpha folds the mapping back on
        # itself and leaves an outline at the old fingertip.
        confidence = np.maximum(hand_mask, fitted_skin) * (1 - protected_skin)
        hand_gate = np.maximum(hand_gate, support * confidence)
        hand_dx += support * local_dx
        hand_dy += support * local_dy
        hand_weights += support
    hand_dx /= np.maximum(1, hand_weights)
    hand_dy /= np.maximum(1, hand_weights)
    return (
        crop,
        (lx - dx).astype("f"),
        (ly - dy).astype("f"),
        (left, top),
        (lx - hand_dx).astype("f"),
        (ly - hand_dy).astype("f"),
        hand_gate[..., None],
    )


def tile(image, mask, origin):
    nonzero = cv2.findNonZero(mask.astype(np.uint8))
    if nonzero is None:
        return None
    left, top, w, h = cv2.boundingRect(nonzero)
    patch = image[top : top + h, left : left + w].copy()
    m = mask[top : top + h, left : left + w]
    patch[~m] = 0
    return patch, (origin[0] + left, origin[1] + top)


def fitted(frame, foreground, field):
    crop, mx, my, origin, hx, hy, gate = field
    raw = frame[crop]
    warped = sample(raw, mx, my)
    hand = sample(raw, hx, hy)
    new = np.rint(warped * (1 - gate) + hand * gate).astype(np.uint8)
    difference = np.max(cv2.absdiff(new, raw), axis=2)
    # The film already contains the unchanged pixels. Keep only significant
    # deltas and preserve alpha on the original head/forearm occlusion.
    mask = difference >= 2
    rgba = cv2.cvtColor(new, cv2.COLOR_RGB2RGBA)
    rgba[:, :, 3] = mask * 255
    old_front = foreground[crop]
    premul = old_front.astype(np.float32)
    premul[:, :, :3] *= premul[:, :, 3:4] / 255
    front = sample(premul, mx, my) * (1 - gate) + sample(premul, hx, hy) * gate
    front[:, :, :3] = np.minimum(255, front[:, :, :3] * 255 / np.maximum(0.01, front[:, :, 3:4]))
    new_front = np.rint(front).astype(np.uint8)
    # Mask-only changes can expose selected face art even where two parts
    # shared the same color in the encoded source.
    mask |= cv2.absdiff(new_front[:, :, 3], old_front[:, :, 3]) >= 3
    rgba[:, :, 3] = mask * 255
    front_mask = mask & (new_front[:, :, 3] > 1)
    return tile(rgba, mask, origin), tile(new_front, front_mask, origin)


def separate_contact(layers, upper_owner):
    """Assign shared antialiased edges to the nearest visible source material."""
    upper, lower = layers
    if not upper[0] or not lower[0]:
        return
    a, (ax, ay) = upper[0]
    b, (bx, by) = lower[0]
    x = max(ax, bx)
    y = max(ay, by)
    x1 = min(ax + a.shape[1], bx + b.shape[1])
    y1 = min(ay + a.shape[0], by + b.shape[0])
    if x >= x1 or y >= y1:
        return
    aa = a[y - ay : y1 - ay, x - ax : x1 - ax, 3]
    bb = b[y - by : y1 - by, x - bx : x1 - bx, 3]
    shared = (aa > 0) & (bb > 0)
    for uppermost, (patch, front) in zip((True, False), layers):
        erase = shared & (upper_owner[y:y1, x:x1] != uppermost)
        if not erase.any():
            continue
        for layer in (patch, front):
            if not layer:
                continue
            rgba, (left, top) = layer
            u, v = max(x, left), max(y, top)
            end_x, end_y = min(x1, left + rgba.shape[1]), min(y1, top + rgba.shape[0])
            if end_x > u and end_y > v:
                rgba[v - top : end_y - top, u - left : end_x - left][
                    erase[v - y : end_y - y, u - x : end_x - x]
                ] = 0


def read_occluder(track):
    spec = track["occlusion"]
    sheet = np.asarray(Image.open(ROOT / "public" / spec["src"].lstrip("/")).convert("RGBA"))

    def at(frame):
        out = np.zeros((SIZE[1], SIZE[0], 4), np.uint8)
        x, y, w, h, left, top = spec["cells"][frame]
        if w and h:
            out[top : top + h, left : left + w] = sheet[y : y + h, x : x + w]
        return out

    return at


def pack(tiles, first, stem):
    rects = [(t[0].shape[1], t[0].shape[0]) if t else (0, 0) for t in tiles]
    if not any(w for w, h in rects):
        return None
    w = max(
        max(x for x, y in rects) + 2,
        int(np.ceil(np.sqrt(sum((x + 2) * (y + 2) for x, y in rects)) / 32)) * 32,
    )
    h, positions = allocate(rects, w)
    assert max(w, h) <= 4096
    sheet = np.zeros((h, w, 4), np.uint8)
    cells = []
    for i, t in enumerate(tiles):
        if t is None:
            cells.append([0, 0, 0, 0, 0, 0])
            continue
        pixels, (left, top) = t
        x, y = positions[i]
        ww, hh = rects[i]
        sheet[y : y + hh, x : x + ww] = pixels
        cells.append([x, y, ww, hh, int(left), int(top)])
    filename = f"{stem}-{first:03}.webp"
    output = ART / filename
    pending = output.with_suffix(".pending")
    Image.fromarray(sheet).save(pending, format="WEBP", lossless=True, method=3, exact=True)
    pending.replace(output)
    return {
        "src": "/assets/clip-face-tracks/" + filename,
        "width": w,
        "height": h,
        "firstFrame": first,
        "cells": cells,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--probe", type=int, help="Verify a frame and write its two fitted roles for review"
    )
    parser.add_argument("--probe-dir", type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(2)
    landmarks = np.load(Path(__file__).with_name("straight_arm_lock_body_landmarks.npz"))
    names = list(landmarks["names"])
    tracks = [json.loads((TRACKS / f"film-{side}.json").read_text()) for side in TAKES]
    movies = [
        next((ROOT / "public/assets/unreal-films/straight-armlock").glob(side + "-*.mp4"))
        for side in TAKES
    ]
    for path, track in zip(movies, tracks):
        assert hashlib.sha256(path.read_bytes()).hexdigest() == track["sha256"]
    videos = [cv2.VideoCapture(str(path)) for path in movies]
    covers = [read_occluder(track) for track in tracks]
    metas = [
        {
            "sha256": t["sha256"],
            "width": t["width"],
            "height": t["height"],
            "frames": t["frames"],
            "fps": t["fps"],
            "posterFrame": 0,
            "white": {"sheets": [], "occlusion": {"sheets": []}},
            "blue": {"sheets": [], "occlusion": {"sheets": []}},
        }
        for t in tracks
    ]
    if args.probe is not None:
        for video in videos:
            video.set(cv2.CAP_PROP_POS_FRAMES, args.probe)
    frames = range(321) if args.probe is None else [args.probe]
    chunks = {}

    def emit(sources, n, poster=False):
        a, b = [im.astype(np.float32) for im in sources]
        signed = (a - b).mean(axis=2)
        skin = (a[:, :, 0] - a[:, :, 2] > 18) & (b[:, :, 0] - b[:, :, 2] > 18)
        signed_owner = np.where(skin, -signed, signed)
        # Sleeves/pants exchange light and dark colors, and exposed skin
        # exchanges two skin tones. This identifies the actual front material
        # even when the two arms or a cuff and hip meet in the same patch.
        distance_upper = cv2.distanceTransform((signed_owner < 8).astype(np.uint8), cv2.DIST_L2, 3)
        distance_lower = cv2.distanceTransform((signed_owner > -8).astype(np.uint8), cv2.DIST_L2, 3)
        upper_owner = distance_upper <= distance_lower
        frame_layers = [[], []]
        hand_coverage = []
        for ri, geometry in enumerate(("upper", "lower")):
            joints = dict(zip(names, landmarks[geometry][n].astype(np.float32) * 0.25))
            field = body_field(joints, signed, skin, ri == 0)
            cover = np.zeros(skin.shape, np.float32)
            cover[field[0]] = field[-1][:, :, 0]
            hand_coverage.append(cover)
            for shot, role in enumerate(TAKES):
                frame_layers[shot].append(fitted(sources[shot], covers[shot](n), field))
        for shot, role in enumerate(TAKES):
            # A hand in front of the other jacket owns its original soft edge.
            # Compression mixes skin and garment color on those pixels, whereas
            # the interior palm and the matching wrist give an unambiguous owner.
            upper_w = hand_coverage[0]
            lower_w = hand_coverage[1]
            hand_priority = abs(upper_w - lower_w) > 0.18
            owner = np.where(hand_priority, upper_w > lower_w, upper_owner)
            separate_contact(frame_layers[shot], owner)
            for ri, (patch, occlusion) in enumerate(frame_layers[shot]):
                color = "white" if shot == ri else "blue"
                layers = [(patch, "body"), (occlusion, "cover")]
                if args.probe is not None:
                    out = sources[shot].copy()
                    if patch:
                        rgba, (x, y) = patch
                        h, w = rgba.shape[:2]
                        m = rgba[:, :, 3] > 0
                        out[y : y + h, x : x + w][m] = rgba[:, :, :3][m]
                    Image.fromarray(out).save(args.probe_dir / f"{role}-{color}-{n}.png")
                elif poster:
                    entry = {}
                    for p, kind in layers:
                        info = pack([p], 0, f"body-film-{role}-{color}-poster-{kind}")
                        if info:
                            cell = {"src": info["src"], "cell": info["cells"][0]}
                            if kind == "body":
                                entry.update(cell)
                            else:
                                entry["occlusion"] = cell
                    metas[shot].setdefault("poster", {})[color] = entry
                else:
                    for p, kind in layers:
                        chunks.setdefault((shot, color, kind), []).append(p)

    for n in frames:
        decoded = [v.read() for v in videos]
        assert all(ok for ok, img in decoded), n
        emit([cv2.cvtColor(m, cv2.COLOR_BGR2RGB) for ok, m in decoded], n)
        if args.probe is not None:
            break
        if (n + 1) % BATCH == 0 or n == 320:
            for (shot, color, kind), tiles in chunks.items():
                first = n + 1 - len(tiles)
                spec = pack(tiles, first, f"body-film-{TAKES[shot]}-{color}-{kind}")
                if spec:
                    destination = metas[shot][color]
                    if kind == "cover":
                        destination = destination["occlusion"]
                    destination["sheets"].append(spec)
            chunks.clear()
            print(f"Baked {n + 1}/321", flush=True)
    for v in videos:
        v.release()
    if args.probe is None:
        poses = [
            np.asarray(
                Image.open(
                    next((ROOT / "public/assets/unreal-films/straight-armlock").glob(role + "-*.webp"))
                ).convert("RGB")
            )
            for role in TAKES
        ]
        emit(poses, 0, True)
        for role, meta in zip(TAKES, metas):
            (TRACKS / f"body-film-{role}.json").write_text(
                json.dumps(meta, separators=(",", ":")) + "\n"
            )


if __name__ == "__main__":
    main()
