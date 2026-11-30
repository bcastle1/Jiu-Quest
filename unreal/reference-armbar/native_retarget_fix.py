"""New retarget experiment: preserve source pelvis/contact goals and limb bend planes.

Uses the existing imported source. No earlier clip, rig, retargeter or donor is
changed. Reports numerical residuals before any visual acceptance.
"""
from pathlib import Path
import copy
import math
import os
import re
import sys
import traceback
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import *


def op_index(controller, name):
    index = controller.get_index_of_op_by_name(name)
    check(index >= 0, 'Missing op: ' + name)
    return index


def elbow_angle(source, target, side):
    def pole(points):
        shoulder, elbow, wrist = [points[bone + '_' + side] for bone in ('upperarm', 'lowerarm', 'hand')]
        axis = [wrist[i] - shoulder[i] for i in range(3)]
        length = math.sqrt(sum(x*x for x in axis))
        if length < 1e-5:
            return None
        axis = [x/length for x in axis]
        arm = [elbow[i] - shoulder[i] for i in range(3)]
        along = sum(a*b for a,b in zip(arm,axis))
        bend = [arm[i] - along*axis[i] for i in range(3)]
        length = math.sqrt(sum(x*x for x in bend))
        return [x/length for x in bend] if length > .1 else None
    a,b = pole(source),pole(target)
    return math.degrees(math.acos(max(-1.,min(1.,sum(x*y for x,y in zip(a,b)))))) if a and b else None


