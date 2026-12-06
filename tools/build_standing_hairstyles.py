"""Extract and fit grooms from paired side-camera Unreal captures for the standing scene.

Pass the native out/ directory with completed roster-standing-<face> and
standing-hairless-<face> runs, the standing native heads.json, and the pinned
ONNX face parser used by build_athlete_hair_sprites.py. Requires Python with
Pillow, NumPy, OpenCV and ONNX Runtime. --review writes contact sheets outside
the site. The fixed camera and frozen pose are shared by both sets of captures.
"""
import argparse
import hashlib
import json
import os
from functools import lru_cache
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from build_athlete_hair_sprites import MODEL_HASH, STYLES as FRONT_STYLES, alpha_matte, kernel, read_json

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "public/assets/unreal-positions/standing/hairstyles"
DATA = ROOT / "src/unreal"
# (left, top) in the published 1620 x 1080 crop of the native 2560 x 1440 still.
ORIGINS = {"lead": (389, 45), "other": (880, 0)}
SIZE = 400
COLORS = read_json(ROOT / "tools/athlete_hair_tones.json")
STYLES = {style: (face.lower(), groom) for style, (face, groom) in FRONT_STYLES.items()}
STYLES.update({"skin-fade": ("original", None), "coily-fade": ("original", None)})
FITTED = set(read_json(DATA / "athleteHairFit.json")["styles"])


