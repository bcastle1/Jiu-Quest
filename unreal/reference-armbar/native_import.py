"""Import only a newly reduced body-pair source and read actual native timing/basis."""
import sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import *


def execute(report, save):
    source = Path(PLAN['source']['reducedSource'])
    map_path, prefix = OUTPUT + '/Maps/Source_Armbar', OUTPUT + '/Sources'
    check(not unreal.EditorAssetLibrary.does_asset_exist(map_path), 'Source map exists; refuse overwrite')
    check(not unreal.EditorAssetLibrary.does_directory_exist(prefix), 'Source import namespace exists')
    level = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    manager = unreal.InterchangeManager.get_interchange_manager_scripted()
    check(level.new_level(map_path), 'Cannot create fresh source map')
    params = unreal.ImportAssetParameters()
    for key, value in {'is_automated': True, 'replace_existing': False,
                       'import_level': level.get_current_level()}.items():
        params.set_editor_property(key, value)
    check(sha(source) == PLAN['source']['reducedSha256'], 'Reduced source changed immediately before import')
    check(manager.import_scene(prefix, manager.create_source_data(str(source)), params), 'Interchange scene import failed')
    check(unreal.EditorAssetLibrary.save_directory(prefix, only_if_is_dirty=True, recursive=True), 'Cannot save new source assets')
    check(level.save_current_level(), 'Cannot save new source map')
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    files = [str(p) for p in (ROOT / 'Content' / prefix.removeprefix('/Game/')).rglob('*.uasset')]
    files.append(str((ROOT / 'Content' / map_path.removeprefix('/Game/')).with_suffix('.umap')))
    registry.scan_files_synchronous(files, True)
    registry.wait_for_completion()
    paths = [str(p) for p in unreal.EditorAssetLibrary.list_assets(prefix, recursive=True)]
    report['createdAssets'] = paths + [map_path]
    assets = []
    for path in paths:
        data = unreal.EditorAssetLibrary.find_asset_data(path)
        check(data.is_valid(), 'Imported AssetData missing')
        kind = str(data.asset_class_path.asset_name)
        if kind in ('AnimSequence', 'LevelSequence') or kind == 'SkeletalMesh' and str(data.asset_name) in ('JQ_Attacker_Body', 'JQ_Defender_Body'):
            assets.append(unreal.load_asset(path))
    clips = [a for a in assets if isinstance(a, unreal.AnimSequence)]
    sequences = [a for a in assets if isinstance(a, unreal.LevelSequence)]
    check(len(clips) == 2 and len(sequences) == 1, 'Require exactly two role clips and one paired parent sequence')
    move = {'moveId': PLAN['moveId'], 'sourcePrefix': prefix, 'sourceMap': map_path,
            'sourceGlbSha256': sha(source), 'roles': [], 'sourceSequence': sequences[0].get_path_name(),
            'sceneImportMetadataIntentionallyNotLoaded': True}
    report['moves'].append(move)
    save()
    for role in ('Attacker', 'Defender'):
        matches = [a for a in assets if isinstance(a, unreal.SkeletalMesh) and a.get_name() == 'JQ_' + role + '_Body']
        check(len(matches) == 1, 'Missing or ambiguous ' + role + ' source body')
        mesh = matches[0]
        skeleton = mesh.get_editor_property('skeleton')
        candidates = [a for a in clips if a.get_editor_property('skeleton') == skeleton]
        check(len(candidates) == 1, 'Missing unique source clip for ' + role)
        clip = candidates[0]
        names = hierarchy(mesh)
        check(len(names) == 65, 'Source rig joint count changed')
        expected = PLAN['source']['roles'][role]
        semantic = {row['name']: resolve(names, row['name']) for row in expected['hierarchy']}
        for row in expected['hierarchy']:
            if row['parent'] in semantic:
                check(names[semantic[row['name']]] == semantic[row['parent']], 'Imported hierarchy differs')
        info = timing(clip)
        check(abs(info['durationSeconds'] - expected['lastKeySeconds']) < 1e-5, 'Imported timeline differs; do not trim or shift')
        check(info['sampleRate'] == [30, 1] and info['keys'] == round(info['durationSeconds'] * 30) + 1,
              'Imported sample rate or inclusive key count differs')
        curves = {label: [str(n) for n in unreal.AnimationLibrary.get_animation_curve_names(clip, getattr(unreal.RawCurveTrackTypes, label))]
                  for label in ('RCT_FLOAT', 'RCT_TRANSFORM')}
        move['roles'].append({'role': role, 'sourceMesh': mesh.get_path_name(),
            'sourceSkeleton': skeleton.get_path_name(), 'sourceAnimation': clip.get_path_name(),
            'hierarchy': names, 'semanticNames': semantic, 'timing': info, 'curves': curves,
            'rootBasis': root_basis(clip, mesh, semantic['root'])})
        save()
    check(move['roles'][0]['timing'] == move['roles'][1]['timing'], 'Paired timings differ')
    move['parentMotion'] = parent_metadata(sequences[0])
    validate_parent_window(move['parentMotion'], move['roles'][0]['timing']['durationSeconds'])
    move['parentWorldEvaluationVerified'] = False
    report['status'] = 'source_import_readback_complete_not_pose_or_contact_validated'


if __name__ == '__main__':
    run_stage('import', execute)
