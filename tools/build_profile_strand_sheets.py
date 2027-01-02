"""Pack the interchangeable Profile hair sheets from matching Unreal camera passes.

Use the portrait-lit face-*.png renders and their bare/ counterparts as --lit.
For --matte, capture the same donor, groom, camera and pose in SceneColor HDR
with an unlit face occluder and only the hair groom enabled. The fourth channel
is inverse strand opacity. Each pass has a complete file naming the donor.
Run once per style. Inspect the staged output before copying it into styles/.
"""
import argparse
import json
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SPRITES = ROOT / 'public/assets/unreal-athlete/hairstyles'
TONES = json.loads((ROOT / 'src/unreal/profileGroomTones.json').read_text(encoding='utf-8'))
STYLES = ('twisted-braids', 'braided-updo', 'brush-cut', 'short-casual', 'swept-up')
LUMA = np.array([.2126, .7152, .0722], np.float32)
QUANTILES = np.unique(np.r_[.001, .005, .01, .03, np.arange(.05, 1, .025), .97, .985, .993, .998])
RINGS = (0, -8, 10, 20, 30)
WIDTH, HEIGHT = 416, 448


def portrait_curve(style):
    paths = list((SPRITES / 'fitted').glob('*/' + style + '.webp')) or [SPRITES / (style + '.webp')]
    curves = []
    for path in paths:
        rgba = np.array(Image.open(path).convert('RGBA'), np.float32)
        light = (rgba[:, :, :3] @ LUMA)[rgba[:, :, 3] > 160]
        curves.append(np.quantile(light, QUANTILES))
    return np.median(curves, axis=0)


def read_png(path, channels):
    pixels = cv.imread(str(path), cv.IMREAD_UNCHANGED if channels == 4 else cv.IMREAD_COLOR)
    if pixels is None or pixels.dtype != np.uint8 or pixels.shape != (HEIGHT, WIDTH, channels):
        raise ValueError(f'Invalid portrait camera pass {path}')
    return pixels


def separate(lit, matte, frame):
    alpha = 1 - read_png(matte / frame, 4)[:, :, 3].astype('float32') / 255
    if (alpha > 160 / 255).sum() < 1000:
        raise ValueError(f'Missing groom in {matte / frame}')
    color = cv.cvtColor(read_png(lit / frame, 3), cv.COLOR_BGR2RGB).astype('float32')
    skin = cv.cvtColor(read_png(lit / 'bare' / frame, 3), cv.COLOR_BGR2RGB).astype('float32')
    # Subtract only the exposed skin under translucent hair. Limit the
    # subtraction in cast shadows so the dark side retains its own colour.
    fraction = np.minimum(1 - alpha, .96 * ((color @ LUMA) + 3) / ((skin @ LUMA) + 3))
    blend = .70 * fraction[:, :, None]
    hair = np.maximum(0, color - blend * skin) / (1 - blend)
    light = hair @ LUMA
    # Use the surrounding hair alone to preserve detail at the antialiased edge.
    local = cv.GaussianBlur(alpha * light, (9, 9), 1.7) / np.maximum(.002, cv.GaussianBlur(alpha, (9, 9), 1.7))
    detail = (light - local) / np.maximum(12, local)
    hair *= np.clip(1 + .38 * detail, .6, 1.4)[:, :, None]
    # Quantize at the same precision as the studio's intermediate RGBA plates.
    return np.rint(np.dstack([hair, alpha * 255]).clip(0, 255) * 257) / 257.


def shade(tile, curve, reference):
    mask = tile[:, :, 3] > 0
    rgb = tile[mask, :3]
    old = rgb @ LUMA
    axis = np.maximum.accumulate(curve) + np.arange(len(curve)) * .001
    value = np.interp(old, axis, reference).astype('float32')
    extra = old > axis[-1]
    value[extra] += np.minimum(255 - value[extra], (old[extra] - axis[-1]) * .55)
    ratio = (value + 4) / (old + 4)
    rgb = (rgb - old[:, None]) * np.minimum(ratio[:, None], 2) + value[:, None]
    # profileHair.js reverses this encoding before applying the selected dye.
    tile[mask, :3] = np.power(np.maximum(0, rgb) / 255, 1 / 2.2) * 255
    return Image.fromarray(np.uint8(np.rint(tile.clip(0, 255))))


def pack(style, lit, matte, output):
    donor = TONES[style]['source']
    for source in (lit, matte):
        if (source / 'complete').read_text(encoding='utf-8').strip().lower() != donor:
            raise ValueError(f'{style} needs a complete capture of {donor} in {source}')
    reference = portrait_curve(style)
    target = output / style
    target.mkdir(parents=True, exist_ok=False)
    for ring, pitch in enumerate(RINGS):
        step = 15 if pitch else 5
        frames = [f'face-{1000 * ring + yaw:03}.png' for yaw in range(0, 360, step)]
        curves = []
        for frame in frames:
            tile = separate(lit, matte, frame)
            light = tile[tile[:, :, 3] > 160, :3] @ LUMA
            curves.append(np.quantile(light, QUANTILES))
        # Smooth exposure around each closed camera ring, including 355° to 0°.
        weight = .11 if pitch else .20
        curves = np.array(curves)
        curves = (1 - 2 * weight) * curves + weight * (np.roll(curves, -1, 0) + np.roll(curves, 1, 0))
        for start in range(0, len(frames), 12):
            sheet = Image.new('RGBA', (4 * WIDTH, 3 * HEIGHT))
            for i in range(12):
                tile = separate(lit, matte, frames[start + i])
                image = shade(tile, curves[start + i], reference)
                sheet.paste(image, ((i % 4) * WIDTH, (i // 4) * HEIGHT))
            path = target / f'{pitch}-{start * step:03}.webp'
            sheet.save(path, quality=98, alpha_quality=100, method=3)
            if Image.open(path).getchannel('A').tobytes() != sheet.getchannel('A').tobytes():
                raise ValueError(f'Strand opacity changed in {path}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('style', choices=STYLES)
    for flag in ('lit', 'matte', 'output'):
        parser.add_argument('--' + flag, type=Path, required=True)
    cv.setNumThreads(1)
    pack(**vars(parser.parse_args()))
