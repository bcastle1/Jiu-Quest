"""New map/sequence for corrected clips, preserving the original paired parent tracks."""
from pathlib import Path
import copy
import os
import re
import sys
import traceback
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import timing


def main():
    tag = os.environ.get('JQ_ARMBAR_FIX_VERSION', 'f2')
    check(re.fullmatch(r'f[0-9A-Za-z]+', tag), 'Unsafe correction version')
    evidence = EVIDENCE / ('retarget-fix-' + tag)
    out = evidence / 'scene'
    check(evidence.is_dir() and not out.exists(), 'New scene evidence required')
    out.mkdir()
    folder = OUTPUT + '/SceneFix/' + tag
    report = {'status': 'starting', 'createdAssets': [], 'contactValidated': False, 'renderValidated': False}
    before = None
    try:
        check(os.environ.get('JQ_ARMBAR_RUN') == '1', 'Stage activation absent')
        check(Path(unreal.Paths.project_dir()).resolve() == ROOT, 'Wrong native project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Starting content dirty')
        check(not unreal.EditorAssetLibrary.does_directory_exist(folder), 'Preserve existing corrected scene')
        before = snapshot()
        base = read(EVIDENCE / 'scene' / 'report.json')
        fixed = read(evidence / 'report.json')
        corrected_plan = read(evidence / 'plan.json')
        check(base['status'] == 'paired_scene_saved_pending_native_visual_review', 'Base scene incomplete')
        check(fixed['status'] == 'retarget_authored_pending_fresh_reload_and_contact_review', 'Retarget correction incomplete')
        clips = {r['role']: unreal.load_asset(r['outputAnimation']) for r in fixed['moves'][0]['roles']}
        map_path, sequence_path = folder + '/PairedArmbar', folder + '/LS_PairedArmbar'
        world = unreal.EditorLoadingAndSavingUtils.new_map_from_template(base['map'], False)
        check(world and unreal.EditorLoadingAndSavingUtils.save_map(world, map_path), 'New corrected studio copy failed')
        world = unreal.EditorLoadingAndSavingUtils.load_map(map_path)
        editor = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        actors = {a.get_name(): a for a in editor.get_all_level_actors()}
        check(set(base['actorNames'].values()) <= set(actors), 'Copied scene actor identities changed')
        cameras = copy.deepcopy(base['cameras'])
        for view, config in corrected_plan.get('inspectionCameras', {}).items():
            check(view in base['cameraActors'] and set(config) == {'position','aim'}, 'Unknown inspection camera override')
            camera = actors[base['cameraActors'][view]]
            check(isinstance(camera, unreal.CameraActor), 'Inspection camera actor missing')
            location, aim = unreal.Vector(*config['position']), unreal.Vector(*config['aim'])
            camera.set_actor_location(location, False, False)
            camera.set_actor_rotation(unreal.MathLibrary.find_look_at_rotation(location, aim), False)
            cameras[view] = copy.deepcopy(config)
        sequence = unreal.EditorAssetLibrary.duplicate_asset(base['sequence'], sequence_path)
        check(isinstance(sequence, unreal.LevelSequence), 'Paired sequence duplicate failed')
        bindings = {b.get_id().export_text(): b for b in sequence.get_bindings()}
        records = copy.deepcopy(base['bindings'])
        for record in records:
            binding = bindings[record['bodyBinding']]
            tracks = list(binding.get_tracks())
            check(len(tracks) == 1 and isinstance(tracks[0], unreal.MovieSceneSkeletalAnimationTrack), 'Unexpected Body animation layout')
            sections = list(tracks[0].get_sections())
            check(len(sections) == 1, 'Expected one continuous Body section')
            params = sections[0].get_editor_property('params')
            old_clip = params.animation
            clip = clips[record['role']]
            check(timing(old_clip) == timing(clip), 'Correction changed paired timing')
            params.animation = clip
            sections[0].set_editor_property('params', params)
            record['animation'] = clip.get_path_name()
        playback = actors[base['sequenceActor']]
        check(isinstance(playback, unreal.LevelSequenceActor), 'Copied playback actor missing')
        playback.set_sequence(sequence)
        check(unreal.EditorAssetLibrary.save_loaded_asset(sequence, False), 'Cannot save corrected paired sequence')
        check(unreal.EditorLoadingAndSavingUtils.save_map(world, map_path), 'Cannot save corrected paired map')
        report = {**copy.deepcopy(base), 'status':'paired_scene_saved_pending_native_visual_review',
            'map': map_path, 'sequence': sequence_path, 'bindings': records,
            'createdAssets': [map_path,sequence_path], 'baseScene': base['map'],
            'cameras': cameras, 'appearance': corrected_plan['renderAppearance'],
            'retargetCorrection': tag, 'nativeParentTracksUnchanged': True,
            'sourceIsDraft': True, 'contactValidated': False, 'renderValidated': False}
    except Exception as error:
        report.update(status='failed_preserve_correction_outputs', error=repr(error),traceback=traceback.format_exc())
        unreal.log_error(str(error))
    finally:
        if before is not None:
            after = snapshot()
            report['changedProtectedFiles'] = [p for p,h in before.items() if after.get(p) != h]
            report['unexpectedNewFiles'] = [p for p in after if p not in before and not p.startswith('Content/' + folder[6:] + '/')]
            if report['changedProtectedFiles'] or report['unexpectedNewFiles']:
                report['status'] = 'failed_preservation'
        write(out / 'report.json', report)
        unreal.log('ARMBAR_SCENE_FIX=' + report['status'])
        unreal.SystemLibrary.quit_editor()


if __name__ == '__main__':
    main()