def main():
    tag = os.environ.get('JQ_ARMBAR_FIX_VERSION', 'f2')
    check(re.fullmatch(r'f[0-9A-Za-z]+', tag), 'Unsafe correction version')
    folder, evidence = OUTPUT + '/RetargetFix/' + tag, EVIDENCE / ('retarget-fix-' + tag)
    check(not evidence.exists(), 'Preserve previous correction evidence')
    evidence.mkdir()
    report = {'status': 'starting', 'createdAssets': [], 'moves': [], 'contactValidated': False,
        'renderValidated': False, 'experiment': tag, 'sourceImportReused': True,
        'basePlan': str(PLAN_PATH), 'evidenceRoot': str(evidence), 'correctionNamespace': folder}
    before = None
    try:
        check(os.environ.get('JQ_ARMBAR_RUN') == '1', 'Stage activation absent')
        check(Path(unreal.Paths.project_dir()).resolve() == ROOT, 'Wrong native project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Starting content dirty')
        check(not unreal.EditorAssetLibrary.does_directory_exist(folder), 'Fresh native correction namespace required')
        before = snapshot()
        old = read(EVIDENCE / 'retarget' / 'report.json')
        diagnostic = read(EVIDENCE / 'pose-comparison-v1.json')
        check(diagnostic['status'] == 'read_only_pose_comparison_complete', 'Source/target diagnostic incomplete')
        target = load_exact(PLAN['target']['bodyMesh'], unreal.SkeletalMesh)
        move = {'moveId': PLAN['moveId'], 'parentMotion': old['moves'][0]['parentMotion'], 'roles': []}
        report['moves'].append(move)
        for original in old['moves'][0]['roles']:
            role = original['role']
            mesh = load_exact(original['sourceMesh'], unreal.SkeletalMesh)
            clip = load_exact(original['sourceAnimation'], unreal.AnimSequence)
            new_path = folder + '/RTG_' + role
            asset = unreal.EditorAssetLibrary.duplicate_asset(original['retargeter'], new_path)
            check(isinstance(asset, unreal.IKRetargeter), 'Cannot duplicate retargeter')
            report['createdAssets'].append(asset.get_path_name())
            c = unreal.IKRetargeterController.get_controller(asset)
            pelvis = c.get_op_controller(op_index(c, 'Pelvis Motion'))
            settings = pelvis.get_settings()
            settings.set_editor_property('blend_to_source_translation', 1.0)
            settings.set_editor_property('affect_ik_horizontal', 1.0)
            settings.set_editor_property('affect_ik_vertical', 1.0)
            pelvis.set_settings(settings)
            # Root output artifact is constant and was measured at three real native
            # samples. Remove it on the animation root, not on the scene actors.
            measured = next(r for r in diagnostic['roles'] if r['role'] == role)
            offsets = [row['target']['root']['component']['positionCm'] for row in measured['frames']]
            check(max(math.dist(offsets[0], value) for value in offsets) < .01, 'Root artifact is not constant')
            root_op = c.get_op_controller(op_index(c, 'Root Motion'))
            root_settings = root_op.get_settings()
            offset = root_settings.get_editor_property('global_offset')
            offset.translation = unreal.Vector(*[-x for x in offsets[0]])
            root_settings.set_editor_property('global_offset', offset)
            root_op.set_settings(root_settings)
            # Align the target arm rest directions to the source T pose before
            # solving. Native body bone lengths and skeletal mesh remain unchanged.
            c.auto_align_bones(['upperarm_l', 'lowerarm_l', 'upperarm_r', 'lowerarm_r'],
                unreal.RetargetAutoAlignMethod.CHAIN_TO_CHAIN, unreal.RetargetSourceOrTarget.TARGET)
            blend_index = c.add_retarget_op('/Script/IKRig.IKRetargetBlendToSourceOp')
            check(blend_index >= 0, 'Installed BlendToSource op unavailable')
            blend_name = str(c.get_op_name(blend_index))
            check(c.set_parent_op_by_name(blend_name, 'Run IK Rig'), 'Cannot parent source-contact goal modifier')
            blend_index = op_index(c, blend_name)
            c.run_op_initial_setup(blend_index)
            blend = c.get_op_controller(blend_index)
            blend_settings = blend.get_settings()
            chains = list(blend_settings.get_editor_property('chains'))
            check({str(v.get_editor_property('target_chain_name')) for v in chains} == {'LeftArm','RightArm','LeftLeg','RightLeg'}, 'Unexpected contact chains')
            for chain in chains:
                chain.set_editor_property('blend_to_source', 1.0)
                chain.set_editor_property('translation_alpha', 1.0)
                chain.set_editor_property('rotation_alpha', 0.0)
                chain.set_editor_property('apply_pelvis_offset', 0.0)
            blend_settings.set_editor_property('chains', chains)
            blend.set_settings(blend_settings)
            pole_index = c.add_retarget_op('/Script/IKRig.IKRetargetAlignPoleVectorOp')
            check(pole_index >= 0, 'Installed pole-alignment op unavailable')
            pole_name = str(c.get_op_name(pole_index))
            c.run_op_initial_setup(pole_index)
            pole = c.get_op_controller(op_index(c, pole_name))
            pole_settings = pole.get_settings()
            chains = list(pole_settings.get_editor_property('chains_to_align'))
            check({'LeftArm','RightArm'} <= {str(v.get_editor_property('target_chain_name')) for v in chains}, 'Arm pole chains missing')
            for chain in chains:
                enabled = str(chain.get_editor_property('target_chain_name')) in ('LeftArm','RightArm')
                chain.set_editor_property('enabled', enabled)
                chain.set_editor_property('align_alpha', 1.0)
                chain.set_editor_property('maintain_offset', False)
            pole_settings.set_editor_property('chains_to_align', chains)
            pole.set_settings(pole_settings)
            check(unreal.EditorAssetLibrary.save_loaded_asset(asset, False), 'Cannot save fresh corrected retargeter')
            inputs = unreal.IKRetargetBatchOperationInputs()
            for key, value in {'assets_to_retarget': [unreal.EditorAssetLibrary.find_asset_data(clip.get_path_name())],
                'source_mesh': mesh, 'target_mesh': target, 'ik_retarget_asset': asset,
                'target_path': folder + '/Animations/' + role, 'prefix': tag + '_' + role + '_',
                'use_source_path': False, 'include_referenced_assets': False,
                'overwrite_existing_files': False, 'retain_additive_flags': False}.items():
                inputs.set_editor_property(key, value)
            result = unreal.IKRetargetBatchOperation.run_batch_retarget(inputs)
            check(len(result) == 1, 'Expected one corrected clip')
            output = result[0].get_asset()
            check(isinstance(output, unreal.AnimSequence) and output.get_path_name().startswith(folder + '/'), 'Wrong corrected output')
            check(timing(output) == original['timing'], 'Correction changed original timing')
            report['createdAssets'].append(output.get_path_name())
            check(unreal.EditorAssetLibrary.save_loaded_asset(output, False), 'Cannot save corrected clip')
            rows = []
            for frame in (0,60,120,150,210,269):
                points = {}
                for label, animation, sk_mesh in (('source',clip,mesh),('target',output,target)):
                    pose = pose_at(animation, sk_mesh, frame / 30.)
                    points[label] = {}
                    for bone in ('root','pelvis','upperarm_l','lowerarm_l','hand_l','upperarm_r','lowerarm_r','hand_r',
                                 'thigh_l','calf_l','foot_l','ball_l','thigh_r','calf_r','foot_r','ball_r'):
                        actual = original['semanticNames'][bone] if label == 'source' else bone
                        points[label][bone] = vector(unreal.AnimPoseExtensions.get_bone_pose(pose, actual, unreal.AnimPoseSpaces.WORLD).translation)
                rows.append({'frame':frame, **points,
                    'residualCm':{bone:math.dist(points['source'][bone],points['target'][bone]) for bone in points['source']},
                    'elbowPoleDegrees':{side:elbow_angle(points['source'],points['target'],side) for side in ('l','r')}})
            move['roles'].append({**original, 'outputAnimation':output.get_path_name(), 'outputTiming':timing(output),
                'retargeter':asset.get_path_name(), 'rootArtifactRemovedCm':offsets[0], 'samples':rows,
                'targetRetargetPose':c.get_current_retarget_pose(unreal.RetargetSourceOrTarget.TARGET).export_text(),
                'ops':[{'name':str(c.get_op_name(i)), 'settings':c.get_op_controller(i).get_settings().export_text()}
                       for i in range(c.get_num_retarget_ops())]})
            write(evidence / 'report.json', report)
        report['status'] = 'retarget_authored_pending_fresh_reload_and_contact_review'
        derived = copy.deepcopy(PLAN)
        derived.update(evidenceRoot=str(evidence), correctionBase=str(PLAN_PATH), correctionVersion=tag)
        write(evidence / 'plan.json', derived)
    except Exception as error:
        report.update(status='failed_preserve_correction_outputs',error=repr(error),traceback=traceback.format_exc())
        unreal.log_error(str(error))
    finally:
        if before is not None:
            after = snapshot()
            report['changedProtectedFiles'] = [p for p,h in before.items() if after.get(p) != h]
            report['unexpectedNewFiles'] = [p for p in after if p not in before and not p.startswith('Content/' + folder[6:] + '/')]
            if report['changedProtectedFiles'] or report['unexpectedNewFiles']:
                report['status'] = 'failed_preservation'
        write(evidence / 'report.json', report)
        unreal.log('ARMBAR_RETARGET_FIX=' + report['status'])
        unreal.SystemLibrary.quit_editor()


if __name__ == '__main__':
    main()
