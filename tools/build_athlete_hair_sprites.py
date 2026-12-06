"""Extract reusable hair from the native Fighter Creator renders.

Inputs are the audited native roster front renders with their matching hair-off passes, the original head render pack,
plus Xenova/face-parsing (revision f25b9b521a8783d4e78e80e026ef4c2a15f821e0,
onnx/model_quantized.onnx). Requires Pillow, NumPy, OpenCV and ONNX Runtime.
The model stays local. Published sprite coordinates are in the 900 x 1760
front image used by build_unreal_athlete_heads.mjs.
"""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
FRAME = (900, 1760)
CROP = (538, 166, 1938, 2904)
REGION = (246, -20, 600, 334)
MODEL_HASH = '5bab9bfb3cb979f3098ac3b934b1641dbf87f835e0b03c2ca6d88dcf18c83d27'
# The source groom paths are checked against the native inspection alongside the images.
STYLES = {
    'fringe': ('Mateo', 'Hair_M_SideSweptFringe'),
    'coil-buzz': ('Etta', 'Hair_S_CoilBuzzCut'),
    'curly-fade': ('Kelvin', 'Hair_S_CurlyFade'),
    'swept-up': ('Orlando', 'Hair_S_SweptUp'),
    'afro-fade': ('Trey', 'Hair_S_AfroFade'),
    'curly-bob': ('Tuya', 'Hair_M_BobCurly'),
    'brush-cut': ('Victor', 'Hair_S_BrushCut'),
    'layered-bob': ('Vivian', 'Hair_S_BobLayered'),
    'messy-bob': ('Aera', 'Hair_M_BobMessy'),
    'updo-buns': ('Aoi', 'Hair_S_UpdoBuns'),
    'twisted-braids': ('Cameron', 'Hair_M_TwistedBraids'),
    'short-casual': ('Bruce', 'Hair_S_Casual'),
    'straight-bangs': ('Celeste', 'Hair_L_StraightBangs'),
    '360-waves': ('Isaiah', 'Hair_S_360Waves'),
    'braided-updo': ('Jelena', 'Hair_S_UpdoBraids'),
}


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def checked_crop(row):
    path = Path(row.get('path') or row['file'])
    if hashlib.sha256(path.read_bytes()).hexdigest() != row['sha256']:
        raise ValueError(f'Capture digest mismatch: {path}')
    with Image.open(path) as image:
        if image.size != (2400, 3000):
            raise ValueError(f'Unexpected native image size: {path}')
        # Scale the region directly from the unclipped native image, retaining the
        # camera space above row zero for hairstyles that reach the top edge.
        scale_x = (CROP[2] - CROP[0]) / FRAME[0]
        scale_y = (CROP[3] - CROP[1]) / FRAME[1]
        box = (CROP[0] + REGION[0] * scale_x, CROP[1] + REGION[1] * scale_y,
               CROP[0] + REGION[2] * scale_x, CROP[1] + REGION[3] * scale_y)
        return np.asarray(image.convert('RGB').resize((512, 512), Image.Resampling.LANCZOS, box=box))


def guided(grey, mask, radius=5, noise=.001):
    def blur(data):
        return cv2.boxFilter(data, cv2.CV_32F, (radius * 2 + 1, radius * 2 + 1))
    mean_i, mean_p = blur(grey), blur(mask)
    slope = (blur(grey * mask) - mean_i * mean_p) / (blur(grey * grey) - mean_i * mean_i + noise)
    return (blur(slope) * grey + blur(mean_p - slope * mean_i)).clip(0, 1)


def alpha_matte(session, rgb):
    model_input = rgb.astype('float32') / 255
    model_input -= np.asarray([.485, .456, .406], dtype=np.float32)
    model_input /= np.asarray([.229, .224, .225], dtype=np.float32)
    logits = session.run(['logits'], {'pixel_values': model_input.transpose(2, 0, 1)[None]})[0][0]
    probabilities = np.exp(logits - logits.max(axis=0))
    hair = probabilities[13] / probabilities.sum(axis=0)
    hair = cv2.resize(hair, (512, 512), interpolation=cv2.INTER_CUBIC).clip(0, 1)
    grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
    alpha = guided(grey, hair)
    return ((alpha - .15) / .70).clip(0, 1)


