"""Refit the jacket caps on the 99-frame Leg Hook training film.

This legacy take exists only as a rendered video. Use the registered source
and foreground plate from 9f1246b, then repin the rendered files and rebuild
the leg-hook entries in build_takedown_body_plates.py and build_clip_skin_masks.py.
Run with Python, NumPy, OpenCV, Pillow and FFmpeg on PATH.
"""
import argparse
import hashlib
import io
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from build_takedown_body_plates import body_locations, cloth_masks, smoothstep

ROOT = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT = 1280, 720
FRAMES, FPS = 99, 30
# Visible shoulder landmarks in the filmed camera, in pixels. Each row is
# frame, sleeve centre x/y, and the small inward/downward adjustment x/y.
# The nearer white sleeve turns away at the drive. The other becomes visible
# as the white athlete posts. Blue's shoulder disappears under the landing.
WHITE = [
    (0, 701, 181, 1, 7.9), (6, 700, 179, 1, 7.9), (12, 682, 175, 1, 7.9),
    (18, 672, 178, 1, 8.8), (24, 679, 174, 1.4, 8.8), (27, 686, 174, 1.4, 7.9),
    (30, 697, 171, 1, 7.9), (33, 705, 173, 1, 7.9), (36, 712, 179, 1, 7.9),
    (39, 721, 182, 0.7, 7.9), (42, 740, 190, 0.7, 7.9), (45, 761, 193, 0.7, 7.9),
    (48, 785, 203, 0.7, 7.9), (51, 808, 209, 0.3, 7), (54, 838, 205, 0, 5.3),
    (56, 863, 209, -0.3, 4.4), (58, 886, 217, -0.7, 4.4), (60, 902, 212, -0.7, 4.4),
    (63, 885, 203, -0.7, 7), (66, 867, 223, -0.7, 8.8), (69, 841, 257, -0.7, 9.7),
    (72, 809, 276, -0.7, 8.8), (75, 778, 270, -0.7, 9.7), (78, 772, 258, -0.7, 12.5),
    (81, 770, 257, -0.7, 14.4), (84, 767, 264, -0.7, 14.8), (87, 752, 282, -0.7, 14.3),
    (90, 737, 288, -0.7, 13.4), (93, 700, 284, -0.7, 11.9), (96, 677, 291, -0.7, 7.9),
    (98, 668, 293, -0.3, 7),
]
POST = [
    (54, 911, 203, 0, 0), (56, 926, 215, -0.7, 2.9), (58, 967, 222, -1, 5.8),
    (60, 971, 220, -1.4, 6.5), (63, 957, 228, -1.8, 6.5), (66, 921, 250, -1.8, 6.5),
    (69, 885, 281, -2.1, 5.8), (72, 873, 295, -2.1, 5.8), (75, 869, 287, -2.1, 6.2),
    (78, 867, 269, -2.1, 8), (81, 873, 269, -2.1, 7.8), (84, 868, 274, -2.1, 7.6),
    (87, 857, 291, -2.1, 7.4), (90, 835, 300, -2.1, 7.2), (93, 789, 294, -1.8, 7.8),
    (96, 751, 290, -1.4, 7.3), (98, 709, 296, -1, 6.5),
]
BLUE = [
    (0, 829, 113, -2, 14.4), (6, 828, 114, -2, 14.4), (9, 818, 114, -2, 14.4),
    (12, 811, 114, -2, 14.4), (15, 800, 114, -2, 14.4), (18, 799, 117, -2, 14.4),
    (21, 797, 119, -2, 14.4), (24, 804, 111, -2, 14.4), (27, 822, 110, -2, 14.4),
    (30, 831, 110, -2, 14.4), (33, 842, 109, -2, 14.4), (36, 841, 114, -2, 14.4),
    (39, 844, 114, -2, 14.4), (42, 854, 120, -2, 14.4), (45, 878, 133, -2, 14.4),
    (48, 898, 136, -2, 14.4), (51, 926, 141, -2, 14.4), (54, 944, 155, -2, 11.7),
    (55, 944, 165, -2, 9), (56, 932, 172, -1, 4.5), (57, 915, 175, 0, 0),
    (58, 881, 184, 0.5, 4.5), (59, 876, 198, 1, 8.1), (60, 877, 214, 1, 8.1),
    (61, 883, 220, 1, 5.4), (63, 901, 225, 0, 0),
]


def shoulder_map(rgb, frame, left, top):
    places = body_locations("leg-hook", frame)
    yy, xx = np.indices(rgb.shape[:2], dtype=np.float32)
    # Our mask lies above both belts. Preserve overlapping hands, hair,
    # faces and the other gi, including the compressed antialiased edges.
    masks, _ = cloth_masks(rgb, "leg-hook", False)
    r, g, b = rgb.astype(np.int16).transpose(2, 0, 1)
    skin = (r > g + 4) & (r > b + 11) & (r > 30)
    dx, dy = np.zeros_like(xx), np.zeros_like(yy)
    for role, landmarks in (("white", WHITE), ("white", POST), ("blue", BLUE)):
        if not landmarks[0][0] <= frame <= landmarks[-1][0]:
            continue
        times, *axes = np.asarray(landmarks).T
        x, y, u, v = [np.interp(frame, times, data) for data in axes]
        shoulder, hip, _ = places[role]
        radius = np.clip(np.linalg.norm(hip - shoulder) * .51, 54, 68)
        if role == "blue":
            radius *= 1.17
        # The deltoid carries the sleeve. Feather out before reaching the
        # collar, elbow or wrist, even as the torso tips through the throw.
        q = ((xx + left - x - .5*u)**2 + (yy + top - y - .5*v)**2) / radius**2
        influence = np.maximum(0, 1-q)**2
        cloth = masks[role]
        other = masks["blue" if role == "white" else "white"]
        distance = cv2.distanceTransform(1-cloth, cv2.DIST_L2, 5)
        hair = (r+g+b < 92) & (cloth == 0)
        clear = cv2.distanceTransform((~skin & ~hair & (other == 0)).astype("uint8"), cv2.DIST_L2, 5)
        contact = cv2.GaussianBlur(smoothstep(clear/32), (0,0), 11)
        weight = influence * contact * smoothstep(clear/10) * smoothstep((7-distance)/4)
        dx += u * weight
        dy += v * weight
    return xx - dx, yy - dy


