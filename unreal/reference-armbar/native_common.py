"""Bounded native-stage runner for this reference armbar, independent of old plans."""
from pathlib import Path
import hashlib
import json
import os
import re
import sys
import traceback
sys.dont_write_bytecode = True
import unreal

HERE = Path(__file__).resolve().parent
PLAN_PATH = Path(os.environ['JQ_ARMBAR_PLAN']).resolve()
PLAN = json.loads(PLAN_PATH.read_text(encoding='utf-8-sig'))
ROOT = Path(PLAN['nativeProject']).resolve()
OUTPUT = PLAN['outputRoot']
EVIDENCE = Path(PLAN['evidenceRoot']).resolve()


def check(value, message):
    if not value:
        raise RuntimeError(message)


def read(file):
    return json.loads(Path(file).read_text(encoding='utf-8-sig'))


def sha(file):
    with Path(file).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write(file, value):
    Path(file).write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


def snapshot():
    """Hash relevant donor packages and our own namespace, not an entire asset library."""
    files = [ROOT / 'JQCharacterControl.uproject']
    paths = list(PLAN['target'].values()) + list(PLAN.get('renderAppearance', {}).values())
    for value in paths:
        if isinstance(value, str) and value.startswith('/Game/'):
            package = ROOT / 'Content' / value[6:].split('.')[0]
            files.extend(p for p in package.parent.glob(package.name + '.*') if p.is_file())
    owned = ROOT / 'Content' / OUTPUT.removeprefix('/Game/')
    files.extend(p for p in owned.rglob('*') if p.is_file())
    return {p.relative_to(ROOT).as_posix(): sha(p) for p in sorted(set(files))}


def run_stage(stage, execute):
    report = {'status': 'starting', 'stage': stage, 'createdAssets': [], 'moves': [],
              'sourcePlan': str(PLAN_PATH), 'sourcePlanSha256': sha(PLAN_PATH),
              'contactValidated': False, 'renderValidated': False, 'choreographyReviewed': False}
    before, out = None, EVIDENCE / stage
    try:
        check(os.environ.get('JQ_ARMBAR_RUN') == '1', 'Explicit armbar-stage activation absent')
        check(stage in ('import', 'retarget', 'scene'), 'Unknown native stage')
        check((ROOT / 'JQCharacterControl.uproject').is_file(), 'Native project absent')
        check(Path(unreal.Paths.project_dir()).resolve() == ROOT, 'Wrong running native project')
        check(re.fullmatch(r'/Game/ReferenceArmbar_20261129/v[A-Za-z0-9]+', OUTPUT), 'Invalid new output namespace')
        check(EVIDENCE == PLAN_PATH.parent, 'Plan/evidence folder mismatch')
        check(not unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).is_in_play_in_editor(), 'PIE must not run')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(), 'Initial native content is dirty')
        for name, expected in PLAN['helperHashes'].items():
            check(Path(name).name == name and sha(HERE / name) == expected, 'Helper changed after preparation: ' + name)
        source = PLAN['source']
        check(sha(source['source']) == source['sourceSha256'], 'Original prepared motion source changed')
        check(sha(source['reducedSource']) == source['reducedSha256'], 'Reduced motion source changed')
        check(source['skeletalAndParentMotionExact'], 'Source reduction lacks exact-motion check')
        check(not out.exists(), 'Stage evidence exists; preserve it, prepare a new version for another attempt')
        out.mkdir()
        before = snapshot()
        write(out / 'baseline.json', before)
        save = lambda: write(out / 'report.json', report)
        save()
        execute(report, save)
    except Exception as error:
        report.update(status='failed_preserve_partial_outputs', error=str(error), traceback=traceback.format_exc())
        unreal.log_error('Reference armbar ' + stage + ': ' + str(error))
    finally:
        if before is not None:
            after = snapshot()
            allowed = 'Content/' + OUTPUT.removeprefix('/Game/') + {'import': '/', 'retarget': '/Retarget/', 'scene': '/Scene/'}[stage]
            report['changedProtectedFiles'] = [p for p, value in before.items() if after.get(p) != value]
            report['unexpectedNewFiles'] = [p for p in after if p not in before and not p.startswith(allowed)]
            report['newFileHashes'] = {p: value for p, value in after.items() if p not in before}
            report['unexpectedDirtyPackages'] = [p.get_path_name() for p in unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages()
                if not p.get_path_name().startswith(OUTPUT + '/')]
            if report['changedProtectedFiles'] or report['unexpectedNewFiles'] or report['unexpectedDirtyPackages']:
                report['status'] = 'failed_preservation'
        if out.is_dir() and before is not None:
            write(out / 'report.json', report)
        unreal.log('REFERENCE_ARMBAR_' + stage.upper() + '_STATUS=' + report['status'])
        unreal.SystemLibrary.quit_editor()
