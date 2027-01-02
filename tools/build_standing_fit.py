"""Fit the standing artwork to paired Unreal captures without re-encoding the roster.

Pass the prior and revised frame-zero fc_pair capture directories and the original
native groom mattes. Each output WebP holds a dark camera patch above its tintable
jacket patch. The browser draws these in the existing base and jacket layers.
"""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from build_unreal_position_layers import POSITIONS, cloth_mask, from_linear, inside_outline, region, to_linear

ROOT = Path(__file__).resolve().parents[1]
STANDING = ROOT / 'public/assets/unreal-positions/standing'
CAMERA_CROP = (510, 255)
CLOTH = {'times': 4, 'rise': 0.15}


def rgb(path, box):
    with Image.open(path) as image:
        return np.array(image.convert('RGB').crop(box), dtype=np.float32)


def gray(path, box):
    with Image.open(path) as image:
        return np.array(image.convert('L').crop(box), dtype=np.float32) / 255


def check_capture(folder):
    result = json.loads((folder / 'job-result.json').read_text(encoding='utf-8-sig'))
    report = json.loads((folder / 'report.json').read_text(encoding='utf-8-sig'))
    if not result['ok'] or result['job'] != 'fc_pair' or report['status'] != 'complete':
        raise ValueError(f'Incomplete capture in {folder}')
    camera = report['spec']
    assert (camera['camera'], camera['frames'], camera['cameraFov']) == ('side', [0], 45), folder
    assert camera['cameras']['side'] == {'position': [560, 24, 115], 'aim': [0, 24, 90]}, folder
    geometry = {row['stem']: row['sameFrozenGeometry'] for row in report['outputs']}
    outputs = {row['file']: row for row in result['outputs']}
    pins = {}
    for name in ('ref__base', 'ref__lead-gi-white', 'ref__other-gi-white', 'ref__lead-belt-white', 'ref__other-belt-white'):
        file = name + '.0000.png'
        path = folder / file
        row = outputs[file]
        assert geometry[name] and (row['camera'], row['frame'], row['set']) == ('side', 0, 'dojo_tatami'), file
        with Image.open(path) as image:
            assert image.size == (2560, 1440), path
        assert row['sha256'] == hashlib.sha256(path.read_bytes()).hexdigest(), path
        pins[name] = row['sha256']
    return pins


def captures(folder, role, box):
    native = tuple(value + CAMERA_CROP[i % 2] for i, value in enumerate(box))
    base = rgb(folder / 'ref__base.0000.png', native)
    white = rgb(folder / f'ref__{role}-gi-white.0000.png', native)
    diff = np.maximum(white - base, 0)
    weight = region(diff, median=7, blur=1.8, cloth=cloth_mask(white, base, CLOTH))
    gi = diff * weight[..., None]
    belt_white = rgb(folder / f'ref__{role}-belt-white.0000.png', native)
    belt_diff = np.maximum(belt_white - base, 0)
    belt_weight = region(belt_diff, median=5, blur=1.4, cloth=cloth_mask(belt_white, base, CLOTH))
    belt = belt_diff * belt_weight[..., None]
    dark = to_linear(base)
    both = from_linear(dark + np.maximum(0, to_linear(white)-dark) + np.maximum(0, to_linear(belt_white)-dark))
    gi = np.clip(gi - np.maximum(0, gi + belt - (np.maximum.reduce([white, belt_white, both]) - base)), 0, 255)
    # Use the same hem and four-pixel blend as the full standing portrait.
    outline = [(x-native[0], y-native[1]) for x, y in POSITIONS['standing']['jacket'][role]]
    height, width = gi.shape[:2]
    jacket_share = np.clip(.5 + inside_outline(outline, width, height)/4, 0, 1).astype(np.float32)[..., None]
    return base, gi * jacket_share, gi * (1-jacket_share), belt


def variations(role, matroot, pins):
    yield Path('base.webp'), Path(f'{role}-jacket.webp'), None
    yield Path(f'heads/{role}-base-dean.webp'), Path(f'heads/{role}-jacket-dean.webp'), None
    for face, proof in pins['faces'].items():
        matte = matroot / f'{face}-{role}.png'
        assert hashlib.sha256(matte.read_bytes()).hexdigest() == proof[role]['natural']['hairMattePng'], matte
        for name, mask in [('hair-bases', None), ('presets', matte)]:
            root = Path(name) / face
            yield root / f'{role}-base.webp', root / f'{role}-jacket.webp', mask


