"""Finish the receiving player's face and head on both JiuQuest Straight Arm Lock films.

Verified with NumPy 2.3.5, OpenCV 5.1.0 and FFmpeg 9.0.2 with libx264.
Pass the original two MP4s from revision fe813569, followed by a new output folder.
The output pair can be imported with publish_straight_arm_lock_film.mjs.
"""

import argparse
import hashlib
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np

SOURCE_SHA256 = {
    "fighter": "8bd23ecafeedc9bb6e678888d9dd67cbd57f4e2ddb26c56e88f8f8f7d91aba25",
    "opponent": "f63b4bf2ee043384e5024c630d732ee1b9136380254cdf7c098f8d2c03418658",
}
WIDTH, HEIGHT, FRAMES = 1280, 720, 321
LEFT, TOP, CROP_WIDTH, CROP_HEIGHT = 440, 315, 360, 270


def smooth(start, end, value):
    fraction = np.clip((value - start) / (end - start), 0.0, 1.0)
    return fraction * fraction * (3.0 - 2.0 * fraction)


def warp_points(transform, points):
    return np.float32(points) @ transform[:, :2].T + transform[:, 2]


def head_track(clip):
    # In frame 79 the hair and ear are clear. Follow those landmarks in both
    # directions until the passing leg hides the face. Both takes share this motion.
    reference = 79
    scalp = [
        (145, 167),
        (147, 142),
        (168, 120),
        (204, 110),
        (224, 128),
        (239, 153),
        (230, 184),
        (211, 197),
        (166, 197),
    ]
    mask = np.zeros(clip.shape[1:3], np.uint8)
    cv2.fillPoly(mask, [np.int32(scalp)], 255)
    contrast = cv2.createCLAHE(3.5, (7, 5))
    gray = [contrast.apply(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)) for frame in clip[:184]]
    landmarks = cv2.goodFeaturesToTrack(gray[reference], 100, 0.008, 4, mask=mask, blockSize=5)
    transforms = {reference: np.float32([[1, 0, 0], [0, 1, 0]])}
    flow_options = {"winSize": (19, 19), "maxLevel": 3}
    for sequence in (range(reference - 1, -1, -1), range(reference + 1, 184)):
        seed = landmarks.copy()
        previous = reference
        for number in sequence:
            current, found, _ = cv2.calcOpticalFlowPyrLK(
                gray[previous], gray[number], seed, None, **flow_options
            )
            returned, found_back, _ = cv2.calcOpticalFlowPyrLK(
                gray[number], gray[previous], current, None, **flow_options
            )
            stable = (
                (found[:, 0] > 0)
                & (found_back[:, 0] > 0)
                & (np.linalg.norm((returned - seed)[:, 0], axis=1) < 1.25)
            )
            transform, inliers = cv2.estimateAffinePartial2D(
                landmarks[stable],
                current[stable],
                method=cv2.RANSAC,
                ransacReprojThreshold=1.20,
                maxIters=300,
            )
            if transform is None or inliers.sum() < 5:
                transform = transforms[previous]
            transforms[number] = transform
            seed = np.ascontiguousarray(warp_points(transform, landmarks), dtype=np.float32)
            previous = number
    return transforms


