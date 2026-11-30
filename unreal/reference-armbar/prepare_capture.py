"""Prepare a fresh native frame request; never launches Unreal or changes native assets."""
from pathlib import Path
import argparse
import hashlib
import json
import math


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--plan', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--performer', choices=('fighter', 'opponent'), default='fighter')
    parser.add_argument('--mode', choices=('inspect', 'video'), default='inspect')
    parser.add_argument('--frames', help='Comma-separated original 30 fps frame indices; default six phases')
    parser.add_argument('--views', default='side,front')
    parser.add_argument('--width', type=int, default=1280)
    parser.add_argument('--height', type=int, default=720)
    parser.add_argument('--samples', type=int, default=16)
    parser.add_argument('--shadow-profile', choices=('native',), help='Optional engine-default VSM sampling; omitted preserves legacy settings')
    parser.add_argument('--cameras-json', type=Path, help='Optional side/front position and aim overrides for this job only')
    args = parser.parse_args()
    plan = json.loads(args.plan.read_text(encoding='utf-8-sig'))
    scene_path = Path(plan['evidenceRoot']) / 'scene' / 'report.json'
    scene = json.loads(scene_path.read_text(encoding='utf-8-sig'))
    if scene['status'] != 'paired_scene_saved_pending_native_visual_review':
        raise RuntimeError('Scene stage did not complete')
    count = scene['frames']
    frames = list(range(count)) if args.mode == 'video' else sorted({round((count - 1) * f) for f in (0, .2, .4, .55, .75, 1)})
    if args.frames:
        frames = [int(v) for v in args.frames.split(',')]
    views = args.views.split(',')
    if not frames or min(frames) < 0 or max(frames) >= count or len(set(frames)) != len(frames):
        raise ValueError('Requested frames must be unique and inside original playback range')
    if not views or len(set(views)) != len(views) or not set(views) <= {'side', 'front'}:
        raise ValueError('Views must be side and/or front')
    if args.mode == 'video' and frames != list(range(count)):
        raise ValueError('Video must contain every original frame in order')
    cameras = None
    if args.cameras_json:
        cameras = json.loads(args.cameras_json.read_text(encoding='utf-8-sig'))
        if not isinstance(cameras, dict) or not cameras or not set(cameras) <= {'side', 'front'}:
            raise ValueError('Camera overrides must name side and/or front')
        for camera in cameras.values():
            if not isinstance(camera, dict) or set(camera) != {'position', 'aim'}:
                raise ValueError('Each camera needs only position and aim')
            if any(not isinstance(v, list) or len(v) != 3 or
                   not all(isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) for n in v)
                   for v in camera.values()) or camera['position'] == camera['aim']:
                raise ValueError('Camera position and aim need distinct finite three-number coordinates')
    if args.output.exists():
        raise FileExistsError('Preserve earlier capture evidence; choose a fresh output directory')
    args.output.mkdir(parents=True)
    here = Path(__file__).resolve().parent
    request = {'plan': str(args.plan.resolve()), 'planSha256': sha(args.plan),
        'sceneReport': str(scene_path.resolve()), 'sceneReportSha256': sha(scene_path),
        'output': str(args.output.resolve()), 'performer': args.performer, 'mode': args.mode,
        'frames': frames, 'views': views, 'width': args.width, 'height': args.height,
        'samples': args.samples, 'captureAccepted': False,
        'helperHashes': {name: sha(here / name) for name in ('native_capture.py', 'capture_runtime.py')}}
    if args.shadow_profile:
        request['shadowProfile'] = args.shadow_profile
    if cameras is not None:
        request['cameraOverrides'] = cameras
    (args.output / 'capture-request.json').write_text(json.dumps(request, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'request': str(args.output / 'capture-request.json'), 'nativeFrames': len(frames) * len(views)}))


if __name__ == '__main__':
    main()