def crop(path, role, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Source digest mismatch: {path}")
    with Image.open(path) as im:
        if im.size != (2560, 1440):
            raise ValueError(f"Unexpected image dimensions: {path}")
        left, top = ORIGINS[role]
        x, y = left + 510, top + 255
        return np.asarray(im.convert("RGB").crop((x, y, x + SIZE, y + SIZE)))


@lru_cache(maxsize=None)
def roster_run(native, prefix, face):
    for folder in sorted(native.glob(f"{prefix}-{face}-*"), reverse=True):
        result_file = folder / "job-result.json"
        if not result_file.is_file():
            continue
        result = read_json(result_file)
        if not result["ok"]:
            continue
        report = read_json(folder / "report.json")
        spec = report["spec"]
        camera = spec["cameras"]["side"]
        if (result["job"] != "fc_pair" or report["status"] != "complete" or
                report["donors"][face]["nativePreset"].split("/")[-1].lower() != face):
            raise ValueError(f"Unexpected standing character: {folder}")
        if prefix == "standing-hairless":
            slots = report.get("underHairSkin", {}).get(face, {}).get("hairAttributeAfter", {})
            if not any("LOD0" in name and texture.endswith(".T_BakedGroomDefault")
                       for name, texture in slots.items()):
                raise ValueError(f"The bald render still carries a baked hairline: {folder}")
        if (spec["camera"] != "side" or spec["cameraFov"] != 45 or spec["frames"] != [0]
                or camera["position"] != [560, 24, 115] or camera["aim"] != [0, 24, 90]):
            raise ValueError(f"Different standing camera: {folder}")
        return folder, result, report
    raise FileNotFoundError(f"Missing completed {prefix} run for {face}")


def load_roster(native, prefix, face, role, color):
    folder, result, report = roster_run(native, prefix, face)
    stem = f"{face}__{role}-{color}"
    shot = next(p for p in report["spec"]["passes"] if p["pass"] == stem)
    actor = "Attacker" if role == "lead" else "Defender"
    settings = shot["heads"][actor]
    if settings["head"] != face or bool(settings["hair"]) != (prefix == "roster-standing"):
        raise ValueError(f"Unexpected groom switch in {folder} {stem}")
    if shot["gi"][actor] != ([1, 1, 1] if color == "white" else [0, 0, 0]):
        raise ValueError(f"Unexpected garment pass in {folder} {stem}")
    # Adjacent black and white shots share the previously applied head.
    earlier = report["spec"]["passes"][:report["spec"]["passes"].index(shot) + 1]
    applied = {row["pass"]: row for row in report["heads"]}
    readback = next(applied[row["pass"]] for row in reversed(earlier) if row["pass"] in applied)
    actual = readback["roles"][actor]
    if actual["head"] != face or actual["grooms"]["Hair"] != settings["hair"]:
        raise ValueError(f"Rendered head disagrees with its requested state: {folder} {stem}")
    match = next(r for r in result["outputs"] if r["pass"] == stem)
    if match["camera"] != "side" or match["frame"] != 0:
        raise ValueError(f"Wrong frame: {folder} {stem}")
    return crop(folder / match["file"], role, match["sha256"])


def load_legacy(variants, face, role, hair):
    row = next(r for r in variants if r["face"] == face and r["hair"] == hair and
               r["hairColor"] == "black" and r["beard"] == "none")
    return crop(Path(row["file"]), role, row["sha256"])


def scalp(bald, role):
    # On this registered lighting pass the profile is against black. Limit the
    # scan to the skull so hands, clothing and the second fighter are excluded.
    start, end = (137, 323) if role == "lead" else (23, 207)
    rgb = bald[:, start:end]
    mask = rgb.max(axis=2) > 13
    valid = np.flatnonzero(mask[:190].sum(axis=1) >= 6)
    if not len(valid):
        raise ValueError("Bald silhouette missing")
    top = int(valid[0])
    left = np.argmax(mask, axis=1).astype(float) + start
    right = end - np.argmax(mask[:, ::-1], axis=1).astype(float)
    rows = np.arange(top + 67, top + 108)
    front = right if role == "lead" else -left
    nose = int(np.median(rows[front[rows] >= np.max(front[rows]) - 1]))
    height = nose - top
    if height < 68 or height > 106:
        raise ValueError(f"Unexpected scalp-to-nose span {height} in {role}")
    # Sample dome width above the brow, clear of ears and the nose.
    span = slice(top + round(height * .44), top + round(height * .61))
    width = float(np.median((right-left)[span]))
    center = float(np.median(((left + right) / 2)[span]))
    if not 72 < width < 155:
        raise ValueError(f"Unexpected skull width {width} in {role}")
    return {"top": top, "height": height, "width": width, "center": center, "role": role,
            "left": left, "right": right}


def compact(alpha):
    solid = np.uint8(alpha > .09)
    count, ids, stats, _ = cv2.connectedComponentsWithStats(solid, 8)
    if count < 2:
        raise ValueError("Empty groom matte")
    components = 1 + np.flatnonzero(stats[1:, cv2.CC_STAT_AREA] > 11)
    return alpha * cv2.dilate(np.isin(ids, components).astype("uint8"), kernel(1))


# Centerlines in the native Cameron profile captures. The parser labels the
# lower locks as face/ear on the lead and nearly the entire other groom as skin.
# Trace the actual strands so the donor's face stays out of their transferable matte.
BRAID_PATHS = {
    "lead": [
        (5, [(176,120),(172,139),(171,159),(168,181),(161,191)]),
        (5, [(184,116),(176,136),(175,157),(174,176),(168,193)]),
        (5, [(193,112),(181,134),(179,153),(180,172),(177,191),(172,196)]),
        (4, [(203,111),(191,124),(185,141),(185,160),(189,180),(186,197)]),
        (4, [(214,108),(203,121),(198,139),(196,159),(196,179),(197,196)]),
        (4, [(221,113),(222,129),(221,148),(220,169),(219,191),(215,209)]),
        (4, [(246,113),(243,133),(239,151),(236,170),(231,189),(223,214)]),
        (4, [(254,113),(257,127),(256,145),(252,165),(249,182),(243,202)]),
        (3.9, [(264,122),(268,139),(268,158),(267,174),(263,192),(260,208),(260,220)]),
    ],
    "other": [
        (4, [(88,114),(77,125),(76,140),(78,158),(80,176),(82,193),(87,212)]),
        (4, [(100,110),(88,122),(86,135),(90,153),(94,171),(97,185),(100,201)]),
        (4.5, [(110,112),(103,123),(105,141),(110,159),(114,177),(115,196),(116,211)]),
        (4.5, [(124,108),(130,119),(134,138),(138,157),(140,174),(140,190),(138,209)]),
        (4, [(139,119),(140,135),(144,152),(146,172),(146,185),(147,201)]),
        (4.3, [(150,114),(157,127),(158,144),(160,161),(158,179),(155,205)]),
        (5, [(155,119),(166,134),(167,153),(167,176),(167,191),(166,202)]),
        (5, [(158,124),(168,138),(171,156),(172,176),(173,197)]),
        (4, [(164,130),(171,146),(175,161),(175,177),(177,196)]),
    ],
}

def braid_mattes(role):
    cap = np.zeros((SIZE, SIZE), np.uint8)
    if role == "lead":
        cap_shape = [(158,151),(165,116),(191,102),(210,95),(235,95),(259,104),
                     (269,118),(272,130),(252,118),(239,117),(222,114),
                     (212,117),(195,119),(180,135),(174,153),(167,174),(157,177)]
    else:
        cap_shape = [(59,137),(66,119),(85,105),(104,97),(129,95),(151,102),
                     (165,114),(174,129),(180,156),(180,175),(165,167),
                     (158,146),(152,128),(138,120),(124,116),(105,116),(93,117),
                     (79,124),(72,136)]
    cv2.fillPoly(cap, [np.array(cap_shape)], 255)
    cap = cv2.GaussianBlur(cap.astype('float32') / 255, (5,5), 1.2)
    yy, xx = np.mgrid[:SIZE, :SIZE].astype('float32')
    cover, core = np.zeros_like(xx), np.zeros_like(xx)
    for radius, points in BRAID_PATHS[role]:
        px, py = np.asarray(points).T
        span = np.clip((yy-py[0]) / (py[-1]-py[0]), 0, 1)
        center = np.interp(yy, py, px)
        width = radius * np.interp(span, [0,.18,.65,.88,1], [.76,1,1,.8,.42])
        distance = np.abs(xx-center)
        ends = np.clip((yy-py[0]+2)/3,0,1) * np.clip((py[-1]-yy+1.5)/2.5,0,1)
        cover = np.maximum(cover, np.clip((width + 2.4-distance)/2.8,0,1) * ends)
        core = np.maximum(core, np.clip((width*.75-distance)/1.6,0,1) * ends)
    return cap, cover, core


def scalp_support(frame, role):
    # Some nearly shaved profiles are classified as bare skin. The matching
    # hair-off shot disambiguates their short strands. Follow the dome from
    # nape to brow, stopping above the eye and leaving the beard clear.
    yy, xx = np.mgrid[:SIZE, :SIZE]
    forward = (xx - frame["center"]) / frame["width"]
    if role == "other":
        forward *= -1
    depth = (yy - frame["top"]) / frame["height"]
    rim = np.interp(forward, [-.65, -.46, -.27, 0, .23, .42, .65],
                    [1.05, 1.05, .76, .69, .63, .55, .43])
    fade = ((rim + .14 - depth) / .32).clip(0, 1)
    fade *= ((.73 - np.abs(forward)) / .09).clip(0, 1)
    return fade * fade * (3 - 2 * fade) * (depth > -.16)


def extract(session, light, bare_light, dark, bare_dark, style, role, frame):
    rgb, under = light.astype("float32"), bare_light.astype("float32")
    predicted = alpha_matte(session, cv2.resize(light, (512, 512), interpolation=cv2.INTER_CUBIC))
    predicted = cv2.resize(predicted, (SIZE, SIZE), interpolation=cv2.INTER_AREA)
    near = cv2.dilate(np.uint8(predicted > .075), kernel(9)).astype("float32")
    delta = np.linalg.norm(rgb - under, axis=2)
    support = ((delta - 4) / 13).clip(0, 1)
    strong = ((delta - 12) / 28).clip(0, 1)
    alpha = near * np.maximum(strong, predicted * support)
    tight = style in FITTED or style == "afro-fade"
    if tight:
        # Retain low-contrast fade texture all the way to its natural hairline.
        # The skin-unmixing step below determines its actual opacity.
        support_scalp = scalp_support(frame, role)
        alpha = np.maximum(alpha, support_scalp * ((delta - 2.5) / 12).clip(0, 1))
    # The hall is unlit behind each head. Dark strands need their own silhouette
    # there even where both black pixels differ by only a few code values.
    on_hall = under.max(axis=2) < 6
    strands = ((rgb.max(axis=2)-1)/6).clip(0, 1)
    interior = cv2.erode(np.uint8(predicted > .8), kernel(3))
    matte = np.minimum(predicted, np.maximum.reduce((strands, interior, cv2.morphologyEx(strands, cv2.MORPH_CLOSE, kernel(2)))))
    alpha[on_hall] = np.maximum(alpha[on_hall], matte[on_hall])
    alpha = np.maximum(alpha, predicted * cv2.morphologyEx(alpha, cv2.MORPH_CLOSE, kernel(2)))
    # Unmix skin from translucent strands, including the shaved sides of fades.
    min_alpha = np.maximum((under - rgb)/np.maximum(under, 1),
                           (rgb - under)/np.maximum(255-under, 1)).max(axis=2).clip(0, 1)
    alpha = np.where(alpha > .05, np.maximum(alpha, min_alpha), alpha)
    on_skin = under.max(axis=2) > 28
    if tight:
        alpha = np.where(on_skin & ((under.mean(axis=2) - rgb.mean(axis=2)) > 1),
                         np.minimum(alpha, min_alpha * 1.09 + .013), alpha)
    edge = ((.985 - predicted) / .55).clip(0, 1)
    alpha = np.where(on_skin, np.minimum(alpha, alpha*(1-edge) + (min_alpha*1.18+.003)*edge), alpha)
    if tight:
        alpha *= np.maximum(predicted, support_scalp)
        if style != "brush-cut":
            # Light bouncing from a dark fade can brighten bare skin by a few
            # code values between native passes. Treat that as lighting so a
            # transferred fade leaves no pale patches on a darker complexion.
            difference = rgb - under
            brightness = difference @ np.array([.2126, .7152, .0722], dtype=np.float32)
            weak = ((22 - np.max(np.abs(difference), axis=2)) / 12).clip(0, 1)
            reflected = ((brightness + 1.75) / 3).clip(0, 1)
            alpha *= 1 - on_skin * weak * reflected
        if style in ("afro-fade", "curly-fade", "brush-cut"):
            # The dense top can match the donor scalp's brightness while the
            # tapered sides reveal more skin. Preserve that change in coverage.
            depth = (np.arange(SIZE)[:, None] - frame["top"]) / frame["height"]
            end = .70 if style == "brush-cut" else .58
            crown = ((end - depth) / .41).clip(0, 1)
            strands = ((predicted - .18) / .66).clip(0, 1)
            alpha = np.maximum(alpha, on_skin * crown * strands)
    else:
        # Vivian's bob, for example, shadows her cheek. Favor the segmented
        # strands at that boundary to preserve the recipient's own skin.
        skin_hair = ((predicted + .025) / .43).clip(0, 1)
        alpha *= np.where(on_skin, skin_hair, 1)
    if style == "twisted-braids":
        cap, locks, core = braid_mattes(role)
        groom = np.maximum(cap, locks)
        # Matched scalp color resolves the gaps between braids. Follow the
        # opaque strand through its highlights even where it resembles the skin.
        skin_alpha = min_alpha * 1.18 + (1 - min_alpha) * core
        skin_alpha = np.maximum(skin_alpha, np.minimum(.8, predicted) * cap)
        backdrop_alpha = np.maximum(predicted, ((rgb.max(axis=2)-1)/6).clip(0, 1))
        alpha = groom * np.where(on_hall, backdrop_alpha, np.minimum(1, skin_alpha))
    if dark is not None:
        low, bare_low = dark.astype("float32"), bare_dark.astype("float32")
        before = (under - bare_low).mean(axis=2)
        after = (rgb - low).mean(axis=2)
        on_gi = before > 24
        cloth_alpha = (1 - after/np.maximum(before, 1)).clip(0, 1)
        # The two gi colors directly resolve locks crossing a white collar.
        alpha[on_gi] = np.minimum(near, cloth_alpha)[on_gi]
        rgb = np.where(on_gi[:, :, None], low, rgb)
        under = np.where(on_gi[:, :, None], bare_low, under)
    if style in ("updo-buns", "layered-bob", "short-casual"):
        # The longer cuts shadow Aoi's and Bruce's beards and Vivian's cheek.
        # Guide the feathered lower edge past the visible ear and nape.
        feather = 13
        if style == "layered-bob" and role == "lead":
            line = [(146,199),(160,206),(171,206),(180,201),(188,199),(196,193),
                    (203,187),(209,187),(214,180),(221,177),(230,173),(240,170),
                    (249,168),(258,168),(266,167),(274,156)]
            feather = 7
        elif style == "layered-bob":
            line = [(48,128),(60,123),(72,130),(84,146),(95,157),(101,164),
                    (104,180),(111,189),(118,190),(124,186),(129,184),
                    (134,196),(137,206),(150,210),(167,214),(182,208)]
            feather = 7
        elif style == "short-casual" and role == "lead":
            line = [(148,207),(166,203),(178,195),(189,184),(196,160),(202,151),
                    (210,147),(218,150),(223,157),(228,161),(237,149),(248,139),
                    (259,132),(273,132)]
            feather = 6
        elif style == "short-casual":
            line = [(49,127),(63,126),(77,133),(89,142),(99,151),(108,160),
                    (114,158),(120,153),(126,151),(134,154),(140,162),
                    (145,184),(156,198),(175,205)]
            feather = 6
        elif role == "lead":
            line = [(120,207),(162,199),(174,193),(185,187),(195,176),(201,164),
                    (207,156),(214,155),(221,158),(228,162),(234,169),
                    (242,158),(251,150),(260,144),(268,132),(278,128)]
        else:
            line = [(52,130),(62,128),(74,131),(84,140),(94,151),(102,164),
                    (112,171),(118,163),(124,157),(131,158),(137,168),
                    (145,179),(156,189),(169,198),(198,207)]
        ys, xs = np.mgrid[:SIZE, :SIZE]
        points = np.asarray(line)
        rim = np.interp(xs, points[:, 0], points[:, 1])
        alpha *= ((rim - ys + .74 * feather) / feather).clip(0, 1)
    alpha = compact(alpha).clip(0, 1)
    fg = (rgb - (1 - alpha[:, :, None]) * under) / np.maximum(.001, alpha[:, :, None])
    fg[alpha < .5 / 255] = 0
    return Image.fromarray(np.uint8(np.rint(np.dstack((fg.clip(0, 255), alpha * 255)))))


def colors(im):
    data = np.asarray(im)
    alpha = data[:, :, 3]
    lum = data[:, :, :3] @ np.array([.2126, .7152, .0722])
    sample = lum[alpha > 150]
    if sample.size < 20:
        raise ValueError("Insufficient visible hair to sample color")
    knots = np.quantile(sample, [.03, .5, .97])
    segment = (lum > knots[1]).astype(int)
    # A few subpixel highlights at this distance can be much brighter than the
    # strands. Retain their glint without turning a dark swatch white.
    t = ((lum - knots[segment]) / np.maximum(1, knots[segment+1] - knots[segment])).clip(-.25, 1.2)
    yield "groom", im
    for name, ramp in COLORS.items():
        ramp = np.array(ramp)
        tinted = ramp[segment] + t[:, :, None] * (ramp[segment+1] - ramp[segment])
        yield name, Image.fromarray(np.uint8(np.rint(np.dstack((tinted.clip(0, 255), alpha)))))


def transverse(outline, levels):
    # The frontal outline becomes an eye socket and nose below the brow. The
    # rear outline remains scalp all the way to the nape of a short haircut.
    front = outline["top"] + outline["height"] * levels.clip(.045, .61)
    back = outline["top"] + outline["height"] * levels.clip(.045, .98)
    yl, yr = (back, front) if outline["role"] == "lead" else (front, back)
    rows = np.arange(SIZE)
    return np.interp(yl, rows, outline["left"]), np.interp(yr, rows, outline["right"])


def fit(im, source, target):
    if source is target:
        return im
    y, x = np.mgrid[:SIZE, :SIZE].astype("float32")
    levels = (np.arange(SIZE) - target["top"]) / target["height"]
    sy = source["top"] + levels * source["height"]
    l0, r0 = transverse(source, levels)
    l1, r1 = transverse(target, levels)
    scale = ((r0 - l0) / np.maximum(1, r1 - l1))[:, None]
    sx = l0[:, None] + (x - l1[:, None]) * scale
    # Premultiply before interpolation to keep skin and black fringes out of
    # fine pale strands. The published WebP expects straight alpha.
    rgba = np.asarray(im).astype("float32") / 255
    rgba[:, :, :3] *= rgba[:, :, 3:4]
    out = cv2.remap(rgba, sx.astype("float32"), np.broadcast_to(sy[:, None], x.shape).astype("float32"),
                    cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    out[:, :, :3] /= np.maximum(.001, out[:, :, 3:4])
    return Image.fromarray(np.uint8(np.rint(out.clip(0, 1) * 255)))


def publish(path, contents):
    if path.exists() and path.read_bytes() == contents:
        return
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_bytes(contents)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def save_colors(im, folder, style):
    bounds = im.getchannel("A").getbbox()
    if not bounds or min(bounds[:2]) == 0 or max(bounds[2:]) == SIZE:
        raise ValueError(f"Empty or clipped groom {folder} {style}: {bounds}")
    folder.mkdir(parents=True, exist_ok=True)
    for color, pic in colors(im.crop(bounds)):
        buffer = BytesIO()
        pic.save(buffer, format="WEBP", quality=94, alpha_quality=100, method=5)
        publish(folder / f"{style}-{color}.webp", buffer.getvalue())
    return bounds


def target_box(bounds, role, donor, target):
    x, y = ORIGINS[role]
    left, top, right, bottom = bounds
    sx = target["width"] / donor["width"]
    sy = target["height"] / donor["height"]
    box = [x + target["center"] + (left-donor["center"])*sx,
           y + target["top"] + (top-donor["top"])*sy,
           (right-left)*sx, (bottom-top)*sy]
    return [round(value, 2) for value in box]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path)
    parser.add_argument("pack", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--available", action="store_true", help="process completed native runs during rendering")
    args = parser.parse_args()
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Unexpected parser model digest")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    session = ort.InferenceSession(str(args.model), opts, providers=["CPUExecutionProvider"])
    variants = read_json(args.pack)["standing"]["variants"]
    ids = ["original", "dean", *read_json(DATA / "athletePresetStanding.json")]
    result = {"fitted": sorted(FITTED), "boxes": {}}
    for role in ORIGINS:
        frames, bare, bare_light = {}, {}, {}
        for face in ids:
            if face in ("original", "dean"):
                black = light = load_legacy(variants, face, role, "shaved")
            else:
                try:
                    black = load_roster(args.native, "standing-hairless", face, role, "black")
                    light = load_roster(args.native, "standing-hairless", face, role, "white")
                except FileNotFoundError:
                    if args.available:
                        continue
                    raise
            frames[face] = scalp(black, role)
            bare[face], bare_light[face] = black, light
        boxes = result["boxes"][role] = {face: {} for face in frames}
        for style, (donor, groom) in STYLES.items():
            if donor not in frames:
                continue
            if groom is None:
                light = load_legacy(variants, donor, role, style)
                dark = None
            else:
                folder, _, report = roster_run(args.native, "roster-standing", donor)
                if report["donors"][donor]["grooms"]["Hair"]["groom"].split(".")[-1] != groom:
                    raise ValueError(f"Different donor groom in {folder}")
                light = load_roster(args.native, "roster-standing", donor, role, "white")
                dark = load_roster(args.native, "roster-standing", donor, role, "black")
            sprite = extract(session, light, bare_light[donor], dark, bare[donor], style, role, frames[donor])
            out = HERE / role
            if style not in FITTED:
                bounds = save_colors(sprite, out, style)
            for face, frame in frames.items():
                if style in FITTED:
                    warped = fit(sprite, frames[donor], frame)
                    bounds = save_colors(warped, out / "fitted" / face, style)
                    boxes[face][style] = target_box(bounds, role, frame, frame)
                else:
                    boxes[face][style] = target_box(bounds, role, frames[donor], frame)
            if args.review:
                args.review.mkdir(parents=True, exist_ok=True)
                board = Image.new("RGB", (SIZE * 3, SIZE), (50, 120, 148))
                board.paste(Image.fromarray(light), (0, 0))
                board.paste(sprite, (SIZE, 0), sprite)
                board.paste(Image.fromarray(bare_light[donor]), (SIZE * 2, 0))
                board.paste(sprite, (SIZE * 2, 0), sprite)
                board.thumbnail((850, 300))
                board.save(args.review / f"{role}-{style}.jpg", quality=94)
            print(role, style, flush=True)
    # Keep each measured rectangle on one line for reviewing changes.
    rows = ['{', '  "fitted": ' + json.dumps(result["fitted"]) + ',', '  "boxes": {']
    roles = []
    for role, faces in result["boxes"].items():
        fighters = []
        for face, styles in faces.items():
            entries = [f'        "{style}": {json.dumps(box)}' for style, box in styles.items()]
            fighters.append(f'      "{face}": {{\n' + ",\n".join(entries) + '\n      }')
        roles.append(f'    "{role}": {{\n' + ",\n".join(fighters) + '\n    }')
    rows.append(",\n".join(roles))
    publish(DATA / "standingHairstyles.json", ("\n".join([*rows, '  }', '}', ''])).encode("utf-8"))


if __name__ == "__main__":
    main()

