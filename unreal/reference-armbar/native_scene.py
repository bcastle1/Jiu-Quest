"""Build a new paired armbar scene from imported parents and native retarget clips.

Only the armbar Scene namespace is saved. The studio, character and outfit donors
are existing assets. Both motion roles run on one LevelSequence clock.
"""
import sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import parent_metadata, timing


def path(value):
    return value.get_path_name() if value else None


def guid(binding):
    return binding.get_id().export_text()


def named(sequence, name):
    found = [b for b in sequence.get_bindings() if str(b.get_name()) == name]
    check(len(found) == 1, 'Missing unique binding ' + name)
    return found[0]


def section_values(section):
    """Compact native channel readback, excluding only object ownership paths."""
    channels = []
    for channel in section.get_all_channels():
        keys = []
        for key in channel.get_keys():
            time = key.get_time(unreal.MovieSceneTimeUnit.TICK_RESOLUTION)
            record = {'time': time.export_text(), 'value': key.get_value()}
            for name in ('interpolation_mode', 'tangent_mode', 'arrive_tangent', 'leave_tangent',
                         'tangent_weight_mode', 'arrive_tangent_weight', 'leave_tangent_weight'):
                getter = getattr(key, 'get_' + name, None)
                if getter:
                    record[name] = str(getter())
            keys.append(record)
        channels.append({'name': str(channel.channel_name), 'keys': keys,
                         'default': channel.get_default() if channel.has_default() else None})
    return {'channels': channels, 'start': section.get_start_frame_seconds() if section.has_start_frame() else None,
            'end': section.get_end_frame_seconds() if section.has_end_frame() else None,
            'active': section.is_active(), 'blend': section.get_blend_type().export_text()}