def kernel(radius):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))


def matched_plate(native, name, layer='gi-white'):
    for run in sorted(native.glob(f'hair-base-{name.lower()}-*'), reverse=True):
        verdict_file = run / 'job-result.json'
        if not verdict_file.is_file():
            continue
        verdict = read_json(verdict_file)
        if not verdict['ok']:
            continue
        report = read_json(run / 'report.json')
        who = name.lower()
        expected = '/MetaHumanCharacter/Optional/Presets/' + name
        if report['donors'][who]['nativePreset'] != expected or report['camera']['position'] != [0, 325, 88]:
            raise ValueError(f'Unexpected camera or source preset: {run}')
        donor = report['donors'][who]
        if donor['grooms']['Hair']['groom'].endswith('.Hair_S_BobLayered'):
            # This style bakes a second hairline into the skin in addition to
            # the groom. The background must have both contributions removed.
            materials = report.get('underHairSkin', {}).get(who, {}).get('hairAttributeAfter', {})
            if not any('LOD0' in slot and texture.endswith('.T_BakedGroomDefault')
                       for slot, texture in materials.items()):
                continue
        if any(shot['grooms']['Hair'] for shot in report['shots']):
            raise ValueError(f'Expected hair hidden: {run}')
        row = next(row for row in verdict['outputs'] if row['head'] == who and row['pass'] == layer)
        return checked_crop({**row, 'path': run / row['file']})
    return None


def remove_studio_background(rgb, mask):
    # The studio is pure black. Preserve dense dark hair, using nearby strands
    # to fill dark gaps within the groom while keeping its antialiased outline.
    bright = rgb.max(axis=2).astype(np.float32)
    strand = ((bright - .6) / 3).clip(0, 1)
    filled = cv2.morphologyEx(strand, cv2.MORPH_CLOSE, kernel(4))
    interior = cv2.erode(np.uint8(mask > .85), kernel(4)).astype(np.float32)
    silhouette = np.maximum.reduce((strand, cv2.GaussianBlur(filled, (3, 3), .65), interior))
    return np.minimum(mask, silhouette)