def planes(yuv):
    return [yuv[:HEIGHT], *yuv[HEIGHT:].reshape(2, HEIGHT//2, WIDTH//2)]


def fitted_frame(yuv, clean, index, plate, atlas):
    # Work directly on the native YUV planes to avoid changing the registered
    # skin colours during a round trip through RGB.
    left, top = 560, 44
    rgb = cv2.cvtColor(yuv, cv2.COLOR_YUV2RGB_I420)[top:400, left:1040]
    mx, my = shoulder_map(rgb, index, left, top)
    h, w = rgb.shape[:2]
    # Keep the horizon and grid fixed where the original jacket recedes.
    empty = cv2.cvtColor(clean, cv2.COLOR_YUV2RGB_I420)[top:400, left:1040]
    background = smoothstep((16-cv2.absdiff(rgb, empty).max(2).astype("f"))/12)
    yy, xx = np.indices(rgb.shape[:2], dtype="f")
    fill = cv2.remap(background, mx, my, cv2.INTER_LINEAR) * smoothstep(np.hypot(xx-mx, yy-my))
    def half(m):
        return cv2.resize(m, (w//2, h//2), interpolation=cv2.INTER_AREA)
    chroma = (half(mx)/2-.25, half(my)/2-.25, half(fill))
    for i, (dst, clear) in enumerate(zip(planes(yuv), planes(clean))):
        scale = 1 if i == 0 else 2
        region = np.s_[top//scale:(top+h)//scale, left//scale:(left+w)//scale]
        sx, sy, alpha = (mx, my, fill) if i == 0 else chroma
        moved = cv2.remap(dst[region], sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        dst[region] = np.rint((1-alpha)*moved + alpha*clear[region])

    # The sleeve crosses in front of the selected face. Apply the same
    # coordinates to its premultiplied foreground without sampling other tiles.
    x, y = plate["origins"][index]
    tw, th = plate["tileWidth"], plate["tileHeight"]
    row, col = divmod(index, plate["columns"])
    tile = atlas[row*th:(row+1)*th, col*tw:(col+1)*tw]
    px, py = np.meshgrid(np.arange(tw), np.arange(th))
    ix, iy = px+x-left, py+y-top
    inside = (ix>=0) & (iy>=0) & (ix<w) & (iy<h)
    tx, ty = px.astype("f"), py.astype("f")
    tx[inside] = mx[iy[inside],ix[inside]] + left - x
    ty[inside] = my[iy[inside],ix[inside]] + top - y
    premult = tile.astype("f")
    premult[:,:,:3] *= premult[:,:,3:] / 255
    fitted = cv2.remap(premult, tx, ty, cv2.INTER_LINEAR)
    fitted[:,:,:3] *= 255 / np.maximum(1, fitted[:,:,3:])
    tile[:] = np.rint(fitted.clip(0,255)).astype(np.uint8)
    return yuv.tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    cv2.setNumThreads(2)
    def source(path):
        return subprocess.check_output(["git", "show", "9f1246b:"+path], cwd=ROOT)
    track = json.loads(source("src/unreal/clipFaceTracks/leg-hook.json"))
    plate = track["occlusion"]
    atlas = np.array(Image.open(io.BytesIO(source("public"+plate["src"]))).convert("RGBA"))
    data = source("public/assets/training/leg-hook-takedown/fighter-side-0cc24f30fffc.mp4")
    assert hashlib.sha256(data).hexdigest() == track["sha256"]
    video = args.output/"fighter-side.mp4"
    command = ["ffmpeg", "-v", "error", "-nostdin", "-y"]
    raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p"]
    decoded = subprocess.check_output(command + ["-i", "pipe:0", *raw, "pipe:1"], input=data)
    frames = np.frombuffer(decoded, np.uint8).reshape(FRAMES, HEIGHT*3//2, WIDTH)
    # A fixed camera sees the entire empty left half at the turn and the
    # right half after the landing. Both are clear at the join (x=786).
    clean = frames[60].copy()
    for i, (dst, right) in enumerate(zip(planes(clean), planes(frames[98]))):
        seam = 786 if i == 0 else 393
        dst[:, seam:] = right[:, seam:]
    with subprocess.Popen(command + [*raw, "-s", f"{WIDTH}x{HEIGHT}", "-r", str(FPS),
                           "-i", "pipe:0", "-c:v", "libx264", "-crf", "13", "-preset", "slow",
                           "-threads", "4", "-movflags", "+faststart", str(video)], stdin=subprocess.PIPE) as job:
        for index in range(FRAMES):
            job.stdin.write(fitted_frame(frames[index].copy(), clean, index, plate, atlas))
    if job.returncode:
        raise RuntimeError("Leg Hook encode failed")
    subprocess.run(command + ["-i", str(video), "-frames:v", "1", "-quality", "92",
                              str(args.output/"fighter-side.webp")], check=True)
    Image.fromarray(atlas).save(args.output/"leg-hook-occlusion.webp", lossless=True)


if __name__ == "__main__":
    main()