def remapper(matrix, box, role):
    left, top, right, bottom = box
    h, w = bottom - top, right - left
    y, x = np.mgrid[:h, :w].astype(np.float32)
    xx, yy = x + left, y + top
    inverse = cv2.invertAffineTransform(np.array(matrix, dtype=np.float64).reshape(2, 3))
    sx = inverse[0, 0]*xx + inverse[0, 1]*yy + inverse[0, 2]
    sy = inverse[1, 0]*xx + inverse[1, 1]*yy + inverse[1, 2]
    # The head moves rigidly. Ease that motion out across the lower neck, then
    # use the actual new camera passes for the fabric, silhouette and lighting.
    neck = 300 if role == 'lead' else 279
    falloff = np.clip((neck + 115 - yy) / 115, 0, 1)
    falloff = falloff * falloff * (3 - 2 * falloff)
    edge = np.clip(np.minimum.reduce([x, w-1-x, y, h-1-y]) / 12, 0, 1)

    def warp(data, weight=falloff):
        wx = (x + (sx - xx) * weight * edge).astype(np.float32)
        wy = (y + (sy - yy) * weight * edge).astype(np.float32)
        return cv2.remap(data, wx, wy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return warp, edge[..., None], falloff


def aim_eye(image, center, delta, occlusion):
    # Pull the sampled iris to the final native pupil location. Feather across
    # the surrounding eye without moving the brow, face outline or overlying hair.
    px, py = center + delta
    x, y = int(round(px))-12, int(round(py))-11
    yy, xx = np.mgrid[y:y+23, x:x+25].astype(np.float32)
    distance = ((xx-px)/8)**2 + ((yy-py)/5.5)**2
    weight = np.clip((1-distance)/0.75, 0, 1)
    weight *= 1-occlusion[y:y+23, x:x+25]
    sx = xx - delta[0]*weight
    sy = yy - delta[1]*weight
    patch = cv2.remap(image, sx.astype(np.float32), sy.astype(np.float32), cv2.INTER_LINEAR)
    result = image.copy()
    result[y:y+23, x:x+25] = patch
    return result


def eye_center(role, face, record, eyes):
    affine = np.array(record['transform']).reshape(2, 3)
    return affine @ [*eyes[role][face], 1] - record['box'][:2]


def hair_contact(role, x, y):
    # The longer posterior strands previously rested on the gi. These contact
    # curves follow the revised shoulder contour in native camera coordinates.
    distance = (531-x)*.54 if role == 'lead' else (x-1061)*.47
    drop = np.clip(distance, 0, 62) * np.clip((y-150)/55, 0, 1)
    dx = drop*.14 * (1 if role == 'lead' else -1)
    return x-dx, y-drop


def sample(image, x, y):
    return cv2.remap(image, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR)


def draped_sprites(role, record, output):
    sprites = json.loads((ROOT / 'src/unreal/standingHairstyles.json').read_text())
    left, top, width, height = sprites['boxes'][role]['celeste']['straight-bangs']
    matrix = np.array(record['transform']).reshape(2, 3)
    inverse = cv2.invertAffineTransform(matrix)
    destination = output / 'hairstyles' / role
    destination.mkdir(parents=True, exist_ok=True)
    for file in (STANDING / 'hairstyles' / role).glob('straight-bangs-*.webp'):
        source = np.asarray(Image.open(file).convert('RGBA'), dtype=np.float32)
        h, w = source.shape[:2]
        yy, xx = np.mgrid[:h, :w].astype(np.float32)
        x, y = left + xx*width/w, top + yy*height/h
        px, py = hair_contact(role, matrix[0,0]*x+matrix[0,1]*y+matrix[0,2], matrix[1,0]*x+matrix[1,1]*y+matrix[1,2])
        sx = (inverse[0,0]*px+inverse[0,1]*py+inverse[0,2]-left)*w/width
        sy = (inverse[1,0]*px+inverse[1,1]*py+inverse[1,2]-top)*h/height
        source[:,:,:3] *= source[:,:,3:]/255
        bent = sample(source, sx, sy)
        bent[:,:,:3] *= 255/np.maximum(bent[:,:,3:], 1)
        Image.fromarray(np.clip(np.rint(bent), 0, 255).astype(np.uint8)).save(destination/file.name, lossless=True)


def feminine_lookup(pose, x, y):
    # The same fit as build_feminine_standing.mjs, in the full 1620px crop.
    # Displacements and lighting were drawn on a 1080px reference.
    u, v = x/1.5, y/1.5
    left, top, right, bottom = [int(np.floor(n*1.5+.5)) for n in pose['area']]
    area = (x >= left) & (y >= top) & (x < right) & (y < bottom)
    def influence(point):
        cx, cy, rx, ry = point[:4]
        return np.maximum(1 - ((u-cx)/rx)**2 - ((v-cy)/ry)**2, 0)**2 * area
    dx, dy = np.zeros_like(x), np.zeros_like(y)
    for point in pose['points']:
        weight = influence(point)
        dx += point[4]*weight
        dy += point[5]*weight
    gain = sum(influence(light)*light[4] for light in pose['light']) + 1
    return x-dx*1.5, y-dy*1.5, gain[..., None]


def bilinear(pixels, x, y):
    height, width = pixels.shape[:2]
    x, y = np.clip(x, 0, width-1), np.clip(y, 0, height-1)
    ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x-ix)[..., None], (y-iy)[..., None]
    right, below = np.minimum(ix+1, width-1), np.minimum(iy+1, height-1)
    top = pixels[iy, ix]*(1-fx) + pixels[iy, right]*fx
    bottom = pixels[below, ix]*(1-fx) + pixels[below, right]*fx
    return (1-fy)*top + fy*bottom


