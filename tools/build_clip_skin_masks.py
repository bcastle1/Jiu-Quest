"""Register coarse skin ownership for the released films without shipping extra videos.

The paired Straight Arm Lock renders exchange uniforms and complexions at identical
poses. The takedowns use the registered head, palms and nearby sleeves or trousers.
The browser applies its full-resolution pigment mask inside these ownership regions.
"""
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from build_takedown_body_plates import body_locations

ROOT = Path(__file__).resolve().parents[1]
TRACKS = ROOT / "src/unreal/clipFaceTracks"
ASSETS = ROOT / "public/assets"
SCALE = 4
COLUMNS = 8


def nearest(seed):
    return cv2.distanceTransform((~seed).astype("uint8"), cv2.DIST_L2, 3)


def head_area(pose, xx, yy):
    x, y, width, height, angle = pose[:5]
    dx, dy = xx - x / SCALE, yy - y / SCALE
    angle = np.deg2rad(angle)
    u = dx * np.cos(angle) + dy * np.sin(angle)
    v = -dx * np.sin(angle) + dy * np.cos(angle)
    return (u / max(1, width * .62 / SCALE))**2 + (v / max(1, height * .72 / SCALE))**2 < 1


def players(frame, other, track, name, index):
    rgb = frame.astype("int16")
    r, g, b = rgb.transpose(2, 0, 1)
    yy, xx = np.indices(r.shape)
    head = head_area(track["poses"][index], xx, yy)
    skin = (r > b + 9) & (r > g + 3) & (g > b - 3) & (r > 18)
    if other is not None:
        change = (rgb - other.astype("int16")).mean(axis=2)
        # White-gi skin is darker than the blue-gi take at the same point.
        own = skin & (change < -4)
        rival = skin & (change > 4)
        skin &= (nearest(own | rival) < 4)
        white = nearest(own) <= nearest(rival)
    else:
        places = body_locations(name, index)
        # Limit clothing matches to the registered athletes' neighborhoods.
        shoulders = [places[side][0] / SCALE for side in ("white", "blue")]
        near = np.minimum.reduce([np.hypot(xx-x, yy-y) for x, y in shoulders]) < 105
        light = near & (r > 80) & (abs(g-r) < 9) & (abs(b-r) < 13)
        navy = near & (b-r > 4) & (b-g > 2)
        scores = [nearest(light), nearest(navy)]
        for i, side in enumerate(("white", "blue")):
            for hand, visibility in places[side][2]:
                if visibility <= .2:
                    continue
                x, y = hand[:2] / SCALE
                d = np.hypot(xx - x, yy - y)
                scores[i] = np.minimum(scores[i], (d - 2) * 1.5)
        white = scores[0] < scores[1]
        white = np.where(head & (scores[1] > 1.5), True, white)
        skin &= near & (np.minimum(*scores) < 29)
    a = cv2.dilate((skin & white).astype("uint8"), np.ones((5, 5), "uint8")) > 0
    bmask = cv2.dilate((skin & ~white).astype("uint8"), np.ones((5, 5), "uint8")) > 0
    role = np.where(a & (~bmask | white), 1, np.where(bmask, 2, 0)).astype("uint8")
    # The replacement face can extend slightly beyond its recorded actor.
    role[head & (role != 2)] = 3
    return role


def build(names, movies):
    tracks = [json.loads((TRACKS / (n+".json")).read_text()) for n in names]
    videos = [cv2.VideoCapture(str(x)) for x in movies]
    frames = tracks[0]["frames"]
    w, h = tracks[0]["width"]//SCALE, tracks[0]["height"]//SCALE
    sheets = [np.zeros(((frames+COLUMNS-1)//COLUMNS*h, COLUMNS*w), "uint8") for _ in names]
    for n in range(frames):
        small = []
        for video in videos:
            ok, frame = video.read()
            assert ok
            small.append(cv2.resize(frame[:, :, ::-1], (w, h), interpolation=cv2.INTER_AREA))
        x, y = (n%COLUMNS)*w, (n//COLUMNS)*h
        for i, name in enumerate(names):
            roles = players(small[i], small[1-i] if len(names)==2 else None, tracks[i], name,n)
            sheets[i][y:y+h,x:x+w] = roles
    for name, sheet in zip(names, sheets):
        # Store a single indexed 2-bit channel, decoded by the browser as 0/85/170/255.
        out = Image.fromarray(sheet).convert("P")
        out.putpalette([channel for i in range(4) for channel in [i*85]*3])
        out.save(ASSETS / "clip-face-tracks" / ("skin-" + name + ".png"), bits=2, optimize=True)


if __name__ == "__main__":
    cv2.setNumThreads(2)
    build(["film-fighter", "film-opponent"], [next((ASSETS/"unreal-films/straight-armlock").glob(role+"-*.mp4")) for role in ("fighter", "opponent")])
    for name, directory in [("double-leg", "unreal-clips/double_leg"), ("leg-hook", "training/leg-hook-takedown")]:
        build([name], [next((ASSETS/directory).glob("*.mp4"))])
