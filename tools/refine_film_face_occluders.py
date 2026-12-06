"""Refine the photographed foreground of the two fixed-camera arm-lock films.

The input release must contain the uniform-grid source mattes and original
tracks. Extract both published clips to fighter-rgb/000.png ... 320.png and
opponent-rgb/000.png ... 320.png with ffmpeg -start_number 0. Pass that parent
as frames. Pack the resulting uniform release with pack_film_face_atlases.py.
"""

import argparse
import hashlib
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


BRUSH = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))


def frame_crop(frames, role, number, crop):
    with Image.open(frames / (role + '-rgb') / f'{number:03}.png') as image:
        return np.asarray(image.crop(crop).convert('RGB'), dtype=np.float32)


def connected_hand(image, valid, u, v, role, number):
    r, g, b = image.transpose(2, 0, 1)
    warm = (r > 52) & (r - g > 11) & (r - b > 21) & (g > 14)
    edge = valid & (r > 30) & (r - g > 5) & (r - b > 11)
    components = cv2.morphologyEx(edge.astype('uint8'), cv2.MORPH_CLOSE, BRUSH)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(components, 8)
    # A hand reaches beyond the original head silhouette. The rival's face enters
    # from above in the final part of the receiving shot.
    if role == 'fighter':
        exterior = (abs(u) > .54) | (v > .36)
    elif number >= 303:
        exterior = v < -.30
    else:
        exterior = (abs(u) > .47) | (v > .28)

    hand = np.zeros_like(valid)
    for index in range(1, count):
        blob = labels == index
        if (stats[index, cv2.CC_STAT_AREA] >= 110
                and np.count_nonzero(blob & warm) >= 42
                and np.count_nonzero(blob & exterior) >= 17):
            hand |= blob
    return hand


def retain_foreground(current, other, valid, u, v, role, number):
    r, g, b = current.transpose(2, 0, 1)
    brightness = current.mean(2)
    other_brightness = other.mean(2)
    # The two takes exchange the uniform colors while preserving frame positions.
    # The brightness difference distinguishes navy fabric from a floor shadow.
    navy = (b > r + 4) & (other_brightness - brightness > 17) & (b < 170)
    white = ((np.min(current, axis=2) > 58) & (brightness - other_brightness > 21)
             & (r - b < 35) & (g - b < 35))
    collar = white & (abs(u) < .32) & (v > .47)
    hand = connected_hand(current, valid, u, v, role, number)
    if role == 'fighter':
        sleeve = navy & (v > -.05)
        if 204 <= number <= 305:
            sleeve |= white & (u < .27) & (v > -.1)
        if number <= 129:
            hand &= (v > .14) | (abs(u) > .65)
        elif number <= 178:
            hand &= (u < -.37) | (u > .38) | (v > .39)
        foreground = hand | sleeve | collar
    else:
        foreground = hand | collar
        if 171 <= number <= 303:
            foreground |= navy
        if 40 <= number <= 85:
            # The other grappler's head crosses the receiving player's cheek.
            foreground |= (u < -.16) & (v > -.12) & ~white & ((r > b + 3) | (b > r + 5))
    # Preserve the source antialiasing around corroborated hands, fabric and hair.
    keep = cv2.dilate(foreground.astype('uint8'), BRUSH).astype(bool)
    if role == 'fighter' and number <= 37:
        keep &= (abs(u) > .72) | (v > .23)
    return keep


def refine(source, frames, output, role, alternate):
    relative = Path(f'src/unreal/clipFaceTracks/film-{role}.json')
    track = json.loads((source / relative).read_text(encoding='utf8'))
    spec = track['occlusion']
    asset = Path('public') / spec['src'].lstrip('/')
    (output / asset).parent.mkdir(parents=True, exist_ok=True)
    (output / relative).parent.mkdir(parents=True, exist_ok=True)

    with Image.open(source / asset) as image:
        pixels = np.array(image.convert('RGBA'))
    width, height, columns = spec['tileWidth'], spec['tileHeight'], spec['columns']
    gy, gx = np.mgrid[:height, :width]
    for number, ((ox, oy), pose) in enumerate(zip(spec['origins'], track['poses'], strict=True)):
        sx, sy = number % columns * width, number // columns * height
        tile = pixels[sy:sy+height, sx:sx+width]
        alpha = tile[:, :, 3]
        valid = alpha > 0
        if not valid.any():
            continue
        crop = (ox, oy, ox + width, oy + height)
        current = frame_crop(frames, role, number, crop)
        other = frame_crop(frames, alternate, number, crop)
        cx, cy, w, h, roll = pose[:5]
        dx, dy = gx + ox - cx, gy + oy - cy
        c, s = np.cos(np.radians(roll)), np.sin(np.radians(roll))
        u, v = (c * dx + s * dy) / w, (-s * dx + c * dy) / h
        keep = retain_foreground(current, other, valid, u, v, role, number)
        tile[:, :, 3] = np.where(keep, alpha, 0)
        tile[:, :, :3] = current
        tile[tile[:, :, 3] == 0, :3] = 0

    Image.fromarray(pixels).save(output / asset, lossless=True, exact=False, method=3)
    spec['priorMaskAtlasSha256'] = hashlib.sha256((source / asset).read_bytes()).hexdigest()
    (output / relative).write_text(json.dumps(track, separators=(',', ':')) + '\n', encoding='utf8')
    cleanup = Path('public') / track['cleanup']['src'].lstrip('/')
    shutil.copyfile(source / cleanup, output / cleanup)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('source', 'frames', 'output'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    if args.output.resolve() in (args.source.resolve(), args.frames.resolve()):
        parser.error('Use a distinct output folder so the original footage and mattes remain available.')
    for role, alternate in [('fighter', 'opponent'), ('opponent', 'fighter')]:
        refine(args.source, args.frames, args.output, role, alternate)


if __name__ == '__main__':
    main()