def feminine_plates(role, record, output, intermediate):
    poses = json.loads((ROOT / 'tools/feminine_standing_landmarks.json').read_text())
    faces = json.loads((ROOT / 'src/unreal/feminineBodyFaces.json').read_text())
    x, y, w, h = record['box']
    yy, xx = np.mgrid[:h, :w].astype(np.float64)
    sx, sy, gain = feminine_lookup(poses[role], xx+x, yy+y)
    def fit_atlas(atlas, layers):
        source = intermediate[atlas] if atlas in intermediate else np.array(Image.open(output/atlas).convert('RGB'))
        fitted = []
        for i, file in enumerate(layers):
            full = np.array(Image.open(STANDING/file).convert('RGB'))
            full[y:y+h, x:x+w] = source[i*h:(i+1)*h]
            plate = bilinear(full, sx, sy)
            if 'jacket' in file.name:
                plate *= gain
            fitted.append(np.clip(np.floor(plate+.5), 0, 255).astype(np.uint8))
        target = output / 'feminine' / atlas
        target.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(np.concatenate(fitted)).save(target, lossless=True, method=4)
    fit_atlas(Path(f'{role}-waist.webp'), [Path(f'{role}-pants.webp'), Path(f'{role}-belt.webp')])
    for face in faces:
        for kind in ('presets', 'hair-bases'):
            folder = Path(kind)/face
            jacket = folder/f'{role}-jacket.webp'
            fit_atlas(jacket, [folder/f'{role}-base.webp', jacket])

    # The face and scalp are fixed by the body fit. Sample the same displacement
    # on the ends of the transferable long groom that reach the fitted shoulder.
    sprites = json.loads((ROOT / 'src/unreal/standingHairstyles.json').read_text())
    left, top, width, height = sprites['boxes'][role]['celeste']['straight-bangs']
    matrix = np.array(record['transform']).reshape(2, 3)
    inverse = cv2.invertAffineTransform(matrix)
    for file in (output/'hairstyles'/role).glob('straight-bangs-*.webp'):
        pixels = np.asarray(Image.open(file).convert('RGBA'), dtype=np.float64)
        sh, sw = pixels.shape[:2]
        yy, xx = np.mgrid[:sh, :sw].astype(np.float64)
        x, y = left + xx*width/sw, top + yy*height/sh
        px, py, _ = feminine_lookup(poses[role], matrix[0,0]*x+matrix[0,1]*y+matrix[0,2], matrix[1,0]*x+matrix[1,1]*y+matrix[1,2])
        sx = (inverse[0,0]*px + inverse[0,1]*py + inverse[0,2]-left)*sw/width
        sy = (inverse[1,0]*px + inverse[1,1]*py + inverse[1,2]-top)*sh/height
        pixels[:,:,:3] *= pixels[:,:,3:]/255
        fit = bilinear(pixels, sx, sy)
        fit[:,:,:3] *= 255/np.maximum(fit[:,:,3:], 1)
        target = output/'feminine'/'hairstyles'/role/file.name
        target.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(np.clip(np.floor(fit+.5), 0, 255).astype(np.uint8)).save(target, lossless=True)


