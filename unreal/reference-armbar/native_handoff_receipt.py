"""Read-only receipt for an operator-selected, final native armbar variant.

Run only in a dedicated PackB process with -NullRHI -Unattended
-JQArmbarHandoffReceipt. This script does not launch, save, copy, or export assets.
It writes one fresh receipt.json beside a pinned external request.json.

Environment: JQ_ARMBAR_RUN=1, JQ_ARMBAR_HANDOFF_REQUEST=<absolute request.json>,
JQ_ARMBAR_HANDOFF_REQUEST_SHA256=<sha256 of that exact request file>.
Request fields: plan, planSha256, sceneReport, sceneReportSha256, scriptSha256.
The request and receipt must be within this task's evidence folder. The plan and
scene report must be the same final correction variant. This receipt records
selection and preservation; it does not decide visual/publication acceptance.
"""
from pathlib import Path
import hashlib
import json
import math
import os
import re
import sys
import traceback

sys.dont_write_bytecode = True
import unreal

PROJECT = Path('C:/Users/erikc/JQRuntime/PackBTechniqueAuthor_20261111').resolve()
EVIDENCE = Path('C:/Users/erikc/Documents/Codex/2026-11-29/JiuQuestArmbarEvidence').resolve()
NAMESPACE = '/Game/ReferenceArmbar_20261129/v1'
ROLES = ('Attacker', 'Defender')


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def pin(path):
    path = Path(path).resolve()
    check(path.is_file(), 'Missing file: ' + str(path))
    return {'path': str(path), 'bytes': path.stat().st_size, 'sha256': sha(path)}


def pinned_json(path, expected):
    path = Path(path).resolve()
    check(path.is_relative_to(EVIDENCE), 'Input must stay within task evidence')
    check(re.fullmatch('[0-9a-f]{64}', expected or ''), 'Invalid input SHA-256')
    record = pin(path)
    check(record['sha256'] == expected, 'Input changed: ' + str(path))
    return json.loads(path.read_text(encoding='utf-8-sig')), record


def clean():
    check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Native content is dirty')
    check(not unreal.EditorLoadingAndSavingUtils.get_dirty_map_packages(), 'Native maps are dirty')
    check(not unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).is_in_play_in_editor(), 'PIE is active')


def object_path(package):
    return package + '.' + package.rsplit('/', 1)[1]


def asset_file(package):
    check(package.startswith(NAMESPACE + '/'), 'Asset outside armbar namespace')
    path = (PROJECT / 'Content' / (package.removeprefix('/Game/') + '.uasset')).resolve()
    check(path.is_relative_to(PROJECT / 'Content'), 'Asset escaped project Content')
    # These uncooked motion assets have no external bulk payload in the current
    # authoring pipeline. Fail rather than silently omit a future sidecar.
    check(not any(path.with_suffix(ext).exists() for ext in ('.uexp', '.ubulk', '.uptnl')),
          'Asset gained a sidecar; revise the explicit handoff set: ' + package)
    return path


def load_exact(package, kind):
    asset = unreal.load_asset(object_path(package))
    check(isinstance(asset, kind) and asset.get_path_name() == object_path(package),
          'Asset class/path differs or redirected: ' + package)
    return asset


def rate(value):
    return [int(value.numerator), int(value.denominator)]


def animation_clock(clip):
    model = clip.get_editor_property('DataModelInterface')
    check(model is not None, 'Animation data model missing')
    result = {'sampleRate': rate(model.get_frame_rate()), 'dataModelFrames': int(model.get_number_of_frames()),
              'keys': int(model.get_number_of_keys()), 'durationSeconds': float(clip.get_play_length()),
              'dataModelDurationSeconds': float(model.get_play_length())}
    # UE's data-model frames count intervals; keys include their endpoints.
    # 270 sampled keys span 269/30 seconds, while an inclusive terminal key at
    # t=9 gives 271 keys/270 intervals. The sequence's [0,270) display window
    # is a separate contract. Record either existing native representation;
    # never stretch or normalize the source to the MP4's nine-second duration.
    frames, keys = result['dataModelFrames'], result['keys']
    check(result['sampleRate'] == [30, 1] and frames in (269, 270) and keys == frames + 1,
          'Unexpected native interval/key count or sample rate')
    expected_duration = frames / 30
    check(all(math.isclose(result[field], expected_duration, abs_tol=1e-5)
              for field in ('durationSeconds', 'dataModelDurationSeconds')),
          'Native duration does not agree with its interval count and sample rate')
    check(int(unreal.AnimationLibrary.get_num_keys(clip)) == result['keys'], 'Animation key readback differs')
    result['timingSemantics'] = 'Native key endpoints/intervals; independent of the LevelSequence display window.'
    return result


