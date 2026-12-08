"""Build the registered side-view neck displacement from the 1620 x 1080 Unreal still."""
from pathlib import Path
from hashlib import sha256

import numpy as np
from PIL import Image


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def neck_weight(x, y):
    # The rear collar point and its tangent come from the neutral side plate.
    # Collapse the exposed skin along the collar normal, keeping the skull rigid.
    distance = .87 * (x - 585) - .5 * (y - 241)
    weight = smooth(0, 35, distance) * (1 - smooth(312, 344, y))
    return weight * smooth(435, 470, x) * (1 - smooth(755, 795, x))


def build():
    width = 1620
    y, x = np.mgrid[0:271, 0:406] * 4
    weight = neck_weight(x, y)
    # Four percent of the registered stage width sets the displacement scale.
    rgb = np.full((*x.shape, 3), 128, dtype=np.uint8)
    rgb[:, :, 0] = np.rint(128 + weight * 21 / (.04 * width) * 255)
    rgb[:, :, 1] = np.rint(128 - weight * 18 / (.04 * width) * 255)
    target = Path(__file__).resolve().parents[1] / 'src/unreal/standingReferenceNeck.png'
    Image.fromarray(rgb).save(target, optimize=True)


def fit_greeting_motion(shot, proof, public, source):
    """Ease the fitted neutral endpoints into and out of the native bow."""
    assert sha256(source.read_bytes()).hexdigest() == proof['atlasSha256']
    atlas = np.array(Image.open(source).convert('RGB'))
    motion = shot['motion']
    gw, gh = motion['gridWidth'], motion['gridHeight']
    gy, gx = np.mgrid[0:gh, 0:gw]
    # The two neutral keys share the standing plate inside the wider greeting camera.
    keys = shot['keys']
    end = shot['frames'] - 1
    for frame in range(shot['frames']):
        if frame < keys[1]['startFrame']:
            strength = 1 - smooth(0, keys[1]['startFrame'] - 1, frame)
            key = keys[0]
        elif frame >= keys[-1]['startFrame']:
            strength = smooth(keys[-1]['startFrame'], end, frame)
            key = keys[-1]
        else:
            continue
        lx, ly, cw, ch = key.get('crop', shot['crop'])
        nx, ny, nw, nh = key['sourceCrop']
        sx = (cw / shot['width']) * (1620 / nw)
        sy = (ch / shot['height']) * (1080 / nh)
        left = (frame % motion['columns']) * gw
        top = (frame // motion['columns']) * gh
        pair = atlas[top:top+gh, left:left+gw, :2]
        dx, dy = (pair.astype(float).transpose(2, 0, 1) - 128) * motion['scale']
        x = (lx-nx) * 1620/nw + (gx/(gw-1)*shot['width'] + dx) * sx
        y = (ly-ny) * 1080/nh + (gy/(gh-1)*shot['height'] + dy) * sy
        weight = neck_weight(x, y) * strength
        pair[:, :, 0] = np.rint(128 + (dx + 21*weight/sx) / motion['scale']).clip(0, 255)
        pair[:, :, 1] = np.rint(128 + (dy - 18*weight/sy) / motion['scale']).clip(0, 255)

    original = public / shot['motion']['atlas'].lstrip('/')
    file = original.with_name('match-greeting-neck-fit.png')
    Image.fromarray(atlas).save(file, optimize=True)
    digest = sha256(file.read_bytes()).hexdigest()
    fitted = original.with_name(original.stem.rsplit('-', 1)[0] + '-' + digest[:12] + '.png')
    file.replace(fitted)
    motion['atlas'] = '/' + fitted.relative_to(public).as_posix()
    proof['nativeMotionAtlasSha256'] = proof['atlasSha256']
    proof['atlasSha256'] = digest


if __name__ == '__main__':
    build()
