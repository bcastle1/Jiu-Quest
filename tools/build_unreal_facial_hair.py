"""Build facial-hair artwork from matched, owned Unreal front-camera captures.

Pass the native output directory. For each roster face this contains a verified
hair-off / facial-hair-on capture (hair-base-*), and a second pass made with
the same preset, camera, gi, body and lighting and facial hair hidden
(face-shave-*). The original two faces use their published native render pack.
Pillow, NumPy and OpenCV are required.
"""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
FRAME = (900, 1760)
NATIVE_CROP = (538, 166, 1938, 2904)
# All pixels which a native goatee, beard, or its cast shadow can reach.
BOX = (329, 130, 199, 183)
X, Y, W, H = BOX
YY, XX = np.mgrid[Y:Y + H, X:X + W].astype(np.float32)
STYLES = ('none', 'stubble', 'moustache', 'goatee', 'short-beard')
DONORS = {'stubble': 'dean', 'moustache': 'victor', 'goatee': 'victor', 'short-beard': 'isaiah'}


def load_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def save_json(path, data):
    path.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8')


def native_patch(folder, pattern, stem, clean):
    for record in sorted(folder.glob(f'{pattern}/job-result.json'), reverse=True):
        job = load_json(record)
        shot = next((s for s in job.get('outputs', []) if s['stem'] == stem), None)
        if not job.get('ok') or shot is None:
            continue
        report = load_json(record.with_name('report.json'))
        assert report['camera']['position'] == [0, 325, 88] and report['camera']['fov'] == 30
        grooms = next(s['grooms'] for s in report['shots'] if s['stem'] == stem)
        assert not grooms['Hair']
        if clean:
            assert not grooms['Beard'] and not grooms['Mustache']
        path = record.with_name(shot['file'])
        assert hashlib.sha256(path.read_bytes()).hexdigest() == shot['sha256'], path
        with Image.open(path) as image:
            assert image.size == (2400, 3000)
            front = image.convert('RGB').resize(FRAME, Image.Resampling.LANCZOS, box=NATIVE_CROP)
            return np.asarray(front.crop((X, Y, X + W, Y + H)), dtype=np.float32)
    raise FileNotFoundError(stem)


def photographs(folder, face):
    if face in ('original', 'dean'):
        return tuple(native_patch(folder, 'athletic-20261117-front-*',
                                  f'{face}__shaved__black__{variant}', variant == 'none')
                     for variant in ('none', 'stubble'))
    return (native_patch(folder, 'face-shave-*', f'{face}__clean', True),
            native_patch(folder, f'hair-base-{face}-*', f'{face}__black', False))


def frontal_landmarks(face):
    view = next(v for v in face['views'] if v['source']['camera'] == 'portrait')
    offset = np.array(view['source']['box'][:2])
    points = {name: (np.array(point) + offset) * 354 / 512 + [246, -20]
              for name, point in view['landmarks'].items()}
    # Long scalp hair can cover an ear. Recover its location from the visible eyes.
    for side, direction in (('left', 1), ('right', -1)):
        eye = points[side + 'Eye']
        eye_distance = np.linalg.norm(points['leftEye'] - points['rightEye'])
        points.setdefault(side + 'Ear', eye + [direction * eye_distance * .75, eye_distance * .56])
    return points