def legacy_eyes(role, record, eyes, warp, output):
    box = record['box']
    x, y, w, h = box
    area = (x, y, x+w, y+h)
    origin = (500, 80) if role == 'lead' else (880, 40)
    delta = np.array(record['irisDelta'], dtype=np.float32)
    tiles = {}
    for face in ('original', 'dean'):
        center = eye_center(role, face, record, eyes)
        cx, cy = np.rint(center + delta).astype(int)
        rect = [int(x+cx-12), int(y+cy-11), 25, 23]
        names = []
        pictures = []
        base = Image.open(STANDING / ('base.webp' if face == 'original' else f'heads/{role}-base-dean.webp')).convert('RGBA')
        for file in sorted((STANDING / 'heads').glob(f'{role}-{face}-*.webp')):
            composite = base.copy()
            with Image.open(file) as sprite:
                composite.alpha_composite(sprite.convert('RGBA'), origin)
            moved = warp(np.array(composite.convert('RGB').crop(area)), np.ones((h, w), np.float32))
            corrected = aim_eye(moved, center, delta, np.zeros((h,w), np.float32))
            tile = corrected[cy-11:cy+12, cx-12:cx+13]
            yy, xx = np.mgrid[-11:12, -12:13]
            alpha = np.clip((1-(xx/11)**2-(yy/8)**2)*4, 0, 1)*255
            pictures.append(np.dstack([tile, np.rint(alpha).astype(np.uint8)]))
            names.append(file.stem)
        assert names
        atlas = output / f'eyes-{role}-{face}.webp'
        Image.fromarray(np.concatenate(pictures, axis=1)).save(atlas, lossless=True, method=4)
        tiles[face] = {'box': rect, 'names': names}
    return tiles


