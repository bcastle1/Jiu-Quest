"""A single durable render lane. Run alongside the loopback job API."""
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from . import prepare_job_storage
from .config import admitted, under


def describe_error(exc):
    record = {'type': type(exc).__name__, 'message': str(exc)[:2000]}
    for key in ['status', 'details']:
        value = getattr(exc, key, None)
        if value is not None:
            record[key] = value[:4000] if isinstance(value, str) else value
    return json.dumps(record)


def reconcile(store, cfg, job_id, prompt_id):
    """Operator attaches an actual completed Comfy receipt, never resubmits."""
    from .comfy import ComfyClient
    job = store.get(job_id)
    if job['state'] != 'outcome_unknown' or job['spec']['kind'] != 'quest_intro':
        raise ValueError('only_unknown_intro_submissions_can_be_reconciled')
    history = ComfyClient(cfg.get('comfy_url', 'http://127.0.0.1:8188')).history(prompt_id)
    original = history.get('prompt') if history else None
    if (not isinstance(original, list) or len(original) < 4 or
            not isinstance(original[3], dict) or original[3].get('client_id') != job_id):
        raise ValueError('prompt_history_must_prove_this_job_client_id')
    return store.update(job_id, state='running', prompt_id=prompt_id, error=None)


class WorkerLock:
    """Cross-platform process lock; a crash releases the OS lock automatically."""
    def __init__(self, root):
        self.path = Path(root) / 'worker.lock'

    def __enter__(self):
        self.file = self.path.open('a+b')
        self.file.seek(0)
        if os.name == 'nt':
            import msvcrt
            self.file.write(b'0')
            self.file.flush()
            self.file.seek(0)
            try:
                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                self.file.close()
                raise RuntimeError('media_worker_already_running')
        else:
            import fcntl
            try:
                fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                self.file.close()
                raise RuntimeError('media_worker_already_running')
        return self

    def __exit__(self, *_):
        self.file.close()


def probe_mp4(path):
    result = subprocess.run(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries',
                             'format=duration:stream=codec_type,codec_name,width,height,nb_frames',
                             '-of', 'json', str(path)], capture_output=True, text=True, timeout=30, check=True)
    probe = json.loads(result.stdout)
    if not any(s.get('codec_type') == 'video' for s in probe.get('streams', [])):
        raise ValueError('artifact_contains_no_video_stream')
    duration = float(probe['format']['duration'])
    if not 0 < duration <= 3601:
        raise ValueError('invalid_artifact_duration')
    return probe


def finish(store, job, output, evidence):
    probe = probe_mp4(output)
    if store.get(job['id'])['cancel_requested']:
        output.unlink(missing_ok=True)
        return store.update(job['id'], state='canceled', error='render_settled_after_cancel_request')
    with output.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    metadata = {
        'artifact_path': '/v1/jobs/' + job['id'] + '/artifact',
        'sha256': digest, 'size_bytes': output.stat().st_size, 'media_type': 'video/mp4',
        'local_only': True, 'evidence': {**evidence, 'probe': probe}}
    if evidence.get('kind') == 'media_edit':
        metadata.update({'artifact_state': 'draft', 'review_state': 'review_required',
                         'source_lineage': evidence['source_lineage'],
                         'coach_review_required': False})
    else:
        metadata['coach_review_required'] = True
    result = store.complete(job['id'], metadata)
    if result['state'] == 'canceled':
        output.unlink(missing_ok=True)
    return result


