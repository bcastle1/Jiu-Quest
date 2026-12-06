"""Render saved Standard/Dean wardrobe and head variants in an approved standing portrait sequence.

Run as an fc_pair job in the native Unreal workspace with CLAUDELOOK_PLAN,
CLAUDELOOK_SET=dojo_tatami and CLAUDELOOK_STANDING_SEQUENCE=/Game/... .
The historical V2 job supplies the native head meshes, collar fit, outfit
replacements, skin materials, groom bindings, color passes and shot checks.
"""
import json
import os
from pathlib import Path
import sys
import time

plan = json.loads(Path(os.environ['CLAUDELOOK_PLAN']).read_text(encoding='utf-8-sig'))
native = Path(plan['athleticConfig']).resolve().parent.parent
sequence = os.environ['CLAUDELOOK_STANDING_SEQUENCE']
if not sequence.startswith('/Game/') or '..' in sequence:
    raise ValueError('An Unreal Level Sequence package path is required')
sys.path[:0] = [str(native / 'scripts' / 'lib'), str(native / 'scripts' / 'variants' / 'athletic_20261117')]
sys.path.insert(0, str(Path(__file__).resolve().parent))

import athletic_render
import cl_capture
import cl_scenes
from unreal_standing_face_landmarks import register_landmarks

original_scene = cl_scenes.one_set_from_settings


def portrait_scene(spec):
    spec = original_scene(spec)
    if spec['job'] != 'fc_pair' or spec['camera'] not in ('side', 'front') or spec['frames'] != [0]:
        raise ValueError('Expected a frame-zero standing head plan with a native camera')
    spec['sequence'] = sequence
    spec['resetClockBeforeProbe'] = True
    if os.environ.get('JIUQUEST_STANDING_CAMERAS'):
        spec['warmUpSizes'] = []
        # The common photographic reference is the 64-sample master. Alternate
        # wardrobe plates retain full resolution and a frozen 32-sample render.
        common = any(shot.get('stem') == 'ref__base' for shot in plan['shots'])
        if not common:
            spec.update(spatialSamples=32, engineWarmUp=32, renderWarmUp=32)
    return spec


# Startup or shader work can delay a newly started sequence clock. Give the
# original playback check time to observe actual forward motion before it runs.
original_tick = cl_capture.Capture.tick


def wait_for_clock(capture, delta):
    if capture.phase == 'probe' and capture.S['probePlayback'] and capture.player.is_playing():
        elapsed = time.monotonic() - capture.probe_started
        forward = (cl_capture.seconds(capture.player) - capture.probe) % capture.loop_seconds
        if .45 <= elapsed < 5.0 and forward <= .1:
            return
    return original_tick(capture, delta)


cl_scenes.one_set_from_settings = portrait_scene
register_landmarks(cl_capture)
cl_capture.Capture.tick = wait_for_clock
athletic_render.run('fc_pair')