def paired_matte(rgb, bald, predicted, style, dark=None, bald_dark=None):
    """Refine the parser's hairline with the actual difference of two aligned shots."""
    color, under = rgb.astype(np.float32), bald.astype(np.float32)
    difference = np.linalg.norm(color - under, axis=2)
    near_hair = cv2.dilate(np.uint8(predicted > .05), kernel(11)).astype(np.float32)
    if style == 'twisted-braids':
        # Thin braids continue beside the cheeks; the semantic model labels
        # several inches of them as skin. Restrict that recovery to the two
        # side bands; fine facial detail never enters this mask.
        x, y = np.meshgrid(np.arange(512), np.arange(512))
        near_hair[(y < 399) & (((x > 145) & (x < 204)) | ((x > 308) & (x < 361)))] = 1
    support = ((difference - 3.5) / 14).clip(0, 1)
    # The higher threshold excludes stochastic samples and small cast shadows.
    strong = ((difference - 11) / 30).clip(0, 1)
    support_all = np.maximum(strong, predicted * support)
    alpha = np.minimum(near_hair, support_all)
    # A dark strand above an equally dark background can produce a tiny RGB
    # difference. Fill its interior, using the native silhouette at its edge.
    on_black = (under.max(axis=2) < 4)
    studio = remove_studio_background(rgb, predicted)
    alpha[on_black] = np.maximum(alpha[on_black], studio[on_black])
    # Resolve low-difference holes surrounded by confirmed strands, and suppress
    # isolated kernels of render noise such as a single specular skin pixel.
    closed = cv2.morphologyEx(alpha, cv2.MORPH_CLOSE, kernel(2))
    alpha = np.maximum(alpha, closed * predicted)
    solid = ((alpha > .12) * 255).astype(np.uint8)
    _, components, stats, _ = cv2.connectedComponentsWithStats(solid, 8)
    keep = np.where(stats[1:, cv2.CC_STAT_AREA] >= 38)[0] + 1
    if style == 'updo-buns':
        # Strands behind Aoi's beard emerge as two disconnected fragments at
        # the jaw. Only the groom connected to the updo can transfer intact.
        keep = [np.argmax(stats[1:, cv2.CC_STAT_AREA]) + 1]
    retained = np.isin(components, keep).astype(np.uint8)
    alpha *= cv2.dilate(retained, kernel(2))
    if style == 'twisted-braids':
        # The right braid throws a second, braid-shaped shadow across Cameron's
        # brow and cheek. Trace the inner edge of the real lock on the native
        # front camera so that dark skin detail cannot transfer to another face.
        face_x = REGION[0] + (np.arange(512) + .5) * (REGION[2] - REGION[0]) / 512
        face_y = REGION[1] + (np.arange(512) + .5) * (REGION[3] - REGION[1]) / 512
        levels = [72, 78, 93, 108, 123, 138, 163, 183, 199, 211, 218, 240]
        inner = np.interp(face_y, levels, [448, 463, 469, 474, 480, 482, 483, 482, 482, 481, 480, 480])
        keep_braid = ((face_x[None, :] - inner[:, None] + .6) / 1.5).clip(0, 1)
        cheek = (face_x[None, :] > 430) & (face_y[:, None] >= levels[0])
        alpha *= np.where(cheek, keep_braid, 1)
    # Unmix translucent boundaries from the donor skin. Bound opacity so every
    # RGB channel has an achievable straight-alpha foreground in [0, 255].
    min_a = np.maximum((under - color) / np.maximum(under, 1),
                       (color - under) / np.maximum(255 - under, 1)).max(axis=2).clip(0, 1)
    alpha = np.where(alpha > .06, np.maximum(min_a, alpha), alpha)
    if style in ('skin-fade', 'coily-fade', 'coil-buzz', '360-waves', 'afro-fade', 'curly-fade'):
        # These cropped dark styles show donor skin through the short strands.
        # Solve their coverage over the known bald skin, so the target athlete's
        # skin shows through the same hairs after a color or face change.
        scalp = (under.max(axis=2) > 30) & ((under.mean(axis=2) - color.mean(axis=2)) > 1)
        alpha = np.where(scalp, np.minimum(alpha, np.minimum(1, min_a * 1.1 + .01)), alpha)
    # A groom casts shadows on forehead and ears. The color of the donor scalp
    # cannot be part of a transferable hair patch. At the hairline, use only
    # the opacity its actual color difference supports, then unmix that edge.
    skin_edge = (under.max(axis=2) > 20) & (predicted < .97)
    edge_weight = ((.97 - predicted) / .55).clip(0, 1)
    natural_alpha = np.maximum(min_a, np.minimum(1, min_a * 1.22 + .005))
    alpha[skin_edge] = np.minimum(alpha, alpha * (1-edge_weight) + natural_alpha * edge_weight)[skin_edge]
    if dark is not None:
        # The native white/black gi passes act as a pair of backgrounds for
        # locks that reach the collar. Solve occlusion from their difference,
        # then use the black pass as the under-color to keep white cloth out.
        dark_color = dark.astype(np.float32)
        dark_under = bald_dark.astype(np.float32)
        before = (under - dark_under).mean(axis=2)
        after = (color - dark_color).mean(axis=2)
        on_gi = before > 35
        cloth_alpha = (1 - after / np.maximum(before, 1)).clip(0, 1)
        alpha[on_gi] = np.minimum(alpha[on_gi], cloth_alpha[on_gi])
        color = np.where(on_gi[:, :, None], dark_color, color)
        under = np.where(on_gi[:, :, None], dark_under, under)
    foreground = (color - (1 - alpha[:, :, None]) * under) / np.maximum(.001, alpha[:, :, None])
    return np.uint8(np.rint(np.clip(foreground, 0, 255))), alpha