def parent_track(binding):
    tracks = list(binding.get_tracks())
    check(len(tracks) == 1 and isinstance(tracks[0], unreal.MovieScene3DTransformTrack),
          'Expected exactly one actor parent transform track')
    sections = list(tracks[0].get_sections())
    check(len(sections) == 1 and sections[0].is_active(), 'Parent transform section changed')
    section = sections[0]
    blend = section.get_blend_type()
    check(blend.get_editor_property('bIsValid')
          and blend.get_editor_property('BlendType') == unreal.MovieSceneBlendType.ABSOLUTE,
          'Parent transform must retain absolute blending')
    check(not section.has_start_frame() or section.get_start_frame_seconds() <= 0,
          'Parent transform begins after motion')
    check(not section.has_end_frame() or section.get_end_frame_seconds() >= 9,
          'Parent transform ends before motion')
    channels = []
    for channel in section.get_all_channels():
        keys = []
        for key in channel.get_keys():
            time = key.get_time(unreal.MovieSceneTimeUnit.TICK_RESOLUTION)
            row = {'tick': int(time.frame_number.value), 'subFrame': float(time.sub_frame), 'value': key.get_value()}
            for name in ('interpolation_mode', 'tangent_mode', 'arrive_tangent', 'leave_tangent',
                         'tangent_weight_mode', 'arrive_tangent_weight', 'leave_tangent_weight'):
                getter = getattr(key, 'get_' + name, None)
                if getter:
                    row[name] = str(getter())
            keys.append(row)
        channels.append({'name': str(channel.channel_name), 'keys': keys,
                         'default': channel.get_default() if channel.has_default() else None})
    names = {c['name'] for c in channels}
    required = {prefix + axis for prefix in ('Location.', 'Rotation.', 'Scale.') for axis in 'XYZ'}
    check(required <= names <= required | {'Weight'}, 'Parent transform channels changed')
    encoded = json.dumps(channels, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
    return {'class': tracks[0].get_class().get_name(), 'active': True, 'blend': blend.export_text(),
            'quaternionInterpolation': bool(section.get_editor_property('bUseQuaternionInterpolation')),
            'channels': [{'name': c['name'], 'keyCount': len(c['keys']), 'default': c['default']} for c in channels],
            'channelReadbackSha256': hashlib.sha256(encoded).hexdigest(),
            'exactSource': 'Retained LevelSequence uasset; JSON is not a lossless replacement.',
            'transformMaskReadable': False}


def direct_dependencies(registry, package):
    groups = {}
    for strength in ('hard', 'soft'):
        for scope in ('game', 'editorOnly'):
            options = unreal.AssetRegistryDependencyOptions()
            for name, value in {
                'include_hard_package_references': strength == 'hard',
                'include_soft_package_references': strength == 'soft',
                'include_game_package_references': scope == 'game',
                'include_editor_only_package_references': scope == 'editorOnly',
                'include_searchable_names': False,
                'include_hard_management_references': False,
                'include_soft_management_references': False,
            }.items():
                options.set_editor_property(name, value)
            values = registry.get_dependencies(package, options)
            check(values is not None, 'Asset Registry dependency query failed: ' + package)
            groups[strength + ('Game' if scope == 'game' else 'EditorOnly')] = sorted({str(v) for v in values})
    all_paths = sorted({p for paths in groups.values() for p in paths})
    check(len(all_paths) <= 256, 'Unexpectedly broad direct dependency set')
    installed = []
    for path in all_paths:
        assets = list(registry.get_assets_by_package_name(path, True))
        installed.append({'package': path,
                          'assetRegistryEntries': sorted(str(unreal.AssetRegistryHelpers.to_soft_object_path(a)) for a in assets),
                          'state': 'installed_asset_registry_package' if assets else
                          'native_script_package' if path.startswith('/Script/') else 'not_found_in_asset_registry',
                          'copy': False})
    return {'scope': 'Direct package references, including editor-only; not a transitive migration closure.',
            'groups': groups, 'resolvedPackages': installed}


def collect(plan, scene):
    check(Path(plan['nativeProject']).resolve() == PROJECT, 'Plan targets another project')
    check(plan['outputRoot'] == NAMESPACE and plan['moveId'] == 'straight_armlock_mount', 'Wrong task namespace/move')
    variant = plan['correctionVersion']
    check(re.fullmatch(r'f[0-9]+[A-Za-z0-9]*', variant), 'Invalid correction variant')
    variant_dir = Path(plan['evidenceRoot']).resolve()
    check(variant_dir.is_relative_to(EVIDENCE) and variant_dir.name == 'retarget-fix-' + variant,
          'Derived plan evidence/variant mismatch')
    check(scene['status'] == 'paired_scene_saved_pending_native_visual_review', 'Native scene authoring incomplete')
    check(scene.get('retargetCorrection') == variant and scene.get('nativeParentTracksUnchanged') is True,
          'Scene does not retain this correction variant and parent tracks')
    check(scene.get('parentMotionAppliedOnce') is True and scene.get('bothActorsOneClock') is True,
          'Paired motion contract missing')
    check((scene['fps'], scene['frames'], scene['durationSeconds']) == (30, 270, 9), 'Scene clock changed')
    sequence_package = NAMESPACE + '/SceneFix/' + variant + '/LS_PairedArmbar'
    check(scene['sequence'] == sequence_package, 'Scene sequence path differs')
    rows = scene['bindings']
    check(len(rows) == 2 and {r['role'] for r in rows} == set(ROLES), 'Expected exactly two role bindings')
    packages = {role: NAMESPACE + '/RetargetFix/' + variant + '/' + role + '_Armbar' for role in ROLES}
    files = {role: asset_file(package) for role, package in packages.items()}
    files['PairedSequence'] = asset_file(sequence_package)
    before = {key: pin(path) for key, path in files.items()}
    clips = {role: load_exact(package, unreal.AnimSequence) for role, package in packages.items()}
    sequence = load_exact(sequence_package, unreal.LevelSequence)
    check(rate(sequence.get_display_rate()) == [30, 1]
          and sequence.get_playback_start() == 0 and sequence.get_playback_end() == 270, 'Native sequence clock changed')
    bindings = {b.get_id().export_text(): b for b in sequence.get_bindings()}
    check(len(bindings) == 4 and set(bindings) == {r[k] for r in rows for k in ('binding', 'bodyBinding')},
          'Final sequence has unexpected bindings')
    check(not list(sequence.get_spawnables()) and len(list(sequence.get_possessables())) == 4,
          'Handoff sequence must use four possessables, without embedded actor templates')
    result_rows = []
    for row in sorted(rows, key=lambda r: ROLES.index(r['role'])):
        role, clip = row['role'], clips[row['role']]
        check(row['actor'] == scene['actorNames'][role] and row['animation'] == clip.get_path_name(),
              'Scene report role/animation mismatch')
        actor, body = bindings[row['binding']], bindings[row['bodyBinding']]
        check(not actor.get_parent().is_valid() and body.get_parent().get_id().export_text() == row['binding'],
              'Expected actor parent and Body child possessables')
        check(str(body.get_name()) == 'Body', 'Unexpected skeletal component binding')
        tracks = list(body.get_tracks())
        check(len(tracks) == 1 and isinstance(tracks[0], unreal.MovieSceneSkeletalAnimationTrack), 'Body track changed')
        sections = list(tracks[0].get_sections())
        check(len(sections) == 1 and sections[0].is_active()
              and sections[0].get_start_frame() == 0 and sections[0].get_end_frame() == 270, 'Body section clock changed')
        params = sections[0].get_editor_property('params')
        check(params.animation == clip and unreal.MovieSceneTimeWarpExtensions.to_fixed_play_rate(params.play_rate) == 1.,
              'Body animation/play rate changed')
        check(not params.reverse and all(getattr(params, name).value == 0 for name in
              ('start_frame_offset', 'end_frame_offset', 'first_loop_start_frame_offset')), 'Body offsets/reversal changed')
        skeleton = clip.get_editor_property('skeleton')
        check(skeleton and skeleton.get_path_name() == plan['target']['bodySkeleton'], 'Final skeleton differs')
        result_rows.append({**row, 'component': 'Body', 'skeleton': skeleton.get_path_name(),
                            'clock': animation_clock(clip), 'parentTrack': parent_track(actor)})
    check(result_rows[0]['clock'] == result_rows[1]['clock'], 'Paired native animation timing differs')
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    registry.wait_for_completion()
    asset_rows = []
    for label, package in {**packages, 'PairedSequence': sequence_package}.items():
        check(list(registry.get_assets_by_package_name(package, True)), 'Saved asset absent from Asset Registry: ' + package)
        asset_rows.append({**before[label], 'role': label, 'package': package,
                           'contentRelativePath': files[label].relative_to(PROJECT / 'Content').as_posix(),
                           'dependencies': direct_dependencies(registry, package)})
    check(all(pin(files[label]) == info for label, info in before.items()), 'Receipt changed final native asset bytes')
    return {'correctionVariant': variant, 'nativeProject': str(PROJECT), 'assets': asset_rows, 'bindings': result_rows,
            'clock': {'displayRate': [30, 1], 'tickResolution': rate(sequence.get_tick_resolution()),
                      'startInclusive': 0, 'endExclusive': 270, 'durationSeconds': 9},
            'roleMapping': {'fighter': {'white': 'Attacker', 'navy': 'Defender'},
                            'opponent': {'white': 'Defender', 'navy': 'Attacker'},
                            'rule': 'Swap whole role bindings including parent tracks AND Body clips; do not swap clips alone.'},
            'targetSkeleton': plan['target']['bodySkeleton'],
            'excludedFromHandoff': ['map', 'body/face meshes', 'gi/clothing', 'materials/textures', 'grooms',
                                    'whole project', 'caches', '.git', 'superseded v5 source GLB'],
            'rebindInstructions': [
                'Install the compatible MetaHuman dependencies in a licensed UE project; this is not a standalone scene.',
                'Place only the three pinned uassets at their recorded Content-relative paths; retain package names.',
                'Duplicate the paired sequence for new staging. Bind each role actor GUID to its matching character actor.',
                'Bind each child Body GUID to that actor\'s Body skeletal component on the recorded skeleton.',
                'Retain the actor parent transform track and Body animation together on the same 30fps clock, frames [0,270).',
                'Apply parent placement exactly once. Do not also bake these parent transforms into the unmodified skeletal clips.',
                'Use compatible component relative transforms. Appearance changes may reuse the motion; different body proportions require contact review.',
                'Keep the original three assets unchanged. Reinspect hand, wrist, head/leg and ground contacts after rebinding.',
            ]}


def main():
    # Check dedicated-process identity before acquiring the right to quit it.
    check(os.environ.get('JQ_ARMBAR_RUN') == '1', 'Explicit receipt activation absent')
    command = unreal.SystemLibrary.get_command_line()
    for flag in ('nullrhi', 'unattended', 'jqarmbarhandoffreceipt'):
        check(re.search(r'(?:^|\s)-' + flag + r'(?=\s|$)', command, re.I), 'Required dedicated-process flag absent: ' + flag)
    check(Path(unreal.Paths.project_dir()).resolve() == PROJECT, 'Wrong native project; will not quit this process')
    out = None
    report = {'status': 'starting', 'readOnly': True, 'nativeAssetsSaved': False, 'assetsCopied': False,
              'assetsExported': False, 'publicationAcceptanceEvaluated': False, 'choreographyReviewed': False}
    try:
        clean()
        request_path = Path(os.environ['JQ_ARMBAR_HANDOFF_REQUEST']).resolve()
        request, request_pin = pinned_json(request_path, os.environ.get('JQ_ARMBAR_HANDOFF_REQUEST_SHA256'))
        check(set(request) == {'plan', 'planSha256', 'sceneReport', 'sceneReportSha256', 'scriptSha256'}, 'Unexpected receipt request fields')
        check(sha(__file__) == request['scriptSha256'], 'Receipt script pin changed')
        out = request_path.parent / 'receipt.json'
        check(not out.exists() and out != request_path, 'Preserve existing receipt')
        plan, plan_pin = pinned_json(request['plan'], request['planSha256'])
        scene, scene_pin = pinned_json(request['sceneReport'], request['sceneReportSha256'])
        variant_dir = Path(plan['evidenceRoot']).resolve()
        check(Path(plan_pin['path']) == variant_dir / 'plan.json'
              and Path(scene_pin['path']) == variant_dir / 'scene' / 'report.json', 'Plan/scene are not one derived variant')
        project_pin = pin(PROJECT / 'JQCharacterControl.uproject')
        report.update(engineVersion=unreal.SystemLibrary.get_engine_version(), script=pin(__file__),
                      inputs={'request': request_pin, 'plan': plan_pin, 'scene': scene_pin}, projectDescriptor=project_pin)
        report.update(collect(plan, scene))
        clean()
        for record in (request_pin, plan_pin, scene_pin, project_pin, report['script']):
            check(pin(record['path']) == record, 'Receipt input/project changed while reading: ' + record['path'])
        report['status'] = 'read_only_native_handoff_receipt_complete'
    except Exception as error:
        report.update(status='failed_read_only_native_handoff_receipt', error=repr(error), traceback=traceback.format_exc())
        unreal.log_error(traceback.format_exc())
    finally:
        if out is not None and not out.exists():
            with out.open('x', encoding='utf-8') as stream:
                json.dump(report, stream, indent=2, allow_nan=False)
                stream.write('\n')
        unreal.log('ARMBAR_HANDOFF_RECEIPT=' + report['status'])
        unreal.SystemLibrary.quit_editor()


if __name__ == '__main__':
    main()
