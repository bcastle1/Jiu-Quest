"""Read-only source/retarget pose comparison; writes only a fresh external JSON."""
from pathlib import Path
import json
import math
import os
import re
import sys
import traceback
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import PLAN, ROOT, EVIDENCE, check, read, write
from native_helpers import hierarchy, pose_at, transform, vector, load_exact
import unreal


def parsed_transform(text):
    def part(name, keys):
        match = re.search(name + r'=\(([^)]*)\)', text)
        check(match, 'Missing transform field ' + name)
        values = dict(re.findall(r'([XYZW])=([-+0-9.eE]+)', match.group(1)))
        return [float(values[k]) for k in keys]
    result = unreal.Transform()
    result.translation = unreal.Vector(*part('Translation', 'XYZ'))
    result.rotation = unreal.Quat(*part('Rotation', 'XYZW'))
    result.scale3d = unreal.Vector(*part('Scale3D', 'XYZ'))
    return result


def main():
    out = Path(os.environ['JQ_ARMBAR_DIAGNOSTIC_OUTPUT']).resolve()
    check(not out.exists() and out.parent.is_dir(), 'Fresh diagnostic JSON required')
    report = {'status': 'starting', 'nativeAssetSaves': False, 'sourceIsDraft': True, 'roles': []}
    try:
        check(Path(unreal.Paths.project_dir()).resolve() == ROOT, 'Wrong running project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Starting content dirty')
        native = read(EVIDENCE / 'retarget' / 'report.json')
        captures = read(Path(os.environ['JQ_ARMBAR_DIAGNOSTIC_CAPTURE']))
        check(captures['status'] == 'complete', 'Need completed actual native capture')
        target_mesh = load_exact(PLAN['target']['bodyMesh'], unreal.SkeletalMesh)
        target_names = hierarchy(target_mesh)
        samples = {}
        for row in captures['captures']:
            samples.setdefault(row['frame'], row['state'])
        for role in native['moves'][0]['roles']:
            name = role['role']
            source_mesh = load_exact(role['sourceMesh'], unreal.SkeletalMesh)
            source_clip = load_exact(role['sourceAnimation'], unreal.AnimSequence)
            target_clip = load_exact(role['outputAnimation'], unreal.AnimSequence)
            retargeter = load_exact(role['retargeter'], unreal.IKRetargeter)
            c = unreal.IKRetargeterController.get_controller(retargeter)
            item = {'role': name, 'sourceAnimation': role['sourceAnimation'],
                'targetAnimation': role['outputAnimation'], 'sourceHierarchy': hierarchy(source_mesh),
                'targetHierarchy': target_names, 'sourceRootBasis': role['rootBasis'], 'frames': [],
                'ops': [{'name': str(c.get_op_name(i)), 'settings': c.get_op_controller(i).get_settings().export_text()}
                        for i in range(c.get_num_retarget_ops())]}
            semantic = role['semanticNames']
            target_bones = {n: n for n in semantic if n in target_names}
            target_bones.update({'Head': 'head', 'spine_03': 'spine_05', 'neck_01': 'neck_02'})
            for frame, capture in samples.items():
                actor = parsed_transform(capture['roles'][name]['actorTransform'])
                row = {'frame': frame, 'seconds': frame / 30, 'actorTransform': transform(actor),
                    'source': {}, 'target': {}, 'capturedWorldJoints': capture['roles'][name]['worldJoints']}
                for label, clip, mesh, bones in (('source', source_clip, source_mesh, semantic),
                                                ('target', target_clip, target_mesh, target_bones)):
                    pose = pose_at(clip, mesh, frame / 30)
                    for logical, bone in bones.items():
                        local = unreal.AnimPoseExtensions.get_bone_pose(pose, bone, unreal.AnimPoseSpaces.LOCAL)
                        component = unreal.AnimPoseExtensions.get_bone_pose(pose, bone, unreal.AnimPoseSpaces.WORLD)
                        ref_local = unreal.AnimPoseExtensions.get_ref_bone_pose(pose, bone, unreal.AnimPoseSpaces.LOCAL)
                        ref_world = unreal.AnimPoseExtensions.get_ref_bone_pose(pose, bone, unreal.AnimPoseSpaces.WORLD)
                        row[label][logical] = {'nativeBone': bone, 'local': transform(local),
                            'component': transform(component), 'referenceLocal': transform(ref_local),
                            'referenceComponent': transform(ref_world),
                            'worldPositionCm': vector(unreal.MathLibrary.transform_location(actor, component.translation))}
                row['sharedJointDisplacementsCm'] = {bone: math.dist(row['source'][bone]['worldPositionCm'], row['target'][bone]['worldPositionCm'])
                    for bone in row['target'] if bone in row['source']}
                row['targetVsCaptureCm'] = {bone: math.dist(data['worldPositionCm'], row['capturedWorldJoints'][data['nativeBone']])
                    for bone, data in row['target'].items() if data['nativeBone'] in row['capturedWorldJoints']}
                item['frames'].append(row)
            report['roles'].append(item)
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Diagnostic dirtied native content')
        report['status'] = 'read_only_pose_comparison_complete'
    except Exception as error:
        report.update(status='failed', error=repr(error), traceback=traceback.format_exc())
        unreal.log_error(str(error))
    finally:
        write(out, report)
        unreal.log('ARMBAR_POSE_DIAGNOSTIC=' + report['status'])
        unreal.SystemLibrary.quit_editor()


if __name__ == '__main__':
    main()
