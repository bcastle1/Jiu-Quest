"""Trim, shelf-pack, and losslessly verify the two already registered film overlays.

Run with an input release root holding the original uniform atlases and a distinct
output root. The output contains the two film track files and their four WebPs.
"""
import argparse
import hashlib
import json
import math
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image


def allocate(rectangles, width):
    """Pack by descending height. Each rectangle has a one-pixel transparent border."""
    shelves = []
    positions = {}
    height = 0
    for index, (w, h) in sorted(enumerate(rectangles), key=lambda item: -item[1][1]):
        if not w:
            continue
        padded_w, padded_h = w + 2, h + 2
        choices = [row for row in shelves if row[1] >= padded_h and row[2] + padded_w <= width]
        if choices:
            row = min(choices, key=lambda s: (s[1] - padded_h, width - s[2] - padded_w))
        else:
            row = [height, padded_h, 0]
            shelves.append(row)
            height += padded_h
        positions[index] = (row[2] + 1, row[0] + 1)
        row[2] += padded_w
    return height, positions


def source_tiles(sheet, spec):
    tw, th, cols = spec['tileWidth'], spec['tileHeight'], spec['columns']
    for index, (dx, dy) in enumerate(spec['origins']):
        sx, sy = index % cols * tw, index // cols * th
        tile = sheet.crop((sx, sy, sx + tw, sy + th))
        box = tile.getchannel('A').getbbox()
        if box is None:
            yield None, (0, 0)
        else:
            yield tile.crop(box), (dx + box[0], dy + box[1])


def pack_layer(src, dst, spec):
    source_file = src / 'public' / spec['src'].lstrip('/')
    destination_file = dst / 'public' / spec['src'].lstrip('/')
    destination_file.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source_file) as image:
        source_size = image.size
        tiles = list(source_tiles(image.convert('RGBA'), spec))
    rectangles = [tile.size if tile is not None else (0, 0) for tile, _ in tiles]
    minimum = math.ceil(math.sqrt(sum((w + 2) * (h + 2) for w, h in rectangles)))
    possibilities = []
    for width in range(max(1024, minimum // 32 * 32 - 192), minimum + 385, 32):
        height, positions = allocate(rectangles, width)
        possibilities.append((max(width, height), width * height, width, height, positions))
    _, _, width, height, positions = min(possibilities, key=lambda item: item[:2])
    packed = Image.new('RGBA', (width, height))
    cells = []
    for index, (tile, (dx, dy)) in enumerate(tiles):
        if tile is None:
            cells.append([0, 0, 0, 0, 0, 0])
            continue
        sx, sy = positions[index]
        packed.paste(tile, (sx, sy))
        cells.append([sx, sy, *tile.size, dx, dy])
    packed.save(destination_file, lossless=True, exact=True, method=6)

    with Image.open(destination_file) as image:
        verified = image.convert('RGBA')
        for index, (tile, _) in enumerate(tiles):
            if tile is None:
                continue
            sx, sy, w, h, _, _ = cells[index]
            before = np.asarray(tile)
            after = np.asarray(verified.crop((sx, sy, sx+w, sy+h)))
            # Compare color including partially transparent edge pixels. Pixels
            # outside the crop have zero alpha in the original frame by construction.
            if not np.array_equal(before, after):
                raise ValueError(f'RGBA changed in {source_file.name} frame {index}')
    print(f'{source_file.name}: {source_size} to {packed.size}, {len(cells)} frames RGBA-exact', flush=True)
    return {
        'src': spec['src'], 'width': width, 'height': height,
        'sourceAtlasSha256': hashlib.sha256(source_file.read_bytes()).hexdigest(),
        'sha256': hashlib.sha256(destination_file.read_bytes()).hexdigest(),
        'cells': cells,
    }


# The winning and receiving shots have different lighting, movement and visible
# cloth texture. These are the smallest checked encodes satisfying the RGB bound.
WEB_QUALITY = {
    'fighter': {'cleanup': 74, 'occlusion': 97},
    'opponent': {'cleanup': 74, 'occlusion': 88},
}


def encode_for_web(root, film, role, layer, spec):
    output = root / 'public' / spec['src'].lstrip('/')
    with Image.open(output) as image:
        rgba = np.array(image.convert('RGBA'))
    if layer == 'occlusion':
        # Keep first-generation photographic RGB wherever the alpha restores a
        # hand or garment in front of the replacement head.
        with subprocess.Popen(
            ['ffmpeg', '-v', 'error', '-i', str(film), '-pix_fmt', 'rgb24',
             '-f', 'rawvideo', 'pipe:1'], stdout=subprocess.PIPE
        ) as decoder:
            for sx, sy, w, h, x, y in spec['cells']:
                data = decoder.stdout.read(1280 * 720 * 3)
                frame = np.frombuffer(data, dtype=np.uint8).reshape(720, 1280, 3)
                rgba[sy:sy+h, sx:sx+w, :3] = frame[y:y+h, x:x+w]
            if decoder.stdout.read(1) or decoder.wait() != 0:
                raise ValueError(f'Unexpected frame count or decode failure in {film}')
    quality = WEB_QUALITY[role][layer]
    if layer == 'occlusion' and 'priorMaskAtlasSha256' in spec:
        # The refined hand and cloth outlines have denser photographed detail.
        quality = {'fighter': 98, 'opponent': 90}[role]
    baseline = spec['sha256']
    Image.fromarray(rgba).save(output, quality=quality, method=5, alpha_quality=100)
    with Image.open(output) as image:
        decoded = np.asarray(image.convert('RGBA'))
        if not np.array_equal(decoded[:, :, 3], rgba[:, :, 3]):
            raise ValueError(f'Alpha changed in {output.name}')
        visible = rgba[:, :, 3] > 0
        difference = np.abs(decoded[:, :, :3][visible].astype('int16') - rgba[:, :, :3][visible])
        if difference.mean() > 1.5:
            raise ValueError(f'Visible RGB exceeds the verified film bound in {output.name}')
    spec.update(losslessPackedSha256=baseline, encodingQuality=quality,
                sha256=hashlib.sha256(output.read_bytes()).hexdigest())

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--films', type=Path, help='original MP4 folder for the checked web encodes')
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error('The output root must be separate from the source release.')
    track_dir = Path('src/unreal/clipFaceTracks')
    (args.output / track_dir).mkdir(parents=True, exist_ok=True)
    for side in ('fighter', 'opponent'):
        relative = track_dir / f'film-{side}.json'
        track = json.loads((args.source / relative).read_text(encoding='utf8'))
        for key in ('cleanup', 'occlusion'):
            source_spec = track[key]
            track[key] = pack_layer(args.source, args.output, source_spec)
            if 'priorMaskAtlasSha256' in source_spec:
                track[key]['priorMaskAtlasSha256'] = source_spec['priorMaskAtlasSha256']
            if args.films:
                film = args.films / (side + '-' + track['sha256'][:12] + '.mp4')
                if hashlib.sha256(film.read_bytes()).hexdigest() != track['sha256']:
                    raise ValueError(f'Film source changed: {film}')
                encode_for_web(args.output, film, side, key, track[key])
        (args.output / relative).write_text(json.dumps(track, separators=(',', ':')) + '\n', encoding='utf8')


if __name__ == '__main__':
    main()