def run_step(store, cfg):
    job = store.next(admitted(cfg))
    if job is None:
        return {'state': 'idle' if admitted(cfg) else 'waiting_for_capacity_reservation'}
    if job['state'] == 'outcome_unknown':
        return {'id': job['id'], 'state': 'outcome_unknown', 'action': 'operator_reconciliation_required_no_resubmission'}
    folder = store.root / 'outputs' / job['id']
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    # FFmpeg edits, lesson scratch folders and new exports inherit this job's storage.
    prepare_job_storage(folder)
    output = folder / 'lesson.mp4'
    spec = job['spec']
    phase = 'start'
    try:
        if job['state'] == 'processing' and store.get(job['id'])['cancel_requested']:
            return store.update(job['id'], state='canceled')
        if spec['kind'] == 'coach_lesson':
            from .coach import render_lesson
            source = under(cfg['input_root'], spec['source'])
            options = dict(spec.get('options', {}))
            for key in ['masks_dir', 'music_path']:
                if key in options:
                    options[key] = str(under(cfg['input_root'], options[key]))
            evidence = render_lesson(source, output, options)
            return finish(store, job, output, evidence)
        if spec['kind'] == 'media_edit':
            from .assets import AssetStore
            from .edit import render_edit
            evidence = render_edit(AssetStore(store.root), output, spec['options'])
            return finish(store, job, output, evidence)
        from .comfy import ComfyClient, ComfyError, SubmissionUnknown, load_workflow
        client = ComfyClient(cfg.get('comfy_url', 'http://127.0.0.1:8188'))
        if job['state'] == 'processing':
            intro = cfg.get('quest_intro')
            if not intro:
                raise ValueError('quest_intro_workflow_not_installed')
            workflow = load_workflow(Path(intro['workflow']), Path(intro['manifest']), spec['options'])
            client.preflight(workflow)
            if store.get(job['id'])['cancel_requested']:
                return store.update(job['id'], state='canceled')
            # Persist intent before the network write. A timeout or restart here
            # must not be interpreted as permission to generate a duplicate.
            store.update(job['id'], state='submitting')
            try:
                prompt_id = client.submit(workflow, client_id=job['id'])
            except SubmissionUnknown as exc:
                return store.update(job['id'], state='outcome_unknown', error=describe_error(exc))
            job = store.update(job['id'], state='running', prompt_id=prompt_id)
        history = client.history(job['prompt_id'])
        phase = 'poll'
        if not history:
            return job
        status = history.get('status', {})
        if status.get('status_str') == 'error':
            return store.update(job['id'], state='failed', error=json.dumps(status)[:4000])
        if not status.get('completed'):
            return job
        phase = 'complete'
        if store.get(job['id'])['cancel_requested']:
            return store.update(job['id'], state='canceled', error='comfy_job_settled_after_cancel_request')
        descriptors = client.output_descriptors(history)
        videos = [d for d in descriptors if d.get('filename', '').lower().endswith('.mp4')]
        if len(videos) != 1:
            raise ValueError('workflow_must_return_exactly_one_output_mp4')
        # Downloads are atomic in the adapter. A restart after download can
        # safely reuse this job's file and verify it without another POST.
        if not output.exists():
            client.download_output(videos[0], output)
        probe = probe_mp4(output)
        if float(probe['format']['duration']) > 10:
            raise ValueError('intro_exceeds_ten_second_pilot_limit')
        return finish(store, job, output, {'kind': 'generated_quest_intro', 'prompt_id': job['prompt_id']})
    except Exception as exc:
        current = store.get(job['id'])
        if current['state'] == 'running' and phase != 'complete':
            # Read/download failures are safe to retry without re-submitting.
            return store.update(job['id'], error=describe_error(exc))
        if current['state'] == 'submitting':
            # A definite ComfyUI rejection is settled; all other errors remain
            # ambiguous. The adapter distinguishes transport uncertainty.
            from .comfy import ComfyError
            state = 'failed' if isinstance(exc, ComfyError) else 'outcome_unknown'
        else:
            state = 'failed'
        return store.update(job['id'], state=state, error=describe_error(exc))


def work(store, cfg, once=False):
    with WorkerLock(store.root):
        store.recover()
        while True:
            result = run_step(store, cfg)
            if once:
                return result
            time.sleep(2)
