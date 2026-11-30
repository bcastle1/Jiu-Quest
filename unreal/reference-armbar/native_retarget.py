"""Create new armbar retarget assets only; never modify existing native assets."""
import sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import *

def execute(report, save):
    imported = read(EVIDENCE / 'import' / 'report.json')
    check(imported['status'] == 'source_import_readback_complete_not_pose_or_contact_validated', 'Source stage not complete')
    plan = PLAN
    folder = OUTPUT + '/Retarget'
    check(not unreal.EditorAssetLibrary.does_directory_exist(folder), 'Fresh retarget output required')
    target = load_exact(plan['target']['bodyMesh'], unreal.SkeletalMesh)
    target_skeleton = target.get_editor_property('skeleton')
    check(target_skeleton.get_path_name() == plan['target']['bodySkeleton'], 'Target skeleton differs')
    check(len(hierarchy(target)) == 342, 'Target body hierarchy differs')
    template = load_exact(plan['target']['installedTargetRig'], unreal.IKRigDefinition)
    installed = rig_data(template)
    tools = unreal.AssetToolsHelpers.get_asset_tools()

    def own(asset):
        check(asset and asset.get_path_name().startswith(folder + '/'), 'New asset escaped retarget scope')
        report['createdAssets'].append(asset.get_path_name())
        return asset

    def save_owned(asset):
        check(asset.get_path_name() in report['createdAssets'], 'Refuse unowned package save')
        check(unreal.EditorAssetLibrary.save_loaded_asset(asset, only_if_is_dirty=False), 'Cannot save new retarget asset')

    target_rig = own(unreal.EditorAssetLibrary.duplicate_asset(template.get_path_name(), folder + '/IK_MH_Target'))
    target_controller = unreal.IKRigController.get_controller(target_rig)
    check(target_controller.set_skeletal_mesh(target), 'Target rig rejects saved body')
    check(target_controller.set_root_motion_bone('root'), 'Cannot set actual target root-motion bone')
    check(str(target_controller.get_retarget_root()) == 'pelvis' and str(target_controller.get_root_motion_bone()) == 'root', 'Target root/pelvis mismatch')
    check(rig_data(target_rig)['chains'] == installed['chains'], 'Target chain inventory changed')
    save_owned(target_rig)
    report['target'] = {'mesh': target.get_path_name(), 'skeleton': target_skeleton.get_path_name(),
                        'installedRig': installed, 'derivedRig': rig_data(target_rig)}
    mapped = {r['chain'] for r in plan['chainMappingTemplate']}
    all_chains = mapped | set(plan['unmappedTargetChains'])
    check({r['name'] for r in installed['chains']} == all_chains, 'Installed target chain names differ')
    for move in imported['moves']:
        move_row = {'moveId': move['moveId'], 'parentMotion': move['parentMotion'], 'roles': []}
        report['moves'].append(move_row)
        role_folder = folder + '/' + move['moveId']
        for original in move['roles']:
            role = original['role']
            mesh = load_exact(original['sourceMesh'], unreal.SkeletalMesh)
            clip = load_exact(original['sourceAnimation'], unreal.AnimSequence)
            check(hierarchy(mesh) == original['hierarchy'] and timing(clip) == original['timing'], 'Source readback changed after import')
            semantic = original['semanticNames']
            basis = root_basis(clip, mesh, semantic['root'])
            check(basis == original['rootBasis'], 'Source basis changed after fresh load')
            source_rig = own(tools.create_asset('IK_JQ_' + role, role_folder, unreal.IKRigDefinition, unreal.IKRigDefinitionFactory()))
            controller = unreal.IKRigController.get_controller(source_rig)
            check(controller.set_skeletal_mesh(mesh), 'Source rig rejects actual role mesh')
            check(not controller.get_retarget_chains(), 'Source rig is not empty')
            check(controller.set_retarget_root(semantic['pelvis']), 'Cannot set source pelvis')
            check(controller.set_root_motion_bone(semantic['root']), 'Cannot set source root')
            for mapping in plan['chainMappingTemplate']:
                start, end = [semantic[n] for n in mapping['source']]
                check(str(controller.add_retarget_chain(mapping['chain'], start, end, unreal.Name('None'))) == mapping['chain'],
                      'Source chain was renamed')
            save_owned(source_rig)
            retargeter = own(tools.create_asset('RTG_JQ_' + role + '_MH', role_folder, unreal.IKRetargeter, unreal.IKRetargetFactory()))
            c = unreal.IKRetargeterController.get_controller(retargeter)
            source, destination = unreal.RetargetSourceOrTarget.SOURCE, unreal.RetargetSourceOrTarget.TARGET
            c.set_ik_rig(source, source_rig)
            c.set_ik_rig(destination, target_rig)
            c.set_preview_mesh(source, mesh)
            c.set_preview_mesh(destination, target)
            c.add_default_ops()
            c.auto_map_chains(unreal.AutoMapChainType.CLEAR, True)
            for name in mapped:
                check(c.set_source_chain(name, name), 'Cannot map source chain')
            mapping_readback = {name: str(c.get_source_chain(name)) for name in sorted(all_chains)}
            check(all(mapping_readback[n] == n for n in mapped) and all(mapping_readback[n] == 'None' for n in plan['unmappedTargetChains']), 'Retarget mapping differs')
            ops = [str(c.get_op_name(i)) for i in range(c.get_num_retarget_ops())]
            if not any(original['curves'].values()):
                indices = [i for i, name in enumerate(ops) if name == 'Remap Curves']
                check(len(indices) == 1 and c.remove_retarget_op(indices[0]), 'Cannot remove precisely unused curve operation')
            root_indices = [i for i in range(c.get_num_retarget_ops()) if str(c.get_op_name(i)) == 'Root Motion']
            check(len(root_indices) == 1, 'Root operation inventory differs')
            op = c.get_op_controller(root_indices[0])
            check(str(op.get_target_root_bone()) == 'root' and str(op.get_target_pelvis_bone()) == 'pelvis', 'Target root correction absent')
            offset = unreal.Quat(*basis['computedRotationOffset'])
            c.set_rotation_offset_for_retarget_pose_bone(semantic['root'], offset, source)
            check(rotation_distance(quat(c.get_rotation_offset_for_retarget_pose_bone(semantic['root'], source)), quat(offset)) < 1e-6, 'Source basis offset readback differs')
            check(math.dist(vector(c.get_root_offset_in_retarget_pose(source)), [0., 0., 0.]) < 1e-9, 'Unexpected source translation offset')
            save_owned(retargeter)
            inputs = unreal.IKRetargetBatchOperationInputs()
            for key, value in {'assets_to_retarget': [unreal.EditorAssetLibrary.find_asset_data(clip.get_path_name())],
                'source_mesh': mesh, 'target_mesh': target, 'ik_retarget_asset': retargeter,
                'target_path': role_folder + '/Animations/' + role, 'prefix': 'JQ_' + role + '_',
                'use_source_path': False, 'include_referenced_assets': False,
                'overwrite_existing_files': False, 'retain_additive_flags': False}.items():
                inputs.set_editor_property(key, value)
            save()
            result = unreal.IKRetargetBatchOperation.run_batch_retarget(inputs)
            check(len(result) == 1, 'Expected one retarget clip per source role')
            output = own(result[0].get_asset())
            check(isinstance(output, unreal.AnimSequence) and output.get_editor_property('skeleton') == target_skeleton, 'Wrong output animation skeleton')
            check(timing(output) == original['timing'], 'Retarget changed authored timing')
            save_owned(output)
            move_row['roles'].append({**original, 'sourceRig': rig_data(source_rig), 'retargeter': retargeter.get_path_name(),
                'outputAnimation': output.get_path_name(), 'outputTiming': timing(output),
                'mapping': mapping_readback, 'ops': [str(c.get_op_name(i)) for i in range(c.get_num_retarget_ops())],
                'sourceRetargetPose': c.get_current_retarget_pose(source).export_text(),
                'rootOpSettings': op.get_settings().export_text(), 'computedSourceRootOffset': quat(offset),
                'standingFootPlantOrSpineCorrectionApplied': False, 'status': 'authored_unreviewed'})
            save()
    check(len(report['createdAssets']) == 7, 'Expected one target rig, two source rigs, two retargeters, two clips')
    report['status'] = 'retarget_authored_pending_fresh_reload_and_contact_review'


if __name__ == "__main__":
    run_stage("retarget", execute)