def execute(report, save):
    imported = read(EVIDENCE / 'import' / 'report.json')
    retargeted = read(EVIDENCE / 'retarget' / 'report.json')
    check(imported['status'].startswith('source_import_readback_complete'), 'Native import did not complete')
    check(retargeted['status'] == 'retarget_authored_pending_fresh_reload_and_contact_review', 'Retarget did not complete')
    move = imported['moves'][0]
    roles = {r['role']: r for r in retargeted['moves'][0]['roles']}
    duration = roles['Attacker']['outputTiming']['durationSeconds']
    check(roles['Attacker']['outputTiming'] == roles['Defender']['outputTiming'], 'Paired timing differs')
    frames = round(duration * 30)
    scene_dir = OUTPUT + '/Scene'
    map_path, sequence_path = scene_dir + '/PairedArmbar', scene_dir + '/LS_PairedArmbar'
    check(not unreal.EditorAssetLibrary.does_directory_exist(scene_dir), 'Preserve existing scene attempt')
    template = '/Game/CharacterControl/CharacterControlPreview_RuntimeBound'
    world = unreal.EditorLoadingAndSavingUtils.new_map_from_template(template, False)
    check(world and unreal.EditorLoadingAndSavingUtils.save_map(world, map_path), 'Cannot save new studio copy')
    world = unreal.EditorLoadingAndSavingUtils.load_map(map_path)
    editor = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    # The studio donor has one older athlete. Remove it only from the new map.
    removed = []
    for actor in list(editor.get_all_level_actors()):
        if isinstance(actor, unreal.LevelSequenceActor) or actor.get_components_by_class(unreal.SkeletalMeshComponent):
            removed.append(actor.get_name())
            check(editor.destroy_actor(actor), 'Cannot remove template performer/playback')
    report['removedTemplateActorsFromNewMapOnly'] = removed
    cls = unreal.EditorAssetLibrary.load_blueprint_class(PLAN['target']['renderBlueprint'])
    check(cls, 'Native character blueprint missing')
    actors, names = {}, {}
    for role in ('Attacker', 'Defender'):
        parent = next(p for p in move['parentMotion']['sourceParents'] if p['role'] == role)
        values = {c['name']: c['keys'][0]['value'] if c['keys'] else c['default'] for c in parent['channels']}
        actor = editor.spawn_actor_from_class(cls,
            unreal.Vector(*[values['Location.' + a] for a in 'XYZ']),
            unreal.Rotator(pitch=values['Rotation.Y'], yaw=values['Rotation.Z'], roll=values['Rotation.X']))
        check(actor, 'Cannot spawn ' + role)
        actor.set_actor_scale3d(unreal.Vector(*[values['Scale.' + a] for a in 'XYZ']))
        actor.set_actor_label('ReferenceArmbar_' + role)
        meshes = {c.get_name(): c for c in actor.get_components_by_class(unreal.SkeletalMeshComponent)}
        check(set(('Body', 'Face', 'SkeletalMesh')) <= set(meshes), 'Native character components changed')
        check(path(meshes['Body'].get_skinned_asset()) == PLAN['target']['bodyMesh'], 'Target body changed')
        check(meshes['SkeletalMesh'].leader_pose_component == meshes['Body'], 'Gi leader pose is missing')
        check(path(meshes['Face'].get_skinned_asset()) == PLAN['renderAppearance']['faceMesh'], 'Standard face changed')
        # Fit/color changes are applied transiently at capture, preserving Blueprint donors.
        for component in meshes.values():
            component.set_forced_lod(1)
        for lod in actor.get_components_by_class(unreal.LODSyncComponent):
            lod.forced_lod = 0
        actors[role], names[role] = actor, actor.get_name()
    cameras = {
        'side': {'position': [430, 0, 220], 'aim': [0, 0, 45]},
        'front': {'position': [0, 430, 220], 'aim': [0, 0, 45]},
    }
    camera_names = {}
    for view, config in cameras.items():
        camera = editor.spawn_actor_from_class(unreal.CameraActor, unreal.Vector(*config['position']), unreal.Rotator())
        camera.set_actor_label('ReferenceArmbar_Camera_' + view)
        camera.set_actor_rotation(unreal.MathLibrary.find_look_at_rotation(unreal.Vector(*config['position']), unreal.Vector(*config['aim'])), False)
        camera.camera_component.field_of_view = 45.0
        camera.camera_component.aspect_ratio = 16.0 / 9.0
        camera.camera_component.set_editor_property('constrain_aspect_ratio', True)
        camera_names[view] = camera.get_name()
    check(unreal.EditorLoadingAndSavingUtils.save_map(world, map_path), 'New actor save failed')
    source = unreal.load_asset(move['sourceSequence'])
    check(isinstance(source, unreal.LevelSequence), 'Imported paired sequence missing')
    sequence = unreal.EditorAssetLibrary.duplicate_asset(source.get_path_name(), sequence_path)
    check(isinstance(sequence, unreal.LevelSequence), 'Cannot duplicate paired parent sequence')
    old = {guid(b): b for b in sequence.get_bindings()}
    new_ids, binding_records = set(), []
    for role, actor in actors.items():
        parent = named(sequence, 'JQ_' + role)
        original = named(source, 'JQ_' + role)
        tracks = list(parent.get_tracks())
        check(len(tracks) == 1 and isinstance(tracks[0], unreal.MovieScene3DTransformTrack), 'Expected one paired parent transform')
        check([section_values(s) for s in tracks[0].get_sections()] == [section_values(s) for s in original.get_tracks()[0].get_sections()], 'Duplicate changed parent keys')
        before = [section_values(s) for s in tracks[0].get_sections()]
        new_parent = sequence.add_possessable(actor)
        check(not list(new_parent.get_tracks()), 'New actor binding not empty')
        unreal.MovieSceneBindingExtensions.move_binding_contents(parent, new_parent)
        check(list(new_parent.get_tracks()) == tracks and not list(parent.get_tracks()), 'Exact native parent track was not moved')
        check([section_values(s) for s in tracks[0].get_sections()] == before, 'Moving parent changed channel values')
        body = next(c for c in actor.get_components_by_class(unreal.SkeletalMeshComponent) if c.get_name() == 'Body')
        body_binding = sequence.add_possessable(body)
        check(guid(body_binding.get_parent()) == guid(new_parent), 'Body is not bound below its actor')
        clip = unreal.load_asset(roles[role]['outputAnimation'])
        check(isinstance(clip, unreal.AnimSequence) and timing(clip) == roles[role]['outputTiming'], 'Fresh animation timing changed')
        check(clip.get_editor_property('skeleton') == body.get_skinned_asset().get_editor_property('skeleton'), 'Body/clip skeleton differs')
        track = body_binding.add_track(unreal.MovieSceneSkeletalAnimationTrack)
        section = track.add_section()
        section.set_start_frame(0)
        section.set_end_frame(frames)
        params = section.get_editor_property('params')
        params.animation, params.force_custom_mode = clip, True
        for key in ('start_frame_offset', 'end_frame_offset', 'first_loop_start_frame_offset'):
            setattr(params, key, unreal.FrameNumber(value=0))
        check(unreal.MovieSceneTimeWarpExtensions.to_fixed_play_rate(params.play_rate) == 1.0, 'Nonunit default clip rate')
        section.set_editor_property('params', params)
        new_ids.update((guid(new_parent), guid(body_binding)))
        binding_records.append({'role': role, 'actor': actor.get_name(), 'binding': guid(new_parent),
                                'bodyBinding': guid(body_binding), 'animation': clip.get_path_name()})
    def depth(binding):
        count, parent = 0, binding.get_parent()
        while parent.is_valid():
            count, parent = count + 1, parent.get_parent()
            check(count < 100, 'Binding hierarchy cycle')
        return count
    for key in sorted(old, key=lambda k: depth(old[k]), reverse=True):
        old[key].remove()
    check({guid(b) for b in sequence.get_bindings()} == new_ids, 'Ghost source bindings remain')
    sequence.set_playback_start(0)
    sequence.set_playback_end(frames)
    check(sequence.get_display_rate().numerator == 30 and sequence.get_display_rate().denominator == 1, 'Native sequence rate changed')
    playback = editor.spawn_actor_from_class(unreal.LevelSequenceActor, unreal.Vector(), unreal.Rotator())
    playback.set_actor_label('ReferenceArmbar_Playback')
    playback.set_sequence(sequence)
    settings = playback.playback_settings
    settings.auto_play, settings.disable_camera_cuts = False, True
    settings.loop_count = unreal.MovieSceneSequenceLoopCount(0)
    settings.hide_player, settings.hide_hud = True, True
    playback.set_editor_property('playback_settings', settings)
    check(unreal.EditorAssetLibrary.save_loaded_asset(sequence, False), 'Cannot save new paired sequence')
    check(unreal.EditorLoadingAndSavingUtils.save_map(world, map_path), 'Cannot save new paired map')
    report.update(status='paired_scene_saved_pending_native_visual_review', map=map_path, sequence=sequence_path,
        sequenceActor=playback.get_name(), actorNames=names, bindings=binding_records, cameras=cameras,
        cameraActors=camera_names, frames=frames, fps=30, durationSeconds=duration, cameraFov=45.0,
        createdAssets=[map_path, sequence_path], inheritedParentTracksPreserved=True,
        bothActorsOneClock=True, parentMotionAppliedOnce=True,
        appearance=PLAN['renderAppearance'], sourceIsDraft=True)


if __name__ == '__main__':
    run_stage('scene', execute)
