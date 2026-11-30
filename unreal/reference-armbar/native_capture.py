"""Capture real evaluated paired poses, with current native fit, hair and fixed colors.

The root launches this in a fresh full-graphics Unreal process. Native sequence
playback is proven, then each requested frame is evaluated until the complete
skeletal pose settles. MRQ captures it without pixel modification. Video requests
use all original 30 fps frames; encoding is a separate lossless-order operation.
"""
from pathlib import Path
import hashlib
import json
import math
import os
import sys
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import unreal
import capture_runtime as runtime

NATIVE_SHADOW_VARIABLES = {
    'r.Shadow.Virtual.SMRT.RayCountLocal': 7,
    'r.Shadow.Virtual.SMRT.SamplesPerRayLocal': 8,
    'r.Shadow.Virtual.SMRT.AdaptiveRayCount': 1,
}


def apply_render_options(request, spec):
    """Apply bounded request-only options; never alter saved scene assets."""
    if 'shadowProfile' in request:
        runtime.check(request['shadowProfile'] == 'native', 'Unsupported shadowProfile')
        spec['shadowProfile'] = 'native'
        spec['consoleVariables'] = {**runtime.DEFAULT_CONSOLE_VARIABLES, **NATIVE_SHADOW_VARIABLES}
    if 'cameraOverrides' in request:
        overrides = request['cameraOverrides']
        runtime.check(isinstance(overrides, dict) and bool(overrides), 'Camera overrides must be a nonempty object')
        runtime.check(set(overrides) <= {'side', 'front'} and set(overrides) <= set(spec['cameras']),
                      'Unsupported camera override view')
        checked = {}
        for view, camera in overrides.items():
            runtime.check(isinstance(camera, dict) and set(camera) == {'position', 'aim'},
                          'Each camera override needs only position and aim')
            for values in camera.values():
                runtime.check(isinstance(values, list) and len(values) == 3 and
                    all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values),
                    'Camera coordinates must contain three finite numbers')
            runtime.check(camera['position'] != camera['aim'], 'Camera position and aim must differ')
            checked[view] = {key: list(values) for key, values in camera.items()}
        spec['cameras'] = {**spec['cameras'], **checked}
        spec['cameraOverrides'] = checked


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def main():
    runtime.check(os.environ.get('JQ_ARMBAR_RUN') == '1', 'Explicit stage activation absent')
    request_path = Path(os.environ['JQ_ARMBAR_CAPTURE_REQUEST']).resolve()
    request = read(request_path)
    out = Path(request['output']).resolve()
    runtime.check(request_path.parent == out and out.is_dir(), 'Capture output mismatch')
    runtime.check(not (out / 'report.json').exists(), 'Preserve earlier capture evidence')
    runtime.check(sha(request['plan']) == request['planSha256'], 'Plan changed')
    runtime.check(sha(request['sceneReport']) == request['sceneReportSha256'], 'Scene report changed')
    for name, expected in request['helperHashes'].items():
        runtime.check(Path(name).name == name and sha(HERE / name) == expected, 'Capture helper changed: ' + name)
    plan, scene = read(request['plan']), read(request['sceneReport'])
    runtime.check(scene['status'] == 'paired_scene_saved_pending_native_visual_review', 'Scene did not complete')
    runtime.check(Path(unreal.Paths.project_dir()).resolve() == Path(plan['nativeProject']).resolve(), 'Wrong running project')
    runtime.check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Starting content is dirty')
    os.environ['JQ_ARMBAR_CAPTURE_OUT'] = str(out)
    os.environ['JQ_ARMBAR_NATIVE_PROJECT'] = plan['nativeProject']
    runtime.SCRATCH = plan['outputRoot'] + '/UnsavedCapture'
    performer = request['performer']
    physical = scene['actorNames']
    white_role = 'Attacker' if performer == 'fighter' else 'Defender'
    actors = {role: physical['Attacker' if role == white_role else 'Defender'] for role in ('Attacker', 'Defender')}
    bindings = [{**row, 'actor': actors[row['role']]} for row in scene['bindings']]
    appearance = plan['renderAppearance']
    outfits = {role: appearance['attackerOutfit' if role == white_role else 'defenderOutfit'] for role in actors}
    # Preload the actual fit assets and finish pending shader/asset compilation before PIE.
    for asset in outfits.values():
        runtime.check(unreal.load_asset(asset), 'Final published native fit is missing: ' + asset)
    unreal.SystemLibrary.execute_console_command(unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world(), 'Editor.AsyncAssetCompilationFinishAll')
    gi = {role: [1., 1., 1.] if role == white_role else [.012, .025, .065] for role in actors}
    spec = {'job': 'reference-armbar-' + performer, 'map': scene['map'], 'sequence': scene['sequence'],
        'sequenceActor': scene['sequenceActor'], 'athletes': [{'role': role, 'actor': actors[role]} for role in actors],
        'cameraActors': scene['cameraActors'], 'cameras': scene['cameras'], 'camera': request['views'][0],
        'views': request['views'], 'cameraFov': scene['cameraFov'], 'frames': request['frames'],
        'width': request['width'], 'height': request['height'], 'outfitMeshes': outfits, 'bindings': bindings,
        'passes': [{'pass': 'fixed', 'gi': gi, 'belt': {role: [.004, .004, .004] for role in actors}}],
        'stem': 'armbar-' + performer + '-{camera}-{frame:04d}',
        'spatialSamples': request['samples'], 'engineWarmUp': 32, 'renderWarmUp': 32,
        'warmUpSizes': [[640, 360]] if request['width'] >= 1280 else [],
        'timeoutSeconds': max(1200, len(request['frames']) * len(request['views']) * 90),
        'stillTimeoutSeconds': 420, 'sets': ['current'], 'stageSpawn': 'pie'}
    apply_render_options(request, spec)
    capture = runtime.Capture(runtime.normalise(spec), out)
    capture.R.update(sourceIsDraft=True, contactAccepted=False, visualAccepted=False,
        captureRequest=str(request_path), performerSide=performer,
        roleAssignment=actors, whitePhysicalActor=physical['Attacker'], navyPhysicalActor=physical['Defender'],
        parentAndClipBindingsSwappedTogether=(performer == 'opponent'), parentAppliedOnce=True,
        nativeAppearance=appearance, referenceVideoUploaded=False, requestedMode=request['mode'])
    capture.R['renderOptions'] = {
        'shadowProfile': request.get('shadowProfile', 'legacy'),
        'shadowConsoleVariables': {name: capture.S['consoleVariables'][name] for name in NATIVE_SHADOW_VARIABLES},
        'cameraOverrides': request.get('cameraOverrides', {}),
        'scope': 'current unsaved capture job only',
    }
    runtime.ACTIVE.append(capture)
    try:
        capture.start()
    except Exception as error:
        capture.finish(error)


if __name__ == '__main__':
    main()