def face_texture(plate, side):
    texture = plate[303]
    blue, _green, red = cv2.split(texture.astype("float32"))
    rows, columns = np.mgrid[:270, :360].astype("float32")
    foreground = (
        (red - blue > 1.8)
        & (red > blue * 1.07)
        & (blue < 132)
        & (columns > 108)
        & (columns < 244)
        & (rows > 100)
        & (rows < 240)
    )
    # Isolate a single continuous head and throat. Filling the interior retains
    # dark eyelashes, shadowed hairline and facial contours at grazing angles.
    _, labels, _, _ = cv2.connectedComponentsWithStats(foreground.astype("uint8"), 8)
    selected = np.uint8(labels == labels[153, 161])
    contours, _ = cv2.findContours(selected, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    clean = np.zeros_like(selected)
    cv2.drawContours(clean, contours, -1, 255, cv2.FILLED)
    alpha = cv2.GaussianBlur(clean.astype("float32") / 255.0, (3, 3), 0.53)
    # The existing ear and crown already respond to the original movement.
    feather = (1 - smooth(195, 219, columns)) * (1 - smooth(191, 206, rows))
    if side == "opponent":
        outline = np.interp(
            rows[:, 0],
            [159, 171, 178, 185, 191, 199, 204, 209, 216],
            [108, 115, 118, 121, 126, 132, 137, 140, 142],
        )[:, None]
        alpha *= smooth(outline - 0.5, outline + 0.6, columns)
    return texture, alpha * feather


def aligned_skin_masks(number, transforms, white_performer, navy_performer):
    size = (360, 270)
    white, navy = [
        cv2.warpAffine(plate[number].astype("float32"), cv2.invertAffineTransform(transforms[number]), size)
        for plate in (white_performer, navy_performer)
    ]
    # Uniforms exchange by take. Their colour difference distinguishes the white
    # athlete's foreground hand or face from the receiving player's throat.
    recipient = (
        (white[:, :, 2] - navy[:, :, 2] > 11)
        & (white[:, :, 2] - white[:, :, 0] > 16)
        & (navy[:, :, 2] - navy[:, :, 0] > 8)
    )
    performer = (
        (navy[:, :, 2] - white[:, :, 2] > 12)
        & (white[:, :, 2] - white[:, :, 0] > 24)
        & (navy[:, :, 2] - navy[:, :, 0] > 26)
    )
    return recipient, np.float32(performer)


def neck_anchors(number):
    # Frame, neck center X, top Y, left X and right X in the stabilized crop.
    keys = np.array(
        [
            (0, 151, 80, 148, 166),
            (6, 161, 75, 154, 176),
            (20, 160, 72, 153, 174),
            (40, 167, 70, 157, 182),
            (48, 165, 71, 152, 176),
            (56, 164, 77, 150, 177),
            (64, 163, 74, 149, 177),
            (74, 168, 71, 158, 184),
            (83, 168, 71, 160, 185),
            (103, 163, 72, 152, 179),
            (115, 163, 70, 148, 179),
            (125, 165, 68, 147, 183),
            (140, 168, 66, 148, 189),
            (148, 174, 64, 156, 194),
            (156, 184, 54, 164, 204),
            (163, 185, 50, 163, 202),
            (173, 178, 52, 156, 194),
            (179, 177, 56, 151, 192),
        ]
    )
    return np.array([np.interp(number, keys[:, 0], keys[:, column]) for column in range(1, 5)])


def face_coordinate_map(source_points, target_points, head_transform):
    """Fit a regularized thin-plate spline from the visible landmarks to the texture."""
    # Smoothly interpolate the few anatomical anchors without seams between the
    # neck, mouth, temple and ear. Evaluate the inverse at one-third resolution.
    tracked_points = warp_points(head_transform, np.array(target_points, "float32"))
    scale = 70.0
    centers = (tracked_points - np.float32([170, 145])) / scale

    def radial(offset):
        radius_squared = (offset * offset).sum(axis=-1)
        return radius_squared * np.log(np.maximum(radius_squared, 1e-9))

    radial_basis = radial(centers[:, None] - centers[None, :])
    affine = np.column_stack([np.ones(len(radial_basis)), centers])
    block = np.block(
        [[radial_basis + 0.0008 * np.eye(len(radial_basis)), affine], [affine.T, np.zeros((3, 3))]]
    )
    weights = np.linalg.solve(block, np.vstack([source_points, np.zeros((3, 2))]))
    rows, columns = np.mgrid[0:91, 0:121].astype("float32") * 3.0
    points = (np.stack([columns, rows], axis=-1) - np.float32([170, 145])) / scale
    radial_values = radial(points[:, :, None] - centers)
    coordinates = radial_values @ weights[:-3] + weights[-3] + points @ weights[-2:]
    coordinates = np.ascontiguousarray(coordinates, "float32")
    # Three-pixel grid corresponds to pixel origins rather than pixel centres.
    grid_x, grid_y = np.meshgrid(
        np.arange(360, dtype="float32") / 3.0, np.arange(270, dtype="float32") / 3.0
    )
    return cv2.remap(coordinates, grid_x, grid_y, cv2.INTER_CUBIC)


def finish_frame(plate, number, side, transforms, texture, face_mask, white_performer, navy_performer):
    frame = plate[number]
    if number >= 179:
        return frame
    approach = smooth(35, 53, number) * (1 - smooth(65, 82, number))
    turn = smooth(143, 160, number)
    ease = smooth(164, 177, number)
    inhale = np.sin(number * 0.055)
    center, apex, left, right = neck_anchors(number)
    ear_x = 149.5 + 6.2 * turn - 2.6 * ease
    lift = 11.0 * turn - 4.7 * ease
    side_shift = 4.0 * turn - 1.3 * ease
    # The donor is an unobstructed performance frame of this very identity.
    # Eyeline and jaw are posed towards the kneeling partner. The gaze lifts
    # mildly on the approach, as the tracked ear remains seated on the mat.
    source_points = np.array(
        [
            (137, 106),
            (123, 119),
            (150, 113),
            (127, 131),
            (157, 125),
            (132, 138),
            (118, 150),
            (115, 170),
            (125, 194),
            (140, 202),
            (150, 214),
            (152, 148),
            (165, 151),
            (180, 136),
            (182, 168),
            (200, 150),
            (221, 148),
            (228, 194),
            (181, 226),
        ],
        dtype="float32",
    )
    target_points = np.array(
        [
            (center, apex),
            (left, apex + 14),
            (right - 3, apex + 10),
            (left - 2, apex + 28),
            (right, apex + 24),
            (151 + side_shift, 103 - lift - 1.2 * approach),
            (140 + side_shift, 116 - lift + 1.0 * inhale),
            (133 + 9.0 * turn - 2.0 * ease, 139 - 5.0 * turn - 1.3 * approach),
            (139 + 8.0 * turn - 2.0 * ease, 159 - 4.0 * turn),
            (145 + 7.0 * turn - 2.0 * ease, 167 - 2.0 * turn),
            (ear_x, 176.7),
            (159 + side_shift, 115 - lift - 1.7 * approach),
            (169 + side_shift, 121 - lift - 1.8 * approach),
            (186 + side_shift, 105 - lift - 1.2 * approach),
            (180 + side_shift, 137 - lift - 1.7 * approach),
            (204 + side_shift, 118 - lift),
            (220 + side_shift, 120 - lift),
            (234 + side_shift, 168 - 3.0 * turn),
            (186 + side_shift, 203 - 3.0 * turn),
        ],
        dtype="float32",
    )
    if side == "opponent":
        target_points[9:11, 0] += 2
    # Extend the projected skull a little as it rolls away; the narrow exposed
    # far forehead stays part of the same surface.
    coords = face_coordinate_map(source_points, target_points, transforms[number])
    # Turn the face and jaw as one surface toward the partner and follow the
    # original ear. A projection change happens in texture coordinates, so each
    # frame samples one eye, one brow, and one hairline.
    roll = smooth(141, 158, number)
    angle = np.radians(13.0 + 1.7 * turn - 3.0 * ease)
    scale_x = 0.79 - 0.10 * turn + 0.035 * ease
    scale_y = 0.91 + 0.17 * turn - 0.055 * ease
    R = np.float32(
        [
            [scale_x * np.cos(angle), -scale_y * np.sin(angle)],
            [scale_x * np.sin(angle), scale_y * np.cos(angle)],
        ]
    )
    head_pos = np.float32([ear_x + (1.3 if side == "opponent" else 0), 176.5])
    affine = np.column_stack([R, head_pos - R @ np.float32([150.5, 213.0])])
    inv = cv2.invertAffineTransform(transforms[number] @ np.vstack([affine, [0, 0, 1]]))
    yy, xx = np.mgrid[:270, :360].astype("float32")
    rigid = warp_points(inv, np.stack([xx, yy], axis=-1)).astype("float32")
    coords = (coords * (1 - roll) + rigid * roll).astype("float32")
    relit_face = cv2.remap(texture, coords, None, cv2.INTER_CUBIC)
    alpha = cv2.remap(face_mask, coords, None, cv2.INTER_LINEAR)
    recipient_skin, performer_skin = aligned_skin_masks(number, transforms, white_performer, navy_performer)
    rows, columns = np.mgrid[:270, :360].astype("float32")
    # Respect the exposed neck opening in each uniform. The hole created by
    # the old cloth intersection is interpolated between the two natural edges.
    valid = (columns >= left - 8) & (columns <= right + 9) & (rows >= apex - 4) & (rows <= 113 - lift)
    neck_points = np.column_stack(np.where(recipient_skin & valid)[::-1]).astype("int32")
    extent = np.zeros_like(rows)
    if len(neck_points) > 3:
        cv2.fillConvexPoly(extent, cv2.convexHull(neck_points), 1.0, lineType=cv2.LINE_8)
    allowed = cv2.GaussianBlur(cv2.dilate(extent, np.ones((3, 3), np.uint8)), (5, 5), 1.0)
    # Above the jaw, keep the exact original neckline, lighting, and shadows.
    source_neck = 1 - smooth(126, 139, coords[:, :, 1])
    jaw_weight = smooth(94 - lift, 111 - lift, rows)
    accept = cv2.warpAffine(np.maximum(allowed, jaw_weight), transforms[number], (360, 270))
    alpha *= 1 - source_neck * (1 - accept)
    # During the more oblique head roll, the original neckline occludes the
    # throat. Restrict the cosmetic pass to the actual jaw and facial surface.
    neck_weight = (1 - smooth(126, 142, coords[:, :, 1])) * (1 - smooth(156, 170, coords[:, :, 0]))
    keep_native = cv2.warpAffine(
        cv2.GaussianBlur(recipient_skin.astype("float32"), (3, 3), 0.55), transforms[number], (360, 270)
    )
    neck_weight = np.maximum(neck_weight, (1 - smooth(120, 130, coords[:, :, 1])))
    alpha *= 1 - roll * neck_weight * (1 - keep_native)
    # Any original skin peeking through at the neck should join its naturally
    # lit base plate. Introduce the new throat shape gradually below the collar.
    base_blend = cv2.warpAffine(
        smooth(apex + 5, apex + 23, rows).astype("float32"), transforms[number], (360, 270)
    )
    alpha *= 1.0 - source_neck * (1.0 - base_blend)
    shade = 0.98 - 0.11 * approach - 0.015 * turn
    face_lighting = 1.0 - (1.0 - shade) * smooth(117, 140, coords[:, :, 1])
    composite = frame * (1 - alpha[:, :, None]) + relit_face * (face_lighting * alpha)[:, :, None]
    if number < 6 or 42 <= number <= 75:
        occluder = cv2.GaussianBlur(cv2.dilate(performer_skin, np.ones((3, 3), np.uint8)), (3, 3), 0.5)
        if number < 6:
            occluder *= (columns < 143) & (rows < 171)
        else:
            occluder *= (rows < 107) & (columns > 155)
        protected = cv2.warpAffine(occluder, transforms[number], (360, 270))
        composite = composite * (1 - protected[:, :, None]) + frame * protected[:, :, None]
    if number >= 173:
        leg = white_performer[number]
        blue, _green, red = cv2.split(leg.astype("float32"))
        cloth = np.uint8((np.min(leg, axis=2) > 45) & (red - blue < 32))
        count, labels, stats, _ = cv2.connectedComponentsWithStats(cloth, 8)
        if count > 1:
            cloth = np.uint8(labels == (1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])))
        protect = cv2.GaussianBlur(
            cv2.dilate(cloth, np.ones((3, 3), np.uint8)).astype("float32"), (3, 3), 0.5
        )
        if number >= 177:
            support = cv2.dilate(np.float32((red - blue > 8) & (red > 38)), np.ones((5, 5), np.uint8))
            protect = np.maximum(protect, 1 - cv2.GaussianBlur(support, (3, 3), 0.5))
        composite = composite * (1 - protect[:, :, None]) + frame * protect[:, :, None]
    return np.rint(composite).clip(0, 255).astype("uint8")


