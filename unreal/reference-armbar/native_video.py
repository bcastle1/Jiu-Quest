"""Continuous native MRQ rendering in the existing PIE world, without source saves.

Reuses character, runtime binding, shader warm-up and material setup from the
bounded still workflow. Only a transient duplicate of the paired sequence gains
a camera cut. MRQ then owns the shared sequence clock and renders every frame
with one warm-up per view, while both bodies continue evaluating normally.
"""
from pathlib import Path
import hashlib
import json
import math
import os
import struct
import sys
import time
import traceback
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import unreal
import native_capture
runtime = native_capture.runtime
BaseCapture = runtime.Capture
REQUEST = None


class ContinuousCapture(BaseCapture):
    def __init__(self, spec, out):
        runtime.check(REQUEST['mode'] == 'continuous', 'Continuous request required')
        self.sync_output_frame = 'renderEvaluationMode' in REQUEST
        if self.sync_output_frame:
            runtime.check(REQUEST['renderEvaluationMode'] == 'sync-output-frame', 'Unsupported render evaluation mode')
        frames = spec['frames']
        runtime.check(frames == list(range(frames[0], frames[-1] + 1)), 'Continuous frames must be consecutive')
        spec['cameras'] = REQUEST['cameras']
        native_capture.apply_render_options(REQUEST, spec)
        super().__init__(spec, out)
        self.view_index = 0
        self.video_pipeline = None
        self.video_result = None
        self.video_samples = {}
        self.sync_evidence = {}
        self.deadline = self.started + max(1200, len(frames) * len(spec['views']) * 30)
        self.deadline_reason = 'the bounded continuous render duration'
        self.R.update(renderMethod='continuous MoviePipeline in actual PIE world; one shared paired sequence clock',
            warmUpPerViewOnly=True, spatialSamples=spec['spatialSamples'], temporalSamples=1,
            assetSaves=False, pixelsEdited=False, completeOriginalTimeline=REQUEST['completeOriginalTimeline'],
            motionSamples=[], continuousViews=[], synchronousEvaluations=[],
            renderEvaluationMode=REQUEST.get('renderEvaluationMode', 'pipeline'),
            renderedTimingAccepted=False)

    def verify_bindings(self):
        bound = []
        self.player = self.sequence_actor.sequence_player
        for binding in self.render_sequence.get_bindings():
            bid = unreal.MovieSceneObjectBindingID()
            bid.set_editor_property('Guid', binding.get_id())
            bound.append((binding.get_id().export_text(), list(self.player.get_bound_objects(bid))))
        for role, row in self.roles.items():
            for part in ('actor', 'body'):
                runtime.check(sum(objects == [row[part]] for _, objects in bound) == 1,
                    'Continuous binding missing or ambiguous: ' + role + ' ' + part)
        runtime.check(sum(objects == [self.camera] for _, objects in bound) == 1, 'Continuous camera not exactly bound')
        return [{'id': identifier, 'bound': [runtime.path(o) for o in objects]} for identifier, objects in bound]

    def begin_video(self):
        if 'shadowProfile' in REQUEST:
            values = {name: unreal.SystemLibrary.get_console_variable_int_value(name)
                      for name in native_capture.NATIVE_SHADOW_VARIABLES}
            runtime.check(values == native_capture.NATIVE_SHADOW_VARIABLES, 'Requested native shadow profile was not applied')
            self.R['shadowProfileReadback'] = values
        self.camera_name = self.S['views'][self.view_index]
        self.camera = self.camera_actors[self.camera_name]
        self.view = self.S['cameras'][self.camera_name]
        position = unreal.Vector(*self.view['position'])
        self.camera.set_actor_location(position, False, False)
        self.camera.set_actor_rotation(unreal.MathLibrary.find_look_at_rotation(position, unreal.Vector(*self.view['aim'])), False)
        self.camera.camera_component.field_of_view = self.S['cameraFov']
        runtime.camera_exposure(self.camera, self.S['exposure'])
        self.pc.set_view_target_with_blend(self.camera, blend_time=0.0)
        self.hide_observer_pawns()
        self.apply_pass(self.S['passes'][0])
        for row in self.roles.values():
            for part in runtime.PARTS:
                row[part].set_component_tick_enabled(True)
        self.player.stop()
        original = unreal.load_asset(self.S['sequence'])
        # UE5.8.4's header says a null Outer uses TransientPackage, but its
        # implementation passes Outer directly to FObjectDuplicationParameters.
        # Null consequently causes a native fatal "Object is not packaged".
        # Supply the existing transient package explicitly; never save this copy.
        transient_package = unreal.find_package('/Engine/Transient')
        runtime.check(transient_package is not None and transient_package.get_path_name() == '/Engine/Transient',
            'The native transient package is unavailable')
        self.R['sequenceDuplication'] = {'source': original.get_path_name(),
            'outer': transient_package.get_path_name(), 'assetSaved': False}
        self.record('duplicating paired sequence in explicit transient package')
        self.render_sequence = unreal.MoviePipelineLibrary.duplicate_sequence(transient_package, original)
        runtime.check(isinstance(self.render_sequence, unreal.LevelSequence) and self.render_sequence != original,
            'Could not create transient paired sequence duplicate')
        runtime.check(self.render_sequence.get_path_name().startswith('/Engine/Transient.'), 'Render duplicate is not transient')
        runtime.check(self.render_sequence.get_outer() == transient_package, 'Render duplicate has the wrong outer')
        self.R['sequenceDuplication']['result'] = self.render_sequence.get_path_name()
        self.R['sequenceEvaluationType'] = str(unreal.MovieSceneSequenceExtensions.get_evaluation_type(self.render_sequence))
        self.record('paired sequence duplicated without saving')
        runtime.check(not list(self.render_sequence.get_tracks()), 'Unexpected original master tracks')
        # MRQ's first-frame motion-blur warm-up visits the preceding timeline
        # frame. The authored animation sections begin at zero, so their normal
        # empty-space evaluation restores the reference pose there. Epic's track
        # option evaluates the FIRST valid animation pose before a section starts
        # (MovieSceneTrack.h), without shifting keys, offsets, or output frames.
        warmup_tracks = []
        for binding in self.render_sequence.get_bindings():
            for track in binding.get_tracks():
                if not isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                    continue
                sections_before = [(s.get_start_frame(), s.get_end_frame(), s.get_editor_property('params').export_text())
                                   for s in track.get_sections()]
                options = track.get_editor_property('eval_options')
                # bCanEvaluateNearestSection is not exposed to the Python
                # wrapper. The editable option below is; verify its readback.
                options.set_editor_property('eval_nearest_section', True)
                track.set_editor_property('eval_options', options)
                runtime.check(track.get_editor_property('eval_options').get_editor_property('eval_nearest_section'),
                    'Animation warm-up pose clamp was not retained')
                sections_after = [(s.get_start_frame(), s.get_end_frame(), s.get_editor_property('params').export_text())
                                  for s in track.get_sections()]
                runtime.check(sections_before == sections_after, 'Warm-up clamp changed authored animation timing')
                warmup_tracks.append({'binding': binding.get_id().export_text(), 'evaluateNearestSection': True,
                                      'sectionTimingUnchanged': True})
        runtime.check(len(warmup_tracks) == len(self.roles), 'Expected one warm-up animation track per body')
        self.R['firstPoseWarmup'] = {'method': 'hold nearest valid skeletal animation pose outside section',
            'appliesTo': 'unsaved transient sequence only', 'tracks': warmup_tracks}
        self.R['poseObservationClock'] = 'Slate observations retain actual sequenceSeconds; pipelineFrame is the MRQ output label, not an assertion that the sampled pose has that timestamp.'
        settings = self.sequence_actor.playback_settings
        settings.auto_play, settings.disable_camera_cuts = False, False
        self.sequence_actor.set_editor_property('playback_settings', settings)
        self.sequence_actor.set_sequence(self.render_sequence)
        self.player = self.sequence_actor.sequence_player
        self.apply_bindings(self.render_sequence)
        camera_binding = self.render_sequence.add_possessable(self.camera)
        cut_track = self.render_sequence.add_track(unreal.MovieSceneCameraCutTrack)
        cut = cut_track.add_section()
        # One unchanged paired timeline; a camera cut covers the requested contiguous window.
        first, end = self.S['frames'][0], self.S['frames'][-1] + 1
        cut.set_start_frame(first)
        cut.set_end_frame(end)
        camera_id = unreal.MovieSceneObjectBindingID()
        camera_id.set_editor_property('Guid', camera_binding.get_id())
        cut.set_editor_property('CameraBindingID', camera_id)
        self.player.set_playback_position(runtime.frame_position(first))
        self.binding_proof = self.verify_bindings()
        self.R.setdefault('continuousMaterialReadback', []).append({
            'camera': self.camera_name,
            'slots': [{'role': m['role'], 'slot': m['slot'], 'values': runtime.material(m['mid'], m['names'])}
                      for m in self.materials]})
        self.queue = unreal.MoviePipelineQueue()
        self.job = self.queue.allocate_new_job(unreal.MoviePipelineExecutorJob)
        self.job.sequence = unreal.SoftObjectPath(self.render_sequence.get_path_name())
        self.job.job_name = self.S['job'] + '-' + self.camera_name
        config = self.job.get_configuration()
        output = config.find_or_add_setting_by_class(unreal.MoviePipelineOutputSetting)
        output.output_directory = unreal.DirectoryPath(str(self.out))
        self.prefix = 'armbar-' + REQUEST['performer'] + '-' + self.camera_name
        output.file_name_format = self.prefix + '-{frame_number}'
        output.zero_pad_frame_numbers = 4
        output.output_resolution = unreal.IntPoint(self.S['width'], self.S['height'])
        output.use_custom_playback_range = True
        output.custom_start_frame, output.custom_end_frame = first, end
        output.handle_frame_count, output.output_frame_step = 0, 1
        output.override_existing_output = False
        output.flush_disk_writes_per_shot = True
        output.auto_version = False
        aa = config.find_or_add_setting_by_class(unreal.MoviePipelineAntiAliasingSetting)
        aa.spatial_sample_count, aa.temporal_sample_count = self.S['spatialSamples'], 1
        aa.override_anti_aliasing = True
        aa.anti_aliasing_method = unreal.AntiAliasingMethod.AAM_NONE
        aa.engine_warm_up_count, aa.render_warm_up_count = 32, 32
        aa.use_camera_cut_for_warm_up = False
        aa.render_warm_up_frames = True
        render = config.find_or_add_setting_by_class(unreal.MoviePipelineDeferredPassBase)
        render.disable_multisample_effects = True
        render.accumulator_includes_alpha = False
        png = config.find_or_add_setting_by_class(unreal.MoviePipelineImageSequenceOutput_PNG)
        png.write_alpha = False
        self.video_pipeline = unreal.MoviePipeline(outer=self.game)
        self.video_pipeline.on_movie_pipeline_work_finished_delegate.add_callable_unique(self.video_finished)
        self.video_result, self.video_samples, self.sync_evidence = None, {}, {}
        self.phase = 'continuous_render'
        self.video_started = time.monotonic()
        self.R['activeContinuousView'] = self.camera_name
        self.R['transientRenderSequence'] = self.render_sequence.get_path_name()
        self.record('continuous MRQ ' + self.camera_name)
        self.video_pipeline.initialize(self.job)
        self.R['continuousPipelineInitialized'] = True
        # The engine reuses the existing matching SequenceActor, retaining its overrides.
        self.binding_proof_after_mrq = self.verify_bindings()

    def observe_video(self):
        runtime.check(time.monotonic() < self.deadline, 'Continuous render timeout')
        segment = unreal.MoviePipelineLibrary.get_current_segment_state(self.video_pipeline)
        if segment != unreal.MovieRenderShotState.RENDERING:
            return
        frame = unreal.MoviePipelineLibrary.get_root_frame_number(self.video_pipeline).value
        if frame not in self.S['frames']:
            return
        if self.sync_output_frame:
            # Native source confirms SetPlaybackPosition outside the tick
            # manager flushes the entity runner synchronously. The skeletal
            # animation system refreshes an already-ticked pose and followers.
            # Evaluate the SAME requested output frame, never an offset frame.
            # Pixel comparisons against frozen references must still validate
            # this ordering; readback time alone cannot accept the render.
            before = runtime.seconds(self.player)
            expected = frame / self.fps
            self.player.set_playback_position(runtime.frame_position(frame))
            after = runtime.seconds(self.player)
            runtime.check(abs(after - expected) < 1e-7, 'Synchronous sequence frame readback differs from output frame')
            proof = self.sync_evidence.setdefault(frame, {'camera': self.camera_name,
                'pipelineFrame': frame, 'requestedSequenceFrame': frame,
                'firstBeforeSeconds': before, 'flushCount': 0})
            proof.update(lastBeforeSeconds=before, afterSeconds=after)
            proof['flushCount'] += 1
        elif frame % 15 and frame not in (self.S['frames'][0], self.S['frames'][-1]):
            return
        if frame in self.video_samples and not self.sync_output_frame:
            return
        self.verify_bindings()
        row = {'camera': self.camera_name, 'pipelineFrame': frame,
            'sequenceSeconds': runtime.seconds(self.player), 'roles': {}}
        for role, parts in self.roles.items():
            runtime.check(parts['outfit'].leader_pose_component == parts['body'], 'Continuous gi leader detached')
            runtime.check(all(parts[p].is_component_tick_enabled() for p in runtime.PARTS), 'A body/face/gi was frozen')
            joints = {name: runtime.vec(parts['body'].get_socket_location(name)) for name in runtime.JOINTS
                if parts['body'].get_bone_index(name) >= 0}
            row['roles'][role] = {'actorTransform': parts['actor'].get_actor_transform().export_text(),
                'bodyWorldTransform': parts['body'].get_world_transform().export_text(), 'worldJoints': joints}
        self.video_samples[frame] = row
        self.R['continuousProgress'] = {'view': self.camera_name, 'lastObservedFrame': frame,
            'secondsElapsed': time.monotonic() - self.video_started}
        self.record()

    def video_finished(self, result):
        self.video_result = result

    def collect_video(self):
        runtime.check(bool(self.video_result.success), 'Continuous MoviePipeline reported failure')
        runtime.check(not self.error, 'Continuous runtime check failed: ' + str(self.error))
        paths = []
        for shot in self.video_result.shot_data:
            for _, data in shot.render_pass_data.items():
                paths.extend(Path(p).resolve() for p in data.file_paths)
        expected = {self.prefix + '-%04d.png' % f: f for f in self.S['frames']}
        runtime.check(len(paths) == len(expected) and {p.name for p in paths} == set(expected),
            'Continuous output does not contain exactly the requested original frame numbers')
        for path in sorted(paths, key=lambda p: expected[p.name]):
            runtime.check(path.parent == self.out.resolve(), 'Frame escaped output folder')
            raw = path.read_bytes()
            runtime.check(raw[:8] == b'\x89PNG\r\n\x1a\n', 'Native frame is not PNG')
            width, height, depth, color, *_ = struct.unpack('>IIBBBBB', raw[16:29])
            runtime.check((width, height) == (self.S['width'], self.S['height']) and depth == 8 and color in (2, 6), 'Native output dimensions differ')
            frame = expected[path.name]
            self.R['outputs'].append({'path': str(path), 'frame': frame, 'camera': self.camera_name,
                'pass': 'fixed', 'set': 'current', 'width': width, 'height': height, 'bytes': len(raw),
                'sha256': hashlib.sha256(raw).hexdigest(), 'sequenceSeconds': frame / self.fps,
                'nominalOriginalFrameTime': True, 'continuousNativeRender': True})
        samples = [self.video_samples[f] for f in sorted(self.video_samples)]
        if len(self.S['frames']) > 30:
            runtime.check(len(samples) >= 2, 'No evidence of native continuous sequence advancement')
            for role in self.roles:
                poses = {json.dumps(s['roles'][role]['worldJoints'], sort_keys=True) for s in samples}
                runtime.check(len(poses) > 1, 'Continuous output has no observed body motion for ' + role)
        self.R['motionSamples'].extend(samples)
        self.R['synchronousEvaluations'].extend(self.sync_evidence[f] for f in sorted(self.sync_evidence))
        self.R['continuousViews'].append({'camera': self.camera_name, 'frames': len(paths),
            'bindingProofBefore': self.binding_proof, 'bindingProofAfterInitialization': self.binding_proof_after_mrq,
            'elapsedSeconds': time.monotonic() - self.video_started, 'sampledPoseCount': len(samples)})
        self.record('continuous view written ' + self.camera_name)
        self.view_index += 1
        self.phase = 'job'

    def tick(self, delta):
        if self.done or self.busy:
            return
        if self.phase not in ('job', 'continuous_render'):
            return super().tick(delta)
        self.busy = True
        try:
            if self.phase == 'job':
                if self.view_index == len(self.S['views']):
                    self.finish()
                else:
                    self.begin_video()
            elif self.video_result is not None:
                self.collect_video()
            else:
                self.observe_video()
        except Exception as error:
            self.error = self.error or error
            self.R.update(error=repr(error), traceback=traceback.format_exc())
            self.record('continuous render failed')
            if self.video_pipeline is not None and self.video_result is None:
                self.video_pipeline.request_shutdown(True)
            else:
                self.finish(error)
        finally:
            self.busy = False


if __name__ == '__main__':
    REQUEST = native_capture.read(os.environ['JQ_ARMBAR_CAPTURE_REQUEST'])
    runtime.Capture = ContinuousCapture
    native_capture.main()