def sprite(rgb, alpha):
    alpha = np.uint8(np.round(alpha * 255))
    image = Image.fromarray(np.dstack((rgb, alpha)))
    size = (REGION[2] - REGION[0], REGION[3] - REGION[1])
    image = image.resize(size, Image.Resampling.LANCZOS)
    # The production image clips at y=0. Never draw hair outside the frame.
    image = image.crop((0, -REGION[1], size[0], size[1]))
    bounds = image.getchannel('A').getbbox()
    if not bounds:
        raise ValueError('Empty hair matte')
    x, y, right, bottom = bounds
    return image.crop(bounds), [REGION[0] + x, y, right - x, bottom - y]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('roster', type=Path, help='faces.json from the native roster audit')
    parser.add_argument('pack', type=Path, help='heads.json from the original head renders')
    parser.add_argument('model', type=Path, help='pinned local ONNX face-parsing model')
    parser.add_argument('--hairless-runs', type=Path, help='native capture directory containing the hair-off rerenders')
    parser.add_argument('--review', type=Path, help='optional output sheet outside the site')
    args = parser.parse_args()
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError('Unexpected ONNX model digest')
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    session = ort.InferenceSession(str(args.model), opts, providers=['CPUExecutionProvider'])
    faces = read_json(args.roster)['faces']
    variants = read_json(args.pack)['front']['variants']
    sources = {}
    native = args.hairless_runs or args.roster.parent.parent
    for style, (name, groom) in STYLES.items():
        face = faces[name]
        if face['grooms']['Hair'].split('.')[-1] != groom:
            raise ValueError(f'Unexpected groom on {name}')
        bald = matched_plate(native, name)
        if bald is None:
            raise FileNotFoundError(f'Missing completed native hair-off capture for {name} in {native}')
        sources[style] = (name.lower(), checked_crop(face['passes']['white']), bald,
                          checked_crop(face['passes']['black']), matched_plate(native, name, 'gi-black'))
    shaved = next(row for row in variants if (row['face'], row['hair'], row['hairColor'], row['beard']) == ('original', 'shaved', 'black', 'none'))
    for style in ('skin-fade', 'coily-fade'):
        row = next(row for row in variants if (row['face'], row['hair'], row['hairColor'], row['beard']) == ('original', style, 'black', 'none'))
        sources[style] = ('original', checked_crop(row), checked_crop(shaved), None, None)
    output = ROOT / 'public/assets/unreal-athlete/hairstyles'
    output.mkdir(parents=True, exist_ok=True)
    manifest = {}
    review = Image.new('RGB', (960, ((len(sources) + 3) // 4) * 253), '#e6e9ee')
    pen = ImageDraw.Draw(review)
    for index, (style, (face, rgb, bald, dark, bald_dark)) in enumerate(sources.items()):
        alpha = alpha_matte(session, rgb)
        rgb, alpha = paired_matte(rgb, bald, alpha, style, dark, bald_dark)
        cutout, box = sprite(rgb, alpha)
        cutout.save(output / f'{style}.webp', lossless=True, method=6)
        manifest[style] = {'sourceFace': face, 'box': box}
        if args.review:
            source = Image.fromarray(rgb).resize((240, 240))
            matte = Image.fromarray(np.uint8(alpha * 255)).resize((240, 240))
            displayed = Image.composite(source, Image.new('RGB', source.size, '#b2c6d4'), matte)
            x, y = (index % 4) * 240, (index // 4) * 253
            review.paste(displayed, (x, y + 13))
            pen.text((x+3, y), style, fill='black')
    (ROOT / 'src/unreal/athleteHairSprites.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    if args.review:
        review.save(args.review)


if __name__ == '__main__':
    main()