def read_head_region(source: Path, ffmpeg: str):
    # Convert to BGR before cropping. The source has subsampled chroma and the
    # shot's region starts on an odd scanline.
    crop = f"format=bgr24,crop={CROP_WIDTH}:{CROP_HEIGHT}:{LEFT}:{TOP}"
    decode = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        str(source),
        "-vf",
        crop,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "pipe:1",
    ]
    pixels = subprocess.check_output(decode)
    return np.frombuffer(pixels, dtype=np.uint8).reshape(FRAMES, CROP_HEIGHT, CROP_WIDTH, 3)


def render_film(source, output, ffmpeg, side, shots, track):
    plate = shots[side]
    texture, mask = face_texture(plate, side)
    decode = [ffmpeg, "-v", "error", "-i", str(source), "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
    raw_input = ["-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{WIDTH}x{HEIGHT}", "-r", "24", "-i", "pipe:0"]
    h264 = ["-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p", "-crf", "16"]
    # Supply square, limited-range BT.709 pixels. Compositing the opaque finished
    # frames over the source also carries its embedded ICC profile into the MP4.
    filters = "[1:v]scale=out_color_matrix=bt709:out_range=tv,setsar=1,format=yuv420p[edit];[0:v][edit]overlay=shortest=1[film]"
    color = ["-filter_complex", filters, "-map", "[film]", "-colorspace", "bt709", "-color_range", "tv"]
    encode = [
        ffmpeg, "-v", "error", "-n", "-i", str(source), *raw_input, "-an",
        *color, *h264, "-movflags", "+faststart+prefer_icc", str(output),
    ]
    with (
        subprocess.Popen(decode, stdout=subprocess.PIPE) as reader,
        subprocess.Popen(encode, stdin=subprocess.PIPE) as writer,
    ):
        try:
            frame_bytes = WIDTH * HEIGHT * 3
            for number in range(FRAMES):
                raw = reader.stdout.read(frame_bytes)
                if len(raw) != frame_bytes:
                    raise ValueError(f"{source} ended while decoding frame {number}.")
                frame = np.frombuffer(raw, np.uint8).reshape(HEIGHT, WIDTH, 3).copy()
                frame[TOP : TOP + CROP_HEIGHT, LEFT : LEFT + CROP_WIDTH] = finish_frame(
                    plate, number, side, track, texture, mask, shots["fighter"], shots["opponent"]
                )
                writer.stdin.write(frame.tobytes())
            if reader.stdout.read(1):
                raise ValueError(f"{source} has more than {FRAMES} frames.")
            writer.stdin.close()
            for process in (writer, reader):
                if process.wait():
                    raise subprocess.CalledProcessError(process.returncode, process.args)
        finally:
            for process in (reader, writer):
                if process.poll() is None:
                    process.kill()


def finish(sources, destination, ffmpeg):
    if destination.exists():
        raise ValueError(f"Choose a new output folder. {destination} already exists.")
    for side, source in sources.items():
        if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256[side]:
            raise ValueError(f"Expected the {side} film from fe813569. Check {source}.")
    shots = {side: read_head_region(source, ffmpeg) for side, source in sources.items()}
    track = head_track(shots["fighter"])
    # Final filenames appear together only after both encoders succeed.
    with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
        staged = Path(temporary) / "films"
        staged.mkdir()
        for side, source in sources.items():
            render_film(source, staged / f"{side}.mp4", ffmpeg, side, shots, track)
        staged.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fighter", type=Path, help="original white-gi performer MP4")
    parser.add_argument("opponent", type=Path, help="original navy-gi performer MP4")
    parser.add_argument("destination", type=Path, help="new folder for fighter.mp4 and opponent.mp4")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="FFmpeg executable")
    args = parser.parse_args()
    try:
        finish({"fighter": args.fighter, "opponent": args.opponent}, args.destination, args.ffmpeg)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
