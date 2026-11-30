"""Prepare a continuous MRQ job without launching the engine."""
import argparse
import hashlib
import json
import math
from pathlib import Path


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--plan', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--performer', choices=('fighter', 'opponent'), default='fighter')
    parser.add_argument('--views', default='side')
    parser.add_argument('--start-frame', type=int, default=0)
    parser.add_argument('--end-frame', type=int, help='Exclusive; omit to render the complete sequence')
    parser.add_argument('--width', type=int, default=1280)
    parser.add_argument('--height', type=int, default=720)
    parser.add_argument('--samples', type=int, default=8)
    parser.add_argument('--shadow-profile', choices=('native',), help='Optional engine-default VSM sampling; omitted preserves legacy settings')
    parser.add_argument('--evaluation-mode', choices=('sync-output-frame',), help='Explicit same-frame sequence flush; must pass frozen-frame image comparison')
    parser.add_argument('--cameras-json', type=Path, help='Optional explicit side/front position and aim overrides')
    args = parser.parse_args()
    plan = json.loads(args.plan.read_text(encoding='utf-8-sig'))
    scene_path = Path(plan['evidenceRoot']) / 'scene' / 'report.json'
    scene = json.loads(scene_path.read_text(encoding='utf-8-sig'))
    if scene['status'] != 'paired_scene_saved_pending_native_visual_review':
        raise RuntimeError('Scene preparation has not completed')
    end = args.end_frame if args.end_frame is not None else scene['frames']
    if not 0 <= args.start_frame < end <= scene['frames']:
        raise ValueError('Continuous range must be inside the original native timeline')
    views = args.views.split(',')
    if len(set(views)) != len(views) or not set(views) <= {'side', 'front'}:
        raise ValueError('Views must be side and/or front')
    if min(args.width, args.height, args.samples) <= 0 or abs(args.width / args.height - 16 / 9) > .01:
        raise ValueError('Positive 16:9 resolution and sample count required')
    overrides = json.loads(args.cameras_json.read_text(encoding='utf-8-sig')) if args.cameras_json else None
    if overrides is not None:
        if not isinstance(overrides, dict) or not overrides or not set(overrides) <= {'side', 'front'}:
            raise ValueError('Camera overrides must name side and/or front')
        for camera in overrides.values():
            if not isinstance(camera, dict) or set(camera) != {'position', 'aim'}:
                raise ValueError('Each camera needs only position and aim')
            if any(not isinstance(v, list) or len(v) != 3 or
                   not all(isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) for n in v)
                   for v in camera.values()) or camera['position'] == camera['aim']:
                raise ValueError('Camera position and aim need distinct finite three-number coordinates')
    cameras = {**scene['cameras'], **(overrides or {})}
    if args.output.exists():
        raise FileExistsError('Preserve previous capture; choose a fresh output directory')
    args.output.mkdir(parents=True)
    here = Path(__file__).resolve().parent
    request = {'plan': str(args.plan.resolve()), 'planSha256': sha(args.plan),
        'sceneReport': str(scene_path.resolve()), 'sceneReportSha256': sha(scene_path),
        'output': str(args.output.resolve()), 'performer': args.performer,
        'mode': 'continuous', 'frames': list(range(args.start_frame, end)),
        'views': views, 'cameras': cameras, 'width': args.width, 'height': args.height,
        'samples': args.samples, 'captureAccepted': False,
        'completeOriginalTimeline': args.start_frame == 0 and end == scene['frames'],
        'helperHashes': {name: sha(here / name) for name in ('native_capture.py', 'capture_runtime.py', 'native_video.py')}}
    if args.shadow_profile:
        request['shadowProfile'] = args.shadow_profile
    if args.evaluation_mode:
        request['renderEvaluationMode'] = args.evaluation_mode
    if overrides is not None:
        request['cameraOverrides'] = overrides
    target = args.output / 'capture-request.json'
    target.write_text(json.dumps(request, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'request': str(target), 'framesPerView': end - args.start_frame,
        'views': views, 'nominalRenderSamplesPerView': (end - args.start_frame) * args.samples + 32}))


if __name__ == '__main__':
    main()