def build(before, after, matte_root, output, eye_index, proof_path):
    proof = {'before': check_capture(before), 'after': check_capture(after)}
    fit = json.loads((ROOT / 'src/unreal/standingFit.json').read_text())
    pins = json.loads((ROOT / 'src/unreal/athletePresetStanding.pins.json').read_text())
    eyes = json.loads((ROOT / 'tools/standing_eye_centers.json').read_text())
    fitted_faces = json.loads((ROOT / 'src/unreal/feminineBodyFaces.json').read_text())
    atlases = {}
    cv2.setNumThreads(1)
    for role, record in fit.items():
        x, y, w, h = record['box']
        box = (x, y, x+w, y+h)
        old = captures(before, role, box)
        new = captures(after, role, box)
        warp, edge, falloff = remapper(record['transform'], box, role)
        yy, xx = np.mgrid[:h, :w].astype(np.float32)
        contact_x, contact_y = hair_contact(role, xx+x, yy+y)
        rigid = np.ones((h, w), np.float32)
        # The neutral pants and belt are shared by every face. Update their
        # occlusion where the fitted sleeve crosses the upper edge of the belt.
        wardrobe = []
        for kind, native in zip(('pants', 'belt'), new[2:]):
            source = rgb(STANDING / f'{role}-{kind}.webp', box)
            wardrobe.append(np.clip(np.rint(source + edge*(native-source)), 0, 255).astype(np.uint8))
        output.mkdir(exist_ok=True, parents=True)
        Image.fromarray(np.concatenate(wardrobe)).save(output / f'{role}-waist.webp', lossless=True, method=4)
        # These plates only feed the final fitted jackets. Keep the lossless pixels in memory.
        intermediate = {}
        for base_file, jacket_file, hair_file in variations(role, matte_root, pins):
            hair = gray(hair_file, box) if hair_file else np.zeros((h, w), np.float32)
            # Long native hair remains in its original depth order at the nape.
            # A donor's hair mask was measured from that same black/white pass.
            motion = np.maximum(falloff, cv2.GaussianBlur(hair, (0, 0), 4))
            cover = warp(hair, motion)
            src_base = rgb(STANDING / base_file, box)
            src_jacket = rgb(STANDING / jacket_file, box)
            prior = [warp(layer, motion) for layer in old[:2]]
            custom = [warp(layer, motion) for layer in (src_base, src_jacket)]
            reference_light = prior[1].mean(axis=2)
            custom_light = custom[1].mean(axis=2)
            # Where a custom neck, beard or groom occluded the old jacket, only
            # the part of the cloth visible in that camera contributes its change.
            visibility = np.ones_like(cover)
            strong = reference_light > 40
            visibility[strong] = np.clip((custom_light[strong] + 5) / (reference_light[strong] + 1), 0, 1)
            if base_file != Path('base.webp'):
                garment = np.maximum(reference_light, new[1].mean(axis=2))
                visibility *= np.clip(garment / 22, 0, 1)
            visibility = np.minimum(visibility, 1-cover)[..., None]
            cleared = (reference_light > 18) & (new[0].max(axis=2)<4) & (new[1].max(axis=2)<4)
            clean_background = (cleared*(1-cover))[..., None]
            result = []
            for source, moved, reference, target in zip((src_base, src_jacket), custom, prior, new):
                # The original athletes have a direct native capture of the new
                # pose, including their irises and the skin revealed at the nape.
                fitted = target if base_file == Path('base.webp') else moved + (target - reference) * visibility
                fitted = fitted*(1-clean_background) + target*clean_background
                result.append(np.clip(np.rint(source + edge * (fitted - source)), 0, 255).astype(np.uint8))
            if base_file != Path('base.webp'):
                face = 'dean' if base_file.parts[0] == 'heads' else base_file.parts[1]
                result[0] = aim_eye(result[0], eye_center(role, face, record, eyes),
                                    np.array(record['irisDelta'], dtype=np.float32), cover)
            if base_file.parts[:2] == ('presets', 'celeste'):
                # Recompose her captured hair over the fitted hairless plates.
                # Only her long rear strands need a second contact motion.
                bald_dir = Path('hair-bases/celeste')
                atlas = bald_dir / jacket_file.name
                bald = (intermediate[atlas].astype(np.float32) if atlas in intermediate
                        else np.asarray(Image.open(output / atlas).convert('RGB'), dtype=np.float32))
                alpha = hair[..., None]
                bent_alpha = sample(warp(hair, rigid), contact_x-x, contact_y-y)[..., None]
                for i, (source, filename) in enumerate([(src_base, base_file.name), (src_jacket, jacket_file.name)]):
                    bare = rgb(STANDING / bald_dir / filename, box)
                    foreground = np.where(alpha > .005, source-bare*(1-alpha), 0)
                    bent = sample(warp(foreground, rigid), contact_x-x, contact_y-y)
                    composite = bald[i*h:(i+1)*h]*(1-bent_alpha) + bent
                    result[i] = np.clip(np.rint(composite), 0, 255).astype(np.uint8)
            if jacket_file.parts[0] in ('presets', 'hair-bases') and jacket_file.parent.name in fitted_faces:
                intermediate[jacket_file] = np.concatenate(result, axis=0)
                continue
            destination = output / jacket_file
            destination.parent.mkdir(parents=True, exist_ok=True)
            # Lossless patches keep native hair, beards and small eye details.
            Image.fromarray(np.concatenate(result, axis=0)).save(destination, lossless=True, method=4)
        atlases[role] = legacy_eyes(role, record, eyes, warp, output)
        draped_sprites(role, record, output)
        feminine_plates(role, record, output, intermediate)
    eye_index.write_text(json.dumps(atlases, indent=2) + '\n', encoding='utf-8')
    # Pins the complete release to the camera frames, including the small
    # legacy eye atlases. File names are relative to the standing patch folder.
    digest = hashlib.sha256()
    for name in sorted(file.relative_to(output).as_posix() for file in output.rglob('*.webp')):
        digest.update(f'{name} {hashlib.sha256((output / name).read_bytes()).hexdigest()}\n'.encode())
    proof['patchSetSha256'] = digest.hexdigest()
    proof_path.write_text(json.dumps(proof, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('groom_mattes', type=Path)
    parser.add_argument('--output', type=Path, default=STANDING / 'shoulders')
    parser.add_argument('--eye-index', type=Path, default=ROOT / 'src/unreal/standingEyeTiles.json')
    parser.add_argument('--proof', type=Path, default=ROOT / 'src/unreal/standingFit.pins.json')
    args = parser.parse_args()
    build(args.before, args.after, args.groom_mattes, args.output, args.eye_index, args.proof)
