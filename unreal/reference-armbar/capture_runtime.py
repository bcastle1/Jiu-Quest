"""Native PIE/MRQ frame capture adapted from the existing successful cl_capture library.
Only current studio is enabled. Input/output scopes are supplied by native_capture.py.
No existing map, character, groom or material assets are saved.
"""
from pathlib import Path
import hashlib
import json
import math
import os
import re
import struct
import tempfile
import time
import traceback

import unreal

MARK = 'reference-armbar'                       # every project and output path must contain it
SCRATCH = '/Game/ReferenceArmbarScratch/Capture'  # unsaved camera-cut sequences live here, in memory only
PARTS = ('body', 'face', 'outfit')
JOINTS = ('root', 'pelvis', 'spine_01', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r',
          'head', 'hand_l', 'hand_r', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r')
ACTIVE = []  # keeps Python callbacks and UObjects alive until the job is complete

# Console variables Codex sets in the play world before any still.
DEFAULT_CONSOLE_VARIABLES = {
    'r.DynamicRes.OperationMode': 0,
    'r.ScreenPercentage': 100,
    'r.Shadow.Virtual.SMRT.AdaptiveRayCount': 0,
    'r.Shadow.Virtual.SMRT.RayCountLocal': 16,
    'r.Shadow.Virtual.SMRT.SamplesPerRayLocal': 16,
}
# Post-process settings Codex saved on each CameraActor (pack-b-standing-preview/author.py).
# They are written to the play-world camera only where the camera differs.
DEFAULT_EXPOSURE = {
    'override_auto_exposure_method': True, 'auto_exposure_method': 'AEM_MANUAL',
    'override_auto_exposure_apply_physical_camera_exposure': True, 'auto_exposure_apply_physical_camera_exposure': False,
    'override_auto_exposure_bias': True, 'auto_exposure_bias': -9.5,
    'override_bloom_intensity': True, 'bloom_intensity': 0.0,
    'override_motion_blur_amount': True, 'motion_blur_amount': 0.0,
    'override_film_grain_intensity': True, 'film_grain_intensity': 0.0,
    'override_depth_of_field_focal_distance': True, 'depth_of_field_focal_distance': 0.0,
}
REQUIRED = ('job', 'map', 'sequence', 'sequenceActor', 'athletes', 'cameraActors', 'cameras', 'camera', 'cameraFov',
            'frames', 'width', 'height', 'passes', 'stem')
DEFAULTS = {
    'spatialSamples': 64, 'engineWarmUp': 64, 'renderWarmUp': 64,
    'outfitMeshes': {},                       # role -> object path of the jacket mesh to show (not saved)
    'sets': ['current'],                      # names of lib/cl_sets.py SETS, rendered one after the other
    'views': None,                            # camera names rendered one after the other; None = [camera]
    'stageSpawn': None,                       # "pie" or "editor" (see lib/cl_stage.py); None = JQ_ARMBAR_STAGE_SPAWN or "pie"
    # Throwaway stills of the first picture at rising sizes, written as warmup-<W>x<H>.0000.png before the first real
    # still. The first 2560x1440 still of a process hung the GPU in 4 launches of 6 (DXGI_ERROR_DEVICE_HUNG in
    # HairStrands::TransmittanceMask of the virtual shadow map projection); 1280x720 never did, and later stills of the
    # same process never did. [[640, 360], [1280, 720]] lets the hair and shadow passes start small.
    'warmUpSizes': [],
    'componentNames': {'body': 'Body', 'face': 'Face', 'outfit': 'SkeletalMesh'},
    'colorParameters': {'gi': ['BaseColor', 'AccentColor'], 'belt': ['BeltColor']},
    'consoleVariables': DEFAULT_CONSOLE_VARIABLES,
    'exposure': DEFAULT_EXPOSURE,             # None leaves the camera's saved post-process alone
    'resetClockBeforeProbe': True,            # capture.py resets the sequence to its start before the play probe; render.py does not
    'probePlayback': True,                    # check that the sequence clock advances before pausing it
    'requireBindings': True,                  # each athlete and each Body must be bound once in the sequence
    # The job ends itself (end PIE, quit) after timeoutSeconds, and in any case 45 s before the
    # moment run_job.ps1 would stop the process (JQ_ARMBAR_CAPTURE_KILL_AT), so no process is left hung.
    'timeoutSeconds': 660, 'stillTimeoutSeconds': 420,
    'settleMinTicks': 8, 'settleStableTicks': 3, 'settleMaxTicks': 128,
}
KILL_MARGIN_SECONDS = 45.


def check(value, message):
    if not value:
        raise RuntimeError(message)


def vec(v):
    return [float(v.x), float(v.y), float(v.z)]


def rgba(v):
    return [float(v.r), float(v.g), float(v.b), float(v.a)]


def path(v):
    return v.get_path_name() if v else None


def full_pose(component):
    return {str(component.get_bone_name(i)): component.get_socket_transform(component.get_bone_name(i), unreal.RelativeTransformSpace.RTS_WORLD).export_text()
            for i in range(component.get_num_bones())}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def seconds(player):
    q = player.get_current_time()
    return (q.time.frame_number.value + q.time.sub_frame) * q.rate.denominator / q.rate.numerator


def frame_position(frame):
    return unreal.MovieSceneSequencePlaybackParams(
        frame=unreal.FrameTime(frame_number=unreal.FrameNumber(value=int(frame)), sub_frame=0.),
        position_type=unreal.MovieScenePositionType.FRAME, update_method=unreal.UpdatePositionMethod.JUMP)


def material(mid, names):
    return {'vector': {n: rgba(mid.get_vector_parameter_value(n)) for n in names['vector']},
            'scalar': {n: float(mid.get_scalar_parameter_value(n)) for n in names['scalar']},
            'texture': {n: path(mid.get_texture_parameter_value(n)) for n in names['texture']}}


def _finite(value):
    """A copy of a report in which NaN and infinity are text, so the file stays strict JSON."""
    if isinstance(value, float):
        return value if math.isfinite(value) else repr(value)
    if isinstance(value, dict):
        return {str(k): _finite(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_finite(v) for v in value]
    return value if isinstance(value, (str, int, bool)) or value is None else repr(value)


def write_json(target, value):
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        text = json.dumps(value, indent=2, allow_nan=False)
    except (ValueError, TypeError):
        text = json.dumps(_finite(value), indent=2, allow_nan=False)
    with tempfile.NamedTemporaryFile('w', dir=target.parent, prefix=target.name + '.', suffix='.tmp', delete=False, encoding='utf-8') as handle:
        handle.write(text)
        handle.write('\n')
        temporary = Path(handle.name)
    for attempt in range(30):
        try:
            os.replace(temporary, target)
            return
        except PermissionError:
            if attempt == 29:
                raise
            time.sleep(.1)


def require_job(name):
    """Refuse to run unless run_job.ps1 started this job: JQ_ARMBAR_CAPTURE_JOB names it, JQ_ARMBAR_CAPTURE_OUT is its folder."""
    job = os.environ.get('JQ_ARMBAR_CAPTURE_JOB')
    check(job, 'JQ_ARMBAR_CAPTURE_JOB is not set: start this job with run_job.ps1')
    check(job == name, 'JQ_ARMBAR_CAPTURE_JOB is "%s" but this script is the job "%s"' % (job, name))
    out = os.environ.get('JQ_ARMBAR_CAPTURE_OUT')
    check(out, 'JQ_ARMBAR_CAPTURE_OUT is not set: start this job with run_job.ps1')
    out = Path(out).resolve()
    check(out == Path(os.environ['JQ_ARMBAR_CAPTURE_OUT']).resolve(), 'Wrong capture output')
    check(out.is_dir(), 'Output folder does not exist: ' + str(out))
    return out


def stem_for(spec, frame, pass_name, set_name='current', camera=None):
    return spec['stem'].format(**{'pass': pass_name, 'frame': int(frame), 'camera': camera or spec['camera'], 'set': set_name})


def normalise(spec):
    """Fill the defaults of a job description and reject one that cannot give the asked pictures."""
    spec = dict(spec)
    missing = [key for key in REQUIRED if key not in spec]
    check(not missing, 'Job description lacks: ' + ', '.join(missing))
    for key, value in DEFAULTS.items():
        spec.setdefault(key, value)
    check(re.fullmatch(r'[A-Za-z0-9_-]+', spec['job']), 'Unsafe job name')
    check(spec['camera'] in spec['cameras'] and spec['camera'] in spec['cameraActors'], 'Unknown camera: ' + str(spec['camera']))
    view = spec['cameras'][spec['camera']]
    check(len(view['position']) == 3 and len(view['aim']) == 3, 'Camera needs a position and an aim')
    frames = [int(frame) for frame in spec['frames']]
    check(frames and len(set(frames)) == len(frames) and min(frames) >= 0, 'Frames must be a list of different whole numbers')
    spec['frames'] = frames
    spec['width'], spec['height'] = int(spec['width']), int(spec['height'])
    check(spec['width'] > 0 and spec['height'] > 0, 'Bad output size')
    for key in ('spatialSamples', 'engineWarmUp', 'renderWarmUp'):
        spec[key] = int(spec[key])
        check(spec[key] >= (1 if key == 'spatialSamples' else 0), 'Bad ' + key)
    roles = [athlete['role'] for athlete in spec['athletes']]
    check(roles and len(set(roles)) == len(roles) and len({athlete['actor'] for athlete in spec['athletes']}) == len(roles), 'Athletes need different roles and actors')
    check(set(spec['outfitMeshes']) <= set(roles), 'Jacket mesh swap names an unknown role')
    names = [item['pass'] for item in spec['passes']]
    check(names and len(set(names)) == len(names), 'Colour passes need different names')
    for item in spec['passes']:
        for group in spec['colorParameters']:
            check(set(item[group]) == set(roles), 'Pass %s needs a %s colour for every athlete' % (item['pass'], group))
            check(all(len(colour) == 3 for colour in item[group].values()), 'Colours are three linear numbers')
    views = list(spec['views'] or [spec['camera']])
    check(len(set(views)) == len(views) and all(v in spec['cameras'] and v in spec['cameraActors'] for v in views), 'Views must be different known cameras: ' + str(views))
    spec['views'] = views
    sets = list(spec['sets'])
    check(sets and len(set(sets)) == len(sets) and all(name in {'current': None} for name in sets), 'Sets must be different names out of %s: %s' % (', '.join({'current': None}), sets))
    spec['sets'] = sets
    spec['stageSpawn'] = spec['stageSpawn'] or os.environ.get('JQ_ARMBAR_STAGE_SPAWN', '').strip() or 'pie'
    check(spec['stageSpawn'] in ('pie', 'editor'), 'stageSpawn is "pie" or "editor"')
    spec['warmUpSizes'] = [[int(size[0]), int(size[1])] for size in spec['warmUpSizes']]
    check(all(w > 0 and h > 0 and abs(w / h - spec['width'] / spec['height']) < .01 for w, h in spec['warmUpSizes']), 'Warm-up sizes need the aspect of the pictures')
    check(len({tuple(size) for size in spec['warmUpSizes']}) == len(spec['warmUpSizes']), 'Warm-up sizes must differ')
    stems = [stem_for(spec, frame, name, set_name, camera) for camera in views for frame in frames for set_name in sets for name in names]
    check(not any(stem.startswith('warmup-') for stem in stems), 'A stem must not begin with "warmup-"')
    check(len(set(stems)) == len(stems), 'The stem must differ for every camera, frame, set and pass: use {camera}, {frame}, {set} and {pass}')
    check(all(re.fullmatch(r'[A-Za-z0-9_-]+', stem) for stem in stems), 'Unsafe output stem')
    # The optional keys of a view job (see the module text). A job that names none of them is not touched.
    view = spec.get('view')
    check(view is None or re.fullmatch(r'[a-z][a-z0-9_]*/[a-z]+-[a-z]+', str(view)), 'A view id is <move>/<performer>-<camera>: ' + str(view))
    probe = spec.get('probeSequence')
    check(probe is None or (isinstance(probe, str) and probe.startswith('/Game/')), 'probeSequence is the path of a level sequence')
    bindings = spec.get('bindings')
    if bindings is not None:
        check(probe is None, 'Run-time bindings together with a probe sequence were never delivered: not supported')
        check(bindings and all(re.fullmatch(r'[0-9A-F]{32}', str(row.get('binding', ''))) for row in bindings), 'A run-time binding names the 32 hex digits of an actor binding')
        check(len({row['binding'] for row in bindings}) == len(bindings), 'Run-time bindings must name different bindings')
        check(sorted(str(row.get('actor')) for row in bindings) == sorted(athlete['actor'] for athlete in spec['athletes']),
              'Run-time bindings must give every athlete actor exactly one binding')
    stage = spec.get('pairStaging')
    if stage is not None:
        check(all(key in stage for key in ('positionCm', 'rotationQuaternion', 'scale', 'pivotActor')), 'pairStaging needs positionCm, rotationQuaternion, scale and pivotActor')
        check(len(stage['positionCm']) == 3 and len(stage['rotationQuaternion']) == 4 and [float(x) for x in stage['scale']] == [1., 1., 1.],
              'pairStaging is a rigid transform: a position, a quaternion and scale 1')
        check(abs(math.sqrt(sum(float(x) ** 2 for x in stage['rotationQuaternion'])) - 1.) < 1e-6, 'pairStaging rotation must be a unit quaternion')
        check(stage['pivotActor'] not in [spec['cameraActors'][name] for name in views] and stage['pivotActor'] not in roles_actors(spec),
              'The pair staging pivot must be an actor this job neither renders through nor animates')
    return spec


def roles_actors(spec):
    return [athlete['actor'] for athlete in spec['athletes']]


# ---------------------------------------------------------------- the still (single_frame.py)

def snapshot(camera, components):
    for component in components:
        check(not component.is_component_tick_enabled(), 'Skeletal component ticks must already be frozen')
        check(component.get_forced_lod() == 1, 'Explicit skeletal LOD0 is required')
    return {'cameraTransform': camera.get_actor_transform().export_text(),
            'cameraFov': float(camera.camera_component.field_of_view),
            'cameraAspect': float(camera.camera_component.aspect_ratio),
            'bones': {c.get_path_name(): full_pose(c) for c in components}}


class Still:
    """One Movie Render Queue still of the current, already frozen, PIE world through one camera."""

    def __init__(self, world, camera, components, output, stem, size, settings, on_finished):
        self.world = world
        self.camera = camera
        self.components = components
        self.output = output
        self.stem = stem
        self.size = size
        self.settings = settings
        self.on_finished = on_finished
        self.handle = None
        self.done = False
        self.report = {'status': 'prepared_unverified', 'captureApi': 'MoviePipeline.initialize in existing frozen PIE world',
                       'spatialSamples': settings['spatialSamples'], 'temporalSamples': 1, 'antiAliasing': 'NONE',
                       'engineWarmupFrames': settings['engineWarmUp'], 'renderWarmupFrames': settings['renderWarmUp'],
                       'assetSaves': False, 'sameWorld': world.get_path_name(), 'runtimeVerified': False, 'tickProofSamples': 0}

    def start(self):
        self.started = time.monotonic()
        self.initial = snapshot(self.camera, self.components)
        self.initial_hash = digest(self.initial)
        sequence_name = 'LS_ClaudeLookStill_' + self.stem
        sequence_path = SCRATCH + '/' + sequence_name
        # EditorAssetLibrary rejects PIE. These native lookups load nothing, and the disk
        # check makes sure no saved package is ever shadowed.
        sequence_object = sequence_path + '.' + sequence_name
        sequence_disk = Path(unreal.Paths.project_dir()).resolve() / 'Content' / (sequence_path[6:] + '.uasset')
        check(unreal.find_package(sequence_path) is None, 'Scratch package already loaded')
        check(unreal.find_object(None, sequence_object) is None, 'Scratch sequence already loaded')
        check(not sequence_disk.exists(), 'Scratch sequence already saved')
        self.sequence = unreal.AssetToolsHelpers.get_asset_tools().create_asset(sequence_name, SCRATCH, unreal.LevelSequence, unreal.LevelSequenceFactoryNew())
        check(self.sequence, 'Cannot create new unsaved camera-cut sequence')
        self.sequence.set_display_rate(unreal.FrameRate(30, 1))
        self.sequence.set_playback_start(0)
        self.sequence.set_playback_end(1)
        binding = self.sequence.add_possessable(self.camera)
        check(list(unreal.MovieSceneSequenceExtensions.locate_bound_objects(self.sequence, binding, self.world)) == [self.camera],
              'Camera binding did not resolve to exact current PIE camera')
        track = self.sequence.add_track(unreal.MovieSceneCameraCutTrack)
        cut = track.add_section()
        cut.set_start_frame(-1)
        cut.set_end_frame(1)
        binding_id = unreal.MovieSceneObjectBindingID()
        binding_id.set_editor_property('Guid', binding.get_id())
        cut.set_editor_property('CameraBindingID', binding_id)
        self.queue = unreal.MoviePipelineQueue()
        self.job = self.queue.allocate_new_job(unreal.MoviePipelineExecutorJob)
        self.job.sequence = unreal.SoftObjectPath(self.sequence.get_path_name())
        self.job.job_name = self.stem
        config = self.job.get_configuration()
        output = config.find_or_add_setting_by_class(unreal.MoviePipelineOutputSetting)
        output.output_directory = unreal.DirectoryPath(str(self.output))
        output.file_name_format = self.stem + '.{frame_number}'
        output.output_resolution = unreal.IntPoint(*self.size)
        output.use_custom_playback_range = True
        output.custom_start_frame = 0
        output.custom_end_frame = 1
        output.handle_frame_count = 0
        output.output_frame_step = 1
        output.override_existing_output = False
        output.flush_disk_writes_per_shot = True
        output.auto_version = False
        aa = config.find_or_add_setting_by_class(unreal.MoviePipelineAntiAliasingSetting)
        aa.spatial_sample_count = self.settings['spatialSamples']
        aa.temporal_sample_count = 1
        aa.override_anti_aliasing = True
        aa.anti_aliasing_method = unreal.AntiAliasingMethod.AAM_NONE
        aa.engine_warm_up_count = self.settings['engineWarmUp']
        aa.render_warm_up_count = self.settings['renderWarmUp']
        aa.use_camera_cut_for_warm_up = False
        aa.render_warm_up_frames = True
        render = config.find_or_add_setting_by_class(unreal.MoviePipelineDeferredPassBase)
        render.disable_multisample_effects = True
        render.accumulator_includes_alpha = False
        png = config.find_or_add_setting_by_class(unreal.MoviePipelineImageSequenceOutput_PNG)
        png.write_alpha = False
        self.report.update(sequencePath=sequence_path, sequenceSaved=False, beforeStateSha256=self.initial_hash,
                           outputResolution=list(self.size),
                           renderSettingsReadback={'spatial': aa.spatial_sample_count, 'temporal': aa.temporal_sample_count,
                                                   'overrideAA': aa.override_anti_aliasing, 'aa': str(aa.anti_aliasing_method),
                                                   'engineWarmup': aa.engine_warm_up_count, 'renderWarmup': aa.render_warm_up_count,
                                                   'renderWarmupFrames': aa.render_warm_up_frames, 'writeAlpha': png.write_alpha})
        self.pipeline = unreal.MoviePipeline(outer=self.world)
        self.pipeline.on_movie_pipeline_work_finished_delegate.add_callable_unique(self.finished)
        self.handle = unreal.register_slate_post_tick_callback(self.tick)
        self.report['status'] = 'rendering'
        self.write()
        self.pipeline.initialize(self.job)

    def write(self):
        write_json(self.output / (self.stem + '-mrq-report.json'), self.report)

    def tick(self, delta):
        if self.done:
            return
        try:
            check(time.monotonic() - self.started < self.settings['stillTimeoutSeconds'], 'MRQ still exceeded its time limit')
            check(digest(snapshot(self.camera, self.components)) == self.initial_hash, 'Frozen camera or all-bone pose changed during MRQ')
            self.report['tickProofSamples'] += 1
        except Exception as error:
            self.report['error'] = repr(error)
            self.report['traceback'] = traceback.format_exc()
            self.write()
            self.pipeline.request_shutdown(True)

    def finished(self, result):
        if self.done:
            return
        self.done = True
        if self.handle is not None:
            unreal.unregister_slate_post_tick_callback(self.handle)
        try:
            check(bool(result.success) and not self.report.get('error'), 'Movie pipeline reported failure')
            after = snapshot(self.camera, self.components)
            check(digest(after) == self.initial_hash, 'Final frozen camera/pose changed')
            paths = []
            for shot in result.shot_data:
                for _, data in shot.render_pass_data.items():
                    paths.extend(str(p) for p in data.file_paths)
            check(len(paths) == 1, 'Expected one PNG output, got %d' % len(paths))
            written = Path(paths[0]).resolve()
            check(written.is_relative_to(self.output.resolve()), 'Output escaped the run folder')
            raw = written.read_bytes()
            check(raw[:8] == b'\x89PNG\r\n\x1a\n', 'Output is not PNG')
            w, h, depth, color, *_ = struct.unpack('>IIBBBBB', raw[16:29])
            check((w, h) == tuple(self.size) and depth == 8 and color in (2, 6), 'Unexpected PNG size or bit depth: %dx%d depth %d type %d' % (w, h, depth, color))
            self.report.update(status='single_frame_written', runtimeVerified=True, afterStateSha256=digest(after),
                               output={'path': str(written), 'width': w, 'height': h, 'bitDepth': depth, 'colorType': color,
                                       'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
        except Exception as error:
            self.report.update(status='failed', error=repr(error), traceback=traceback.format_exc())
        self.report['elapsedSeconds'] = time.monotonic() - self.started
        self.write()
        self.on_finished(self.report)


def start_still(world, camera, frozen_components, output_dir, stem, size, settings, on_finished):
    check('-nullrhi' not in unreal.SystemLibrary.get_command_line().lower(), 'A rendering process is required')
    check(unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_game_world() == world, 'Use the existing current PIE world')
    check(re.fullmatch(r'[A-Za-z0-9_-]+', stem), 'Unsafe output stem')
    output = Path(output_dir).resolve()
    check(output == Path(os.environ['JQ_ARMBAR_CAPTURE_OUT']).resolve() and output.is_dir(), 'Armbar capture folder only')
    check(frozen_components and callable(on_finished), 'Frozen meshes and completion callback required')
    taken = [p.name for p in output.iterdir() if p.name.startswith(stem + '.') or p.name == stem + '-mrq-report.json']
    check(not taken, 'Never overwrite an earlier still: ' + ', '.join(taken))
    still = Still(world, camera, list(frozen_components), output, stem, tuple(size), settings, on_finished)
    ACTIVE.append(still)
    still.start()
    return still


# ---------------------------------------------------------------- camera exposure

def _plain(value):
    return getattr(value, 'name', value) if not isinstance(value, (bool, int, float, str)) else value


def _same(actual, wanted):
    if isinstance(wanted, bool) or isinstance(wanted, str):
        return actual == wanted
    return abs(float(actual) - float(wanted)) < 1e-6


def camera_exposure(camera, wanted):
    """Read the camera's post-process settings; write `wanted` only where the camera differs. Returns a record."""
    component = camera.camera_component
    keys = list(wanted or DEFAULT_EXPOSURE)
    post = component.get_editor_property('post_process_settings')
    before = {key: _plain(post.get_editor_property(key)) for key in keys}
    record = {'before': before, 'blendWeightBefore': float(component.post_process_blend_weight), 'written': False,
              'aspectRatio': float(component.aspect_ratio), 'constrainAspectRatio': bool(component.get_editor_property('constrain_aspect_ratio'))}
    if wanted is None:
        return record
    differs = [key for key in keys if not _same(before[key], wanted[key])]
    if differs or abs(record['blendWeightBefore'] - 1.) > 1e-6:
        for key in differs:
            value = wanted[key]
            if key == 'auto_exposure_method':
                value = getattr(unreal.AutoExposureMethod, value)
            post.set_editor_property(key, value)
        component.set_editor_property('post_process_settings', post)
        component.post_process_blend_weight = 1.
        post = component.get_editor_property('post_process_settings')
        after = {key: _plain(post.get_editor_property(key)) for key in keys}
        check(all(_same(after[key], wanted[key]) for key in keys), 'Camera exposure could not be set')
        record.update(written=True, changed=differs, after=after, blendWeightAfter=float(component.post_process_blend_weight))
    return record


# ---------------------------------------------------------------- the scene (render.py / capture.py)

class Capture:
    def __init__(self, spec, out):
        self.S = spec
        self.out = Path(out)
        self.started = time.monotonic()
        self.handle = None
        self.busy = False
        self.done = False
        self.phase = 'wait_game'
        self.materials = []
        self.roles = {}
        self.error = None
        self.shots = [(camera, frame) for camera in spec['views'] for frame in spec['frames']]
        self.shot_index = 0
        self.set_index = 0
        self.pass_index = 0
        self.frozen = None
        self.game_seen = None
        self.stage = None
        self.stage_state = None
        self.warm_index = 0
        self.warming = False
        self.spawn_mode = spec['stageSpawn']
        self.needs_stage = any({'current': None}[name] is not None for name in spec['sets'])
        self.expected = len(self.shots) * len(spec['sets']) * len(spec['passes'])
        # When to give up: the job's own limit, or shortly before run_job.ps1 stops the process.
        self.deadline = self.started + float(spec['timeoutSeconds'])
        self.deadline_reason = 'its time limit of %d s' % spec['timeoutSeconds']
        kill_at = os.environ.get('JQ_ARMBAR_CAPTURE_KILL_AT')
        if kill_at:
            before_kill = self.started + (float(kill_at) - time.time()) - KILL_MARGIN_SECONDS
            if before_kill < self.deadline:
                self.deadline = before_kill
                self.deadline_reason = 'the time run_job.ps1 allows this process'
        self.R = {'status': 'starting', 'job': spec['job'], 'spec': spec, 'outputs': [], 'captures': [], 'outfits': [],
                  'renderMethod': 'frozen PIE frame, one Movie Render Queue still per camera, frame, set and colour pass',
                  'setTable': {name: {'current': None}[name] for name in spec['sets']},
                  'secondsAllowed': self.deadline - self.started,
                  'assetSaves': False, 'pixelsEdited': False}
        self.sequence_path = None   # the sequence on the LevelSequenceActor now (a view job may probe on another one first)
        self.pair_pivot = None      # the shared parent of both athletes in an opponent view
        if spec.get('view'):
            self.R['view'] = spec['view']

    def record(self, stage=None):
        if stage:
            self.R['lastStage'] = stage
            unreal.log('ClaudeLook: ' + stage)
        write_json(self.out / 'report.json', self.R)

    def start(self):
        S = self.S
        check('-nullrhi' not in unreal.SystemLibrary.get_command_line().lower(), 'A rendering process is required (no -NullRHI)')
        project = Path(unreal.Paths.project_dir()).resolve()
        check(project == Path(os.environ['JQ_ARMBAR_NATIVE_PROJECT']).resolve(), 'Wrong native project')
        self.R['project'] = str(project)
        self.R['commandLine'] = str(unreal.SystemLibrary.get_command_line())
        self.view = S['cameras'][S['camera']]
        self.editor = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
        self.level = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
        check(not self.level.is_in_play_in_editor(), 'Unrelated PIE active')
        check(unreal.EditorLoadingAndSavingUtils.load_map(S['map']), 'Saved map unavailable: ' + S['map'])
        unreal.SystemLibrary.execute_console_command(self.editor.get_editor_world(), 'Editor.AsyncAssetCompilationFinishAll')
        streaming = {}
        for name in ('PixelStreaming2.InitializeDefaultStreamer', 'PixelStreaming2.AutoStartStream', 'PixelStreaming2.Editor.AutoStreamPIE',
                     'PixelStreaming2.Editor.StartOnLaunch', 'PixelStreaming2.Editor.UseRemoteSignallingServer'):
            try:
                streaming[name] = unreal.SystemLibrary.get_console_variable_int_value(name)
            except Exception as error:  # recorded only: it does not change the picture
                streaming[name] = repr(error)
        self.R['streamingStartupSettings'] = streaming
        unreal.EditorPythonScripting.set_keep_python_script_alive(True)
        if self.needs_stage and self.spawn_mode == 'editor':
            import cl_stage
            self.R['stageEditorSpawn'] = cl_stage.spawn_in_editor_world(S['sets'])
        self.handle = unreal.register_slate_post_tick_callback(self.tick)
        self.pie_requested = time.monotonic()
        self.level.editor_request_begin_play()
        self.record('waiting for PIE')

    def bind(self, athlete):
        S = self.S
        role = athlete['role']
        actor = self.byname.get(athlete['actor'])
        check(actor, 'Athlete not found in the play world: ' + athlete['actor'])
        meshes = actor.get_components_by_class(unreal.SkeletalMeshComponent)
        row = {'actor': actor}
        for key in PARTS:
            found = [c for c in meshes if c.get_name() == S['componentNames'][key]]
            check(len(found) == 1, '%s: expected one skeletal mesh component named %s' % (athlete['actor'], S['componentNames'][key]))
            row[key] = found[0]
        row['lods'] = list(actor.get_components_by_class(unreal.LODSyncComponent))
        for lod in row['lods']:
            lod.forced_lod = 0
        for c in meshes:
            c.set_forced_lod(1)
        original = row['outfit'].get_skinned_asset()
        wanted = S['outfitMeshes'].get(role)
        if wanted:
            target = unreal.load_asset(wanted)
            check(target, 'Jacket mesh unavailable: ' + wanted)
            check(path(original.get_editor_property('skeleton')) == path(target.get_editor_property('skeleton')), 'Outfit skeleton changed')
            leader = row['outfit'].leader_pose_component
            relative = row['outfit'].get_relative_transform().export_text()
            slots = row['outfit'].get_num_materials()
            row['outfit'].set_skinned_asset_and_update(target, False)
            row['outfit'].set_forced_lod(1)
            check(row['outfit'].leader_pose_component == leader and row['outfit'].get_relative_transform().export_text() == relative
                  and row['outfit'].get_num_materials() == slots, 'Transient outfit swap changed attachment/material slots')
            check(path(row['outfit'].get_skinned_asset()) == wanted, 'Jacket mesh swap failed')
        self.R['outfits'].append({'role': role, 'actor': path(actor), 'saved': path(original), 'shown': path(row['outfit'].get_skinned_asset()), 'assetSaved': False})
        check(row['outfit'].leader_pose_component == row['body'], 'Outfit leader differs')
        row['outfit'].suspend_clothing_simulation()
        groom_records = []
        for groom in actor.get_components_by_class(unreal.GroomComponent):
            asset = groom.get_editor_property('groom_asset')
            if asset is None:
                continue
            groups = [bool(x.get_editor_property('solver_settings').get_editor_property('enable_simulation')) for x in asset.get_editor_property('hair_groups_physics')]
            settings = groom.simulation_settings
            effective = any(groups) and (not settings.override_settings or settings.solver_settings.enable_simulation)
            if effective:
                settings.override_settings = True
                solver = settings.solver_settings
                solver.enable_simulation = True
                settings.solver_settings = solver
                groom.simulation_settings = settings
                groom.set_enable_simulation(False)
            after = groom.simulation_settings
            check(not any(groups) or (after.override_settings and not after.solver_settings.enable_simulation), 'Groom simulation remained enabled')
            groom_records.append({'name': groom.get_name(), 'groom': path(asset), 'binding': path(groom.get_editor_property('binding_asset')),
                                  'simulationSettings': after.export_text()})
        row['grooms'] = groom_records
        wanted_names = {name for names in S['colorParameters'].values() for name in names}
        for slot in range(row['outfit'].get_num_materials()):
            original_material = row['outfit'].get_material(slot)
            mid = row['outfit'].create_dynamic_material_instance(slot, original_material)
            check(mid, 'Transient material failed')
            names = {k: [str(n) for n in getattr(unreal.MaterialEditingLibrary, 'get_' + k + '_parameter_names')(original_material)] for k in ('vector', 'scalar', 'texture')}
            baseline = material(mid, names)
            check(wanted_names <= set(names['vector']), 'Colour parameters missing on outfit slot %d of %s' % (slot, athlete['actor']))
            self.materials.append({'role': role, 'slot': slot, 'mid': mid, 'baseline': baseline, 'names': names})
        return row

    def apply_bindings(self, sequence):
        """runtime_assignment.py (the extra sumo views): actor bindings of the sequence get their actor for this play
        session, before the sequence plays. Nothing is saved; the bindings are checked like saved ones afterwards."""
        found = {binding.get_id().export_text(): binding for binding in sequence.get_bindings()}
        records = []
        for row in self.S['bindings']:
            binding = found.get(row['binding'])
            check(binding, 'The sequence has no binding ' + row['binding'])
            if row.get('bodyBinding'):
                body = found.get(row['bodyBinding'])
                check(body and body.get_parent().get_id().export_text() == row['binding'], 'The Body binding must be a child of its actor binding: ' + row['bodyBinding'])
            actor = self.byname.get(row['actor'])
            check(actor, 'A run-time binding names an actor the play world does not have: ' + row['actor'])
            bid = unreal.MovieSceneObjectBindingID()
            bid.set_editor_property('Guid', binding.get_id())
            self.sequence_actor.set_binding(bid, [actor], False)
            records.append({'binding': row['binding'], 'name': str(binding.get_name()), 'actor': actor.get_name(), 'assetSaved': False})
        self.R['runtimeBindingOverrides'] = records

    def apply_pair_staging(self):
        """apply_pair_staging of Codex's opponent jobs: both athletes become children, their own transforms kept relative,
        of one actor this job does not render through (Codex: the unused camera), which carries the rigid transform.
        The athletes are not mirrored and nothing is saved."""
        stage = self.S['pairStaging']
        pivot = self.byname.get(stage['pivotActor'])
        check(pivot, 'Pair staging pivot not found: ' + str(stage['pivotActor']))
        check(pivot not in self.camera_actors.values() and pivot not in [row['actor'] for row in self.roles.values()], 'The pair staging pivot must not be a camera or an athlete of this job')
        check(pivot.get_attach_parent_actor() is None and pivot.get_editor_property('root_component'), 'Unused camera cannot be pair parent')
        transform = unreal.Transform()
        transform.translation = unreal.Vector(*[float(x) for x in stage['positionCm']])
        transform.rotation = unreal.Quat(*[float(x) for x in stage['rotationQuaternion']])
        transform.scale3d = unreal.Vector(1., 1., 1.)
        pivot.set_actor_transform(transform, False, False)
        pivot.set_actor_hidden_in_game(True)
        placed = pivot.get_actor_transform()
        rotation = [float(placed.rotation.x), float(placed.rotation.y), float(placed.rotation.z), float(placed.rotation.w)]
        wanted = [float(x) for x in stage['rotationQuaternion']]
        check(math.dist(vec(placed.translation), [float(x) for x in stage['positionCm']]) < 1e-4
              and min(math.dist(rotation, wanted), math.dist(rotation, [-x for x in wanted])) < 1e-4
              and math.dist(vec(placed.scale3d), [1., 1., 1.]) < 1e-4, 'Shared rigid pair stage differs: ' + placed.export_text())
        self.pair_pivot = pivot
        rule = unreal.AttachmentRule.KEEP_RELATIVE
        for row in self.roles.values():
            actor = row['actor']
            root = actor.get_editor_property('root_component')
            check(actor.get_attach_parent_actor() is None, 'Unexpected original parent: ' + actor.get_name())
            check(not any(root.get_editor_property('absolute_' + key) for key in ('location', 'rotation', 'scale')), 'Actor must inherit stage')
            check(actor.attach_to_actor(pivot, 'None', rule, rule, rule, False), 'Pair staging attachment failed')
            check(actor.get_attach_parent_actor() == pivot, 'Pair attachment readback differs')
        self.R['pairStaging'] = {'transform': {key: stage[key] for key in ('positionCm', 'rotationQuaternion', 'scale')}, 'pivot': pivot.get_name(),
                                 'pivotTransform': placed.export_text(), 'method': 'both athlete actors attached KEEP_RELATIVE to an actor the job does not render through',
                                 'attached': [row['actor'].get_name() for row in self.roles.values()], 'mirrorApplied': False, 'assetSaved': False}

    def switch_sequence(self):
        """capture.py of the wrestling jobs: a view whose play probe ran on another sequence takes its own before its first frame."""
        S = self.S
        sequence = unreal.load_asset(S['sequence'])
        check(sequence, 'Sequence unavailable: ' + S['sequence'])
        rate = sequence.get_display_rate()
        check(abs(rate.numerator / rate.denominator - self.fps) < 1e-9 and int(sequence.get_playback_start()) == self.first_frame
              and int(sequence.get_playback_end()) == self.end_frame, 'The sequence of the view and its probe sequence differ in rate or range')
        self.player.stop()
        self.sequence_actor.set_sequence(sequence)
        self.player = self.sequence_actor.sequence_player
        self.R['sequence'].update(probePath=self.R['sequence']['path'], path=path(sequence))
        self.sequence_path = S['sequence']
        self.record('sequence switched to ' + S['sequence'])

    def result_row(self, index, o):
        """One picture in job-result.json. A view job (job description "view") also gets the view id and the scene state
        of the still (clock, camera, pose hashes), so that a run can be compared with Codex's reports from this file alone."""
        row = {'file': Path(o['path']).name, 'camera': o['camera'], 'frame': o['frame'], 'set': o['set'], 'pass': o['pass'], 'width': o['width'],
               'height': o['height'], 'bytes': o['bytes'], 'sha256': o['sha256']}
        if self.S.get('view'):
            state = self.R['captures'][index]['state']
            row.update({'view': self.S['view'], 'sequenceSeconds': o['sequenceSeconds'],
                        'sceneState': {'camera': state['camera'], 'fov': state['fov'], 'pairStaging': state.get('pairStaging'),
                                       'roles': {role: {'actorTransform': r['actorTransform'], 'allBonesSha256': r['allBonesSha256'], 'outfit': r['meshes']['outfit']}
                                                 for role, r in state['roles'].items()}}})
        return row

    def apply_pass(self, pass_spec):
        for m in self.materials:
            for group, names in self.S['colorParameters'].items():
                for name in names:
                    m['mid'].set_vector_parameter_value(name, unreal.LinearColor(*pass_spec[group][m['role']], m['baseline']['vector'][name][3]))

    def hide_observer_pawns(self):
        athletes = [row['actor'] for row in self.roles.values()]
        actions = []
        for pawn in unreal.GameplayStatics.get_all_actors_of_class(self.game, unreal.Pawn):
            if pawn in athletes:
                continue
            primitives = pawn.get_components_by_class(unreal.PrimitiveComponent)
            before = {'actor': path(pawn), 'class': pawn.get_class().get_path_name(), 'actorHidden': bool(pawn.get_editor_property('hidden')),
                      'primitives': [{'name': c.get_name(), 'class': c.get_class().get_path_name(), 'hiddenInGame': bool(c.get_editor_property('hidden_in_game'))} for c in primitives]}
            pawn.set_actor_hidden_in_game(True)
            for component in primitives:
                component.set_hidden_in_game(True, True)
            actions.append(before)
        self.R.setdefault('observerPawnsHidden', actions)

    def check_observers_hidden(self):
        athletes = [row['actor'] for row in self.roles.values()]
        for pawn in unreal.GameplayStatics.get_all_actors_of_class(self.game, unreal.Pawn):
            if pawn in athletes:
                continue
            check(bool(pawn.get_editor_property('hidden')) and all(c.get_editor_property('hidden_in_game') for c in pawn.get_components_by_class(unreal.PrimitiveComponent)),
                  'An observer pawn is visible: ' + pawn.get_name())

    def visibility_inventory(self):
        inventory = []
        for actor in unreal.GameplayStatics.get_all_actors_of_class(self.game, unreal.Actor):
            primitives = []
            for component in actor.get_components_by_class(unreal.PrimitiveComponent):
                mesh = None
                if isinstance(component, unreal.StaticMeshComponent):
                    mesh = path(component.static_mesh)
                elif isinstance(component, unreal.SkeletalMeshComponent):
                    mesh = path(component.get_skinned_asset())
                elif isinstance(component, unreal.GroomComponent):
                    mesh = path(component.get_editor_property('groom_asset'))
                primitives.append({'name': component.get_name(), 'visible': bool(component.is_visible()),
                                   'hiddenInGame': bool(component.get_editor_property('hidden_in_game')), 'mesh': mesh})
            if primitives:
                inventory.append({'name': actor.get_name(), 'class': actor.get_class().get_path_name(), 'hidden': bool(actor.get_editor_property('hidden')),
                                  'transform': actor.get_actor_transform().export_text(), 'primitives': primitives})
        return inventory

    def state(self, pass_spec):
        """Everything that decides the picture except the colours; raises when the scene is not the one asked for."""
        S = self.S
        self.check_observers_hidden()
        check(not self.player.is_playing(), 'Sequence not paused')
        check(abs(seconds(self.player) - self.frame / self.fps) < 1e-5, 'Sequence is not at the requested frame %d' % self.frame)
        check(self.pc.get_view_target() == self.camera, 'The view target is not the capture camera')
        check(math.dist(vec(self.manager.get_camera_location()), vec(self.camera.get_actor_location())) < .01, 'Actual camera position differs')
        check(math.dist(vec(self.camera.get_actor_location()), [float(x) for x in self.view['position']]) < .01, 'Camera is not at the requested position')
        check(abs(self.manager.get_fov_angle() - S['cameraFov']) < .001, 'Actual FOV differs')
        result = {'frame': self.frame, 'sequenceSeconds': seconds(self.player), 'camera': self.camera.get_actor_transform().export_text(),
                  'fov': float(self.manager.get_fov_angle()), 'aspect': float(self.camera.camera_component.aspect_ratio), 'roles': {}}
        check(self.sequence_path == S['sequence'], 'The LevelSequenceActor does not hold the sequence to render')
        if S.get('pairStaging'):
            check(self.pair_pivot is not None and all(row['actor'].get_attach_parent_actor() == self.pair_pivot for row in self.roles.values()), 'Shared pair parent changed')
            result['pairStaging'] = {key: S['pairStaging'][key] for key in ('positionCm', 'rotationQuaternion', 'scale')}
        for role, row in self.roles.items():
            wanted = S['outfitMeshes'].get(role)
            if wanted:
                check(path(row['outfit'].get_skinned_asset()) == wanted, 'The shown jacket mesh changed')
            check(all(int(lod.forced_lod) == 0 for lod in row['lods'])
                  and all(c.get_forced_lod() == 1 for c in row['actor'].get_components_by_class(unreal.SkeletalMeshComponent)), 'Required LOD0 changed')
            check(all(not row[k].is_component_tick_enabled() for k in PARTS), 'Frozen skeletal ticks resumed')
            joints = {name: vec(row['body'].get_socket_location(name)) for name in JOINTS if row['body'].get_bone_index(name) >= 0}
            shared = [name for name in joints if row['outfit'].get_bone_index(name) >= 0]
            check(shared and max(math.dist(joints[name], vec(row['outfit'].get_socket_location(name))) for name in shared) < .1, 'Outfit detached: ' + role)
            if 'head' in joints and row['face'].get_bone_index('head') >= 0:
                check(math.dist(joints['head'], vec(row['face'].get_socket_location('head'))) < .1, 'Face detached: ' + role)
            bones = {k: full_pose(row[k]) for k in PARTS}
            result['roles'][role] = {'actorTransform': row['actor'].get_actor_transform().export_text(),
                                     'bodyWorldTransform': row['body'].get_world_transform().export_text(),
                                     'worldJoints': joints, 'allBonesSha256': {k: digest(v) for k, v in bones.items()},
                                     'meshes': {k: path(row[k].get_skinned_asset()) for k in PARTS}}
        groups = S['colorParameters']
        for m in self.materials:
            value = material(m['mid'], m['names'])
            base = m['baseline']
            check(value['scalar'] == base['scalar'] and value['texture'] == base['texture'], 'A non-colour material channel changed')
            for name, b in base['vector'].items():
                expected = b
                for group, names in groups.items():
                    if name in names:
                        expected = [*[float(x) for x in pass_spec[group][m['role']]], b[3]]
                check(max(abs(a - e) for a, e in zip(value['vector'][name], expected)) < 1e-6, 'Material colour is not the requested one: ' + name)
        return result

    def begin_pass(self):
        S = self.S
        self.pass_spec = S['passes'][self.pass_index]
        self.set_name = S['sets'][self.set_index]
        if self.stage is not None and (not self.stage.applied or self.stage.current != self.set_name):
            self.stage_state = self.stage.apply(self.set_name, self.roles)
            unreal.log('ClaudeLook: set ' + self.set_name)
        self.apply_pass(self.pass_spec)
        self.before = self.state(self.pass_spec)
        if self.frozen is None:
            self.frozen = self.before
        else:
            check(self.before == self.frozen, 'Geometry or camera changed between colour passes')
        self.stem = stem_for(S, self.frame, self.pass_spec['pass'], self.set_name, self.camera_name)
        size = (S['width'], S['height'])
        self.warming = self.warm_index < len(S['warmUpSizes'])
        if self.warming:
            size = tuple(S['warmUpSizes'][self.warm_index])
            self.stem = 'warmup-%dx%d' % size
        self.mrq_result = None
        self.phase = 'mrq'
        self.capture_started = time.monotonic()
        components = [row[k] for row in self.roles.values() for k in PARTS]
        settings = {k: S[k] for k in ('spatialSamples', 'engineWarmUp', 'renderWarmUp', 'stillTimeoutSeconds')}
        self.mrq = start_still(self.game, self.camera, components, self.out, self.stem, size, settings, self.mrq_done)
        self.record('still ' + self.stem)

    def mrq_done(self, report):
        self.mrq_result = report

    def finish(self, error=None):
        if error is not None and self.error is None:
            self.error = error
            self.R.update(error=repr(error), traceback=traceback.format_exc())
            unreal.log_error('ClaudeLook: ' + repr(error))
        if hasattr(self, 'level') and self.level.is_in_play_in_editor():
            self.phase = 'finish_game'
            self.finish_started = time.monotonic()
            self.level.editor_request_end_play()
            return
        self.complete()

    def complete(self):
        if self.done:
            return
        self.done = True
        try:
            if self.handle is not None:
                unreal.unregister_slate_post_tick_callback(self.handle)
            expected = self.expected
            if self.error is None and len(self.R['outputs']) != expected:
                self.error = RuntimeError('Incomplete output set: %d of %d stills' % (len(self.R['outputs']), expected))
                self.R['error'] = repr(self.error)
            ok = self.error is None
            self.R.update(status='complete' if ok else 'failed', pieEnded=(not self.level.is_in_play_in_editor()) if hasattr(self, 'level') else None,
                          elapsedSeconds=time.monotonic() - self.started)
            self.record('complete' if ok else 'failed')
            write_json(self.out / 'job-result.json', {'job': self.S['job'], 'ok': ok, 'exitCode': 0 if ok else 1, 'status': self.R['status'],
                                                     'error': self.R.get('error'), 'stills': len(self.R['outputs']), 'expectedStills': expected,
                                                     'outputs': [self.result_row(index, o) for index, o in enumerate(self.R['outputs'])],
                                                     'elapsedSeconds': self.R['elapsedSeconds']})
        finally:
            unreal.EditorPythonScripting.set_keep_python_script_alive(False)

    def tick(self, delta):
        if self.busy or self.done:
            return
        self.busy = True
        S = self.S
        try:
            if self.phase == 'finish_game':
                if not self.level.is_in_play_in_editor():
                    self.complete()
                elif time.monotonic() - self.finish_started > 30:
                    self.error = self.error or RuntimeError('PIE cleanup timeout')
                    self.R.setdefault('error', repr(self.error))
                    self.complete()
                return
            check(time.monotonic() < self.deadline, 'The job exceeded ' + self.deadline_reason)
            if self.phase == 'restart_pie':
                # "summon" gave no actor: end this play world, spawn the set's actors in the editor world, play again.
                if self.level.is_in_play_in_editor() or self.editor.get_game_world():
                    check(time.monotonic() - self.restart_started < 60, 'Play In Editor did not end for the restart')
                    self.restart_ticks = 0
                    return
                self.restart_ticks += 1
                if self.restart_ticks < 20:
                    return
                import cl_stage
                self.R['stageEditorSpawn'] = cl_stage.spawn_in_editor_world(S['sets'])
                self.game_seen = None
                self.pie_requested = time.monotonic()
                self.level.editor_request_begin_play()
                self.phase = 'wait_game'
                self.record('waiting for PIE again, set actors spawned in the editor world')
                return
            if self.phase == 'wait_game':
                self.game = self.editor.get_game_world()
                if not self.game:
                    check(time.monotonic() - self.pie_requested < 180, 'Play In Editor did not start')
                    return
                if self.game_seen is None:
                    self.game_seen = time.monotonic()
                check(time.monotonic() - self.game_seen < 60, 'The play world never offered %s with a sequence player, a player controller and a camera manager' % S['sequenceActor'])
                self.byname = {a.get_name(): a for a in unreal.GameplayStatics.get_all_actors_of_class(self.game, unreal.Actor)}
                seq_actor = self.byname.get(S['sequenceActor'])
                if not seq_actor or not seq_actor.sequence_player:
                    return
                # A view job may start on another sequence ("probeSequence") and switch before its first frame; every other job starts on its own.
                self.sequence_path = S.get('probeSequence') or S['sequence']
                sequence = unreal.load_asset(self.sequence_path)
                check(sequence, 'Sequence unavailable: ' + self.sequence_path)
                self.sequence_actor = seq_actor
                self.player = seq_actor.sequence_player
                self.player.stop()
                seq_actor.set_sequence(sequence)
                self.player = seq_actor.sequence_player
                if S.get('bindings'):
                    self.apply_bindings(sequence)
                self.player.play()
                self.pc = unreal.GameplayStatics.get_player_controller(self.game, 0)
                self.manager = unreal.GameplayStatics.get_player_camera_manager(self.game, 0)
                if not self.pc or not self.manager:
                    return
                check(self.player.is_playing(), 'Saved sequence did not play')
                rate = sequence.get_display_rate()
                self.fps = rate.numerator / rate.denominator
                self.first_frame = int(sequence.get_playback_start())
                self.end_frame = int(sequence.get_playback_end())
                self.loop_seconds = (self.end_frame - self.first_frame) / self.fps
                check(self.loop_seconds > 0, 'Sequence has no length')
                check(all(self.first_frame <= frame < self.end_frame for frame in S['frames']),
                      'Frames must lie in the sequence range %d to %d' % (self.first_frame, self.end_frame - 1))
                self.R['sequence'] = {'path': path(sequence), 'fps': self.fps, 'firstFrame': self.first_frame, 'endFrame': self.end_frame, 'seconds': self.loop_seconds}
                for view in S['views']:
                    check(S['cameraActors'][view] in self.byname, 'Camera actor not found: ' + S['cameraActors'][view])
                self.camera_actors = {view: self.byname[S['cameraActors'][view]] for view in S['views']}
                self.camera = self.camera_actors[S['views'][0]]
                if self.needs_stage and self.stage is None:
                    import cl_stage
                    try:
                        self.stage = cl_stage.Stage(self.game, self.pc, S['sets'], self.spawn_mode)
                        self.R['stageActors'] = self.stage.build()
                        self.R['stageSpawn'] = self.spawn_mode
                    except cl_stage.SpawnError as error:
                        check(self.spawn_mode == 'pie', str(error))
                        self.R['stageSpawnFallback'] = 'pie -> editor: ' + str(error)
                        self.stage = None
                        self.spawn_mode = 'editor'
                        self.player.stop()
                        self.level.editor_request_end_play()
                        self.restart_started = time.monotonic()
                        self.restart_ticks = 0
                        self.phase = 'restart_pie'
                        self.record('summon gave no actor: restarting PIE with the set actors spawned in the editor world')
                        return
                self.roles = {athlete['role']: self.bind(athlete) for athlete in S['athletes']}
                check(len(self.roles) == len(S['athletes']), 'Not every athlete was found')
                if S.get('pairStaging'):
                    self.apply_pair_staging()
                self.apply_pass(S['passes'][0])
                bound_rows = []
                self.R['runtimeBindings'] = []
                for binding in sequence.get_bindings():
                    bid = unreal.MovieSceneObjectBindingID()
                    bid.set_editor_property('Guid', binding.get_id())
                    bound = list(self.player.get_bound_objects(bid))
                    bound_rows.append((binding, bound))
                    self.R['runtimeBindings'].append({'id': binding.get_id().export_text(), 'name': str(binding.get_name()), 'bound': [path(x) for x in bound]})
                self.record('checking runtime sequence bindings')
                if S['requireBindings']:
                    for role, row in self.roles.items():
                        for kind in ('actor', 'body'):
                            matches = [binding for binding, bound in bound_rows if bound == [row[kind]]]
                            check(len(matches) == 1, 'Sequence binding unresolved or ambiguous: %s %s' % (role, kind))
                pawn = self.pc.get_controlled_pawn()
                if pawn:
                    pawn.set_actor_hidden_in_game(True)
                for name, value in S['consoleVariables'].items():
                    unreal.SystemLibrary.execute_console_command(self.game, name + ' ' + str(value), self.pc)
                if S['resetClockBeforeProbe']:
                    self.player.set_playback_position(frame_position(self.first_frame))
                    self.player.play()
                self.probe = seconds(self.player)
                self.probe_started = time.monotonic()
                self.phase = 'probe'
                self.record('athletes, camera and sequence bound')
                return
            if self.phase == 'probe':
                if time.monotonic() - self.probe_started < .45:
                    return
                if S['probePlayback']:
                    advance = (seconds(self.player) - self.probe) % self.loop_seconds
                    check(self.player.is_playing() and advance > .1, 'Sequence playback did not advance')
                    self.R['autoplayAdvanceSeconds'] = advance
                self.player.pause()
                self.phase = 'job'
                return
            if self.phase == 'job':
                if self.shot_index == len(self.shots):
                    self.finish()
                    return
                self.camera_name, self.frame = self.shots[self.shot_index]
                if self.sequence_path != S['sequence']:
                    self.switch_sequence()
                self.view = S['cameras'][self.camera_name]
                self.camera = self.camera_actors[self.camera_name]
                self.set_index = 0
                self.pass_index = 0
                self.frozen = None
                self.apply_pass(S['passes'][0])
                for row in self.roles.values():
                    for k in PARTS:
                        row[k].set_component_tick_enabled(True)
                self.player.set_playback_position(frame_position(self.frame))
                position = unreal.Vector(*self.view['position'])
                self.camera.set_actor_location(position, False, False)
                self.camera.set_actor_rotation(unreal.MathLibrary.find_look_at_rotation(position, unreal.Vector(*self.view['aim'])), False)
                self.camera.camera_component.field_of_view = S['cameraFov']
                if self.camera_name not in self.R.setdefault('cameraExposure', {}):
                    self.R['cameraExposure'][self.camera_name] = camera_exposure(self.camera, S['exposure'])
                    aspect = self.R['cameraExposure'][self.camera_name]['aspectRatio']
                    check(abs(aspect - S['width'] / S['height']) < .01, 'Camera aspect %.4f does not fit %dx%d' % (aspect, S['width'], S['height']))
                self.pc.set_view_target_with_blend(self.camera, blend_time=0.)
                self.hide_observer_pawns()
                self.ticks = 0
                self.stable = 0
                self.last_pose = None
                self.phase = 'freeze'
                return
            if self.phase == 'freeze':
                self.ticks += 1
                current = digest({role: {k: full_pose(row[k]) for k in PARTS} for role, row in self.roles.items()})
                self.stable = self.stable + 1 if current == self.last_pose else 0
                self.last_pose = current
                check(self.ticks < S['settleMaxTicks'], 'Sequence pose failed to settle within %d evaluation ticks' % S['settleMaxTicks'])
                if self.ticks < S['settleMinTicks'] or self.stable < S['settleStableTicks']:
                    return
                self.hide_observer_pawns()
                if 'sceneVisibility' not in self.R:
                    self.R['sceneVisibility'] = self.visibility_inventory()
                for row in self.roles.values():
                    for k in PARTS:
                        row[k].set_component_tick_enabled(False)
                self.evaluation_ticks = self.ticks
                self.stable_observations = self.stable
                self.begin_pass()
                return
            if self.phase == 'pass':
                self.begin_pass()
                return
            if self.phase == 'mrq':
                check(time.monotonic() - self.capture_started < S['stillTimeoutSeconds'] + 60, 'MRQ callback timeout')
                if self.mrq_result is None:
                    return
                check(self.mrq_result.get('runtimeVerified'), 'MRQ still failed: ' + str(self.mrq_result.get('error')))
                after = self.state(self.pass_spec)
                check(after == self.before, 'Athletes or camera changed during the still')
                if self.warming:
                    # a warm-up still: recorded, not counted; the same picture follows at the next size
                    self.R.setdefault('warmUps', []).append({'stem': self.stem, 'set': self.set_name, 'camera': self.camera_name,
                                                             'file': Path(self.mrq_result['output']['path']).name,
                                                             'elapsedSeconds': self.mrq_result.get('elapsedSeconds')})
                    self.warm_index += 1
                    self.record()
                    self.phase = 'pass'
                    return
                output = dict(self.mrq_result['output'])
                output.update({'frame': self.frame, 'pass': self.pass_spec['pass'], 'stem': self.stem, 'camera': self.camera_name, 'set': self.set_name,
                               'sequenceSeconds': seconds(self.player), 'sameFrozenGeometry': after == self.frozen})
                if S.get('view'):
                    output['view'] = S['view']
                self.R['outputs'].append(output)
                self.R['captures'].append({'frame': self.frame, 'pass': self.pass_spec['pass'], 'stem': self.stem, 'camera': self.camera_name,
                                           'set': self.set_name, 'stage': self.stage_state if self.stage is not None else None,
                                           'evaluationTicks': self.evaluation_ticks, 'stableFullPoseObservations': self.stable_observations,
                                           'colours': {group: self.pass_spec[group] for group in S['colorParameters']},
                                           'state': self.before, 'mrqReport': self.mrq_result,
                                           'materialReadback': [{'role': m['role'], 'slot': m['slot'], 'values': material(m['mid'], m['names'])} for m in self.materials]})
                self.record()
                self.pass_index += 1
                if self.pass_index == len(S['passes']):
                    self.pass_index = 0
                    self.set_index += 1
                if self.set_index < len(S['sets']):
                    self.phase = 'pass'
                else:
                    self.shot_index += 1
                    self.phase = 'job'
                return
        except Exception as error:
            try:
                self.finish(error)
            except Exception:
                # Never leave the editor alive without a job: give up at once.
                unreal.log_error('ClaudeLook: could not end the job cleanly: ' + traceback.format_exc())
                self.abandon(error)
        finally:
            self.busy = False

    def abandon(self, error):
        """Last resort when finish() itself fails: write the verdict if possible and let the editor quit."""
        self.done = True
        try:
            if self.handle is not None:
                unreal.unregister_slate_post_tick_callback(self.handle)
        except Exception:
            pass
        try:
            write_json(self.out / 'job-result.json', {'job': self.S['job'], 'ok': False, 'exitCode': 1, 'status': 'failed',
                                                     'error': repr(self.error or error), 'stills': len(self.R['outputs']),
                                                     'expectedStills': self.expected})
        except Exception:
            pass
        finally:
            unreal.EditorPythonScripting.set_keep_python_script_alive(False)


def run(job, spec):
    """Run one capture job. Call it from a job script started by run_job.ps1; it returns at once and works on editor ticks.

    spec is the job description, or a function that returns it (so that a bad parameter is
    reported in job-result.json like any other failure)."""
    out = require_job(job)
    capture = None
    try:
        if callable(spec):
            spec = spec()
        check(spec.get('job') == job, 'The job description is for the job "%s", not "%s"' % (spec.get('job'), job))
        capture = Capture(normalise(spec), out)
        ACTIVE.append(capture)
        capture.start()
    except Exception as error:
        unreal.log_error('ClaudeLook: ' + repr(error))
        failure = traceback.format_exc()
        try:
            if capture is not None:
                capture.finish(error)
            else:
                write_json(out / 'job-result.json', {'job': job, 'ok': False, 'exitCode': 1, 'status': 'failed',
                                                    'error': repr(error), 'traceback': failure, 'stills': 0})
        except Exception:
            unreal.log_error('ClaudeLook: could not end the job cleanly: ' + traceback.format_exc())
            if capture is not None:
                capture.abandon(error)
        finally:
            if capture is None:
                unreal.EditorPythonScripting.set_keep_python_script_alive(False)
    return capture