def smoothstep(low, high, values):
    t = np.clip((values - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def face_support(points):
    # Grooms are below the cheeks and beside the mouth. Exclude native noise in
    # the eyes, ears, scalp and jacket without cutting the beard below the chin.
    eyes, mouth, chin = points['eyes'], points['lipUpper'], points['chin']
    half_width = abs(points['leftEar'][0] - points['rightEar'][0]) / 2
    lateral = np.abs(XX - mouth[0]) / half_width
    top = mouth[1] - (mouth[1] - eyes[1]) * (.34 + .53 * np.minimum(1, lateral))
    bottom = chin[1] + 38 - 22 * np.minimum(1, lateral)
    return (smoothstep(top, top + 4, YY) * (1 - smoothstep(bottom - 4, bottom, YY))
            * (1 - smoothstep(.96, 1.10, lateral)))


def groom_rgba(clean, native, points, style):
    # Invert the compositing of photographed strands over the same clean skin.
    # Solve for the least opacity that keeps each RGB channel physically valid.
    difference = native - clean
    dark = np.maximum(0, -difference) / np.maximum(1, clean)
    light = np.maximum(0, difference) / np.maximum(1, 255 - clean)
    opacity = np.maximum(dark, light).max(axis=2)
    magnitude = np.max(abs(difference), axis=2)
    support = face_support(points) * smoothstep(2.2, 6.5, magnitude)
    if style == 'moustache':
        # Victor's two separate native grooms are a curly moustache above the
        # mouth and a soul patch below it. Keep only the upper groom here.
        mouth = points['lipUpper']
        width = np.linalg.norm(points['leftEye'] - points['rightEye'])
        support *= (1 - smoothstep(points['lipLower'][1] + 2, points['lipLower'][1] + 6, YY))
        support *= (1 - smoothstep(width * .62, width * .71, abs(XX - mouth[0])))
    # Retain the original pigment and highlights while reducing captured skin in
    # antialiased strand edges. CV warps premultiplied RGB to avoid dark halos.
    opacity = np.minimum(1, opacity * 1.10)
    pigment = np.clip(clean + difference / np.maximum(.001, opacity[..., None]), 0, 255)
    alpha = opacity * support
    return np.dstack((pigment * alpha[..., None], 255 * alpha)).astype(np.float32)


def warp_groom(image, source, target):
    # The registered eyes set facial width. Nose, upper/lower lip and chin
    # independently anchor moustache and beard height on every identity.
    keys = ('eyes', 'nose', 'lipUpper', 'lipLower', 'chin')
    ys = lambda p: [Y - 2, *(p[k][1] for k in keys), Y + H + 2]
    centers = lambda p: [p['eyes'][0], *(p[k][0] for k in keys), p['chin'][0]]
    target_y, source_y = ys(target), ys(source)
    y_map = np.interp(YY, target_y, source_y)
    xc = np.interp(y_map, source_y, centers(source))
    xt = np.interp(YY, target_y, centers(target))
    ear_width = lambda p: p['leftEar'][0] - p['rightEar'][0]
    eye_width = lambda p: p['leftEye'][0] - p['rightEye'][0]
    # The mouth and chin track interocular scale; outer cheeks track ear span.
    side = smoothstep(.38, .90, abs(XX - xt) / (ear_width(target) / 2))
    ratio = (1 - side) * eye_width(source) / eye_width(target) + side * ear_width(source) / ear_width(target)
    x_map = xc + (XX - xt) * ratio
    return cv2.remap(image, (x_map - X).astype('float32'), (y_map - Y).astype('float32'),
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)


def fit_style(sources, points, face, style):
    donor = DONORS[style]
    groom = warp_groom(sources[style], points[donor], points[face])
    if style == 'short-beard' and face != donor:
        # The low-contrast portions of a dark beard are underdetermined against
        # dark skin. Retain their follicle coverage on lighter complexions by
        # filling under the photographed curls with registered native stubble.
        base = warp_groom(sources['stubble'], points[DONORS['stubble']], points[face])
        groom += base * .68 * (1 - groom[..., 3:4] / 255)
    return groom


def shave_mask(clean, native, points):
    # Restore the photographed jaw and the area behind the beard tip. Grow and
    # feather the affected pixels so close-ups do not keep isolated old hairs.
    change = np.max(abs(native - clean), axis=2)
    mask = smoothstep(2, 7, change) * face_support(points)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    mask = cv2.dilate(mask, np.ones((3, 3), np.uint8))
    return cv2.GaussianBlur(mask, (5, 5), .85) * face_support(points)


def scalp_in_front(assets, face, points):
    if face in ('original', 'dean'):
        return np.zeros((H, W), np.float32)
    # The full native portrait bakes a few braids, locks and sideburns over the
    # cheeks. Preserve those foreground strands when editing the whiskers.
    def layer(folder):
        with Image.open(assets.parent / folder / face / 'base.webp') as image:
            return np.asarray(image.convert('RGB').crop((X, Y, X + W, Y + H)), dtype=np.float32)
    diff = abs(layer('presets') - layer('hair-bases')).max(axis=2)
    width = points['leftEye'][0] - points['rightEye'][0]
    lateral = smoothstep(.65, .85, abs(XX - points['eyes'][0]) / width)
    coverage = smoothstep(4.5, 18, cv2.GaussianBlur(diff, (3, 3), .5)) * lateral
    return cv2.morphologyEx(coverage, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))


def jaw_skin(assets, face, clean, backdrop):
    if face == 'original':
        jacket = assets.parent / 'athlete-01/front-jacket.webp'
    elif face == 'dean':
        jacket = assets.parent / 'athlete-01/heads/jacket-dean.webp'
    else:
        jacket = assets.parent / 'hair-bases' / face / 'jacket.webp'
    with Image.open(jacket) as image:
        light = np.asarray(image.convert('RGB').crop((X, Y, X + W, Y + H)), dtype=np.float32).max(axis=2)
    # The white-gi light pass identifies cloth exposed in the photographed
    # jaw crop. Neutral studio pixels and the jacket must retain their colors.
    cloth = smoothstep(5, 32, light)
    warm = smoothstep(4, 13, clean[..., 0] - clean[..., 2])
    return (1 - backdrop) * (1 - cloth * (1 - warm))


def write_image(path, rgb, alpha):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.dstack((np.clip(rgb, 0, 255), np.clip(alpha, 0, 1) * 255))
    image = Image.fromarray(np.rint(data).astype('uint8'))
    if path.suffix == '.png':
        image.save(path, optimize=True)
    else:
        image.save(path, quality=97, method=6, alpha_quality=100)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('captures', type=Path)
    parser.add_argument('--faces', nargs='+', help='Rebuild only these completed faces and retain the other entries')
    args = parser.parse_args()
    catalog = load_json(ROOT / 'src/unreal/athleteFaceAngles.json')['faces']
    women = load_json(ROOT / 'src/unreal/feminineBodyFaces.json')
    male = [name for name in catalog if name not in women]
    target_faces = args.faces or male
    if any(face not in male for face in target_faces):
        parser.error('Every requested face must be a male Unreal preset')
    source_faces = dict.fromkeys([*target_faces, *DONORS.values()])
    raw = {key: photographs(args.captures, key) for key in source_faces}
    points = {key: frontal_landmarks(catalog[key]) for key in source_faces}
    sources = {style: groom_rgba(*raw[name], points[name], style) for style, name in DONORS.items()}
    assets = ROOT / 'public/assets/unreal-athlete/facial-hair'
    manifest = ROOT / 'src/unreal/frontFacialHair.data.json'
    registry = load_json(manifest) if args.faces and manifest.exists() else {}
    for face in target_faces:
        clean, native = raw[face]
        removal = shave_mask(clean, native, points[face])
        scalp = scalp_in_front(assets, face, points[face])
        # In a transparent projected head, a shortened beard can uncover the
        # scene behind it. Identify only background/gi in the true clean pass.
        black = 1 - smoothstep(4, 15, clean.max(axis=2))
        neutral = 1 - smoothstep(2, 10, clean[..., 0] - clean[..., 2])
        backdrop = black + (1 - black) * neutral * (1 - smoothstep(10, 26, clean.max(axis=2)))
        # In deep studio shadows the underside of a real chin can be almost
        # black. Keep the interior of the registered jaw and throat as skin;
        # only exposed backdrop beyond the facial contour can be erased.
        half_width = (points[face]['leftEar'][0] - points[face]['rightEar'][0]) / 2
        chin_x, chin_y = points[face]['chin']
        side = abs(XX - chin_x) / half_width
        jaw_edge = chin_y + 9 - 48 * np.minimum(1, side) ** 2.3
        jaw = (1 - smoothstep(.57, .90, side)) * (1 - smoothstep(jaw_edge - 4, jaw_edge + 3, YY))
        throat = (1 - smoothstep(.25, .42, side)) * (1 - smoothstep(chin_y + 12, chin_y + 27, YY))
        backdrop *= 1 - np.maximum(jaw, throat)
        skin = jaw_skin(assets, face, clean, backdrop)
        registry[face] = {
            'box': list(BOX),
            'eraseStyles': [],
            'nativeHairStyles': [],
            'landmarks': {key: np.round(v, 2).tolist() for key, v in points[face].items()},
        }
        for style in STYLES:
            if style == 'none':
                groom = np.zeros((H, W, 4), np.float32)
            elif face in ('original', 'dean') and style == 'stubble':
                groom = groom_rgba(clean, native, points[face], style)
            else:
                groom = fit_style(sources, points, face, style)
            alpha = groom[..., 3] / 255
            # Lay the photographed groom over the restored jaw in premultiplied RGB.
            cover = removal * (1 - alpha) + alpha
            premult = (clean * removal[..., None]) * (1 - alpha[..., None]) + groom[..., :3]
            result = premult / np.maximum(.001, cover[..., None])
            write_image(assets / face / f'{style}.png', result, cover)
            # The photographed clean substrate and the registered groom have
            # known, separate coverage. Keep individual whiskers and the
            # jacket out of the complexion adjustment even on dark skin.
            skin_fraction = skin * removal * (1 - alpha) / np.maximum(.001, cover)
            Image.fromarray(np.rint(255 * np.clip(skin_fraction, 0, 1)).astype('uint8')).save(
                assets / face / f'{style}-skin.png', optimize=True)
            if np.count_nonzero(cover * scalp > .35) >= 20:
                registry[face]['nativeHairStyles'].append(style)
                write_image(assets / face / f'{style}-native.png', result, cover * (1 - scalp))
            erase = removal * backdrop * (1 - alpha)
            if np.count_nonzero(erase > .25) >= 4:
                registry[face]['eraseStyles'].append(style)
                write_image(assets / face / f'{style}-erase.png', np.zeros_like(clean), erase)
            if face == 'original' and style != 'none':
                write_image(assets / 'groom' / f'{style}.webp',
                            groom[..., :3] / np.maximum(.001, alpha[..., None]), alpha)
    save_json(manifest, {key: registry[key] for key in male if key in registry})


if __name__ == '__main__':
    main()
