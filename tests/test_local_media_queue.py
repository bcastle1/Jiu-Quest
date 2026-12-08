import json
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from tools.local_media.brief import make_brief
from tools.local_media.comfy import SubmissionUnknown, load_workflow
from tools.local_media.config import admitted, load_config, under, validate_request
from tools.local_media.server import create_server
from tools.local_media.store import Store
from tools.local_media.worker import WorkerLock, reconcile, run_step, work


class QueueTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.inputs = self.root / 'inputs'
        self.inputs.mkdir()
        self.cfg = {'local_only': True, 'data_root': str(self.root / 'data'),
                    'input_root': str(self.inputs), 'admission_file': str(self.root / 'admission.json')}
        self.store = Store(self.cfg['data_root'])

    def permit(self):
        Path(self.cfg['admission_file']).write_text(json.dumps({
            'resource': 'jiuquest-media', 'reserved': True, 'expires_at': time.time() + 60}))

    def intro(self, key='intro-1'):
        return self.store.start(key, {'kind': 'quest_intro', 'options': {'prompt': 'A blue quest portal'}})

    def test_durable_idempotency_conflict_and_closed_admission(self):
        job = self.intro()
        self.assertEqual(self.intro()['id'], job['id'])
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.store.start('intro-1', {'kind': 'quest_intro', 'options': {'prompt': 'different'}})
        self.assertEqual(work(self.store, self.cfg, once=True)['state'], 'waiting_for_capacity_reservation')
        reopened = Store(self.cfg['data_root'])
        self.assertEqual(reopened.get(job['id'])['state'], 'queued')

    def test_cancel_queued_and_recover_ambiguous_submission_without_replay(self):
        job = self.intro()
        self.assertEqual(self.store.cancel(job['id'])['state'], 'canceled')
        pending = self.intro('ambiguous')
        self.store.update(pending['id'], state='submitting')
        self.permit()
        with patch('tools.local_media.comfy.ComfyClient.submit') as submit:
            result = work(self.store, self.cfg, once=True)
        self.assertEqual(result['state'], 'outcome_unknown')
        submit.assert_not_called()

    def test_actual_submission_timeout_is_never_retried(self):
        self.permit()
        job = self.intro()
        self.cfg['quest_intro'] = {'workflow': '/unused', 'manifest': '/unused'}
        with patch('tools.local_media.comfy.load_workflow', return_value={}), \
             patch('tools.local_media.comfy.ComfyClient.preflight'), \
             patch('tools.local_media.comfy.ComfyClient.submit', side_effect=SubmissionUnknown('response lost')) as submit:
            self.assertEqual(run_step(self.store, self.cfg)['state'], 'outcome_unknown')
            self.assertEqual(run_step(self.store, self.cfg)['state'], 'outcome_unknown')
            self.assertEqual(submit.call_count, 1)
        self.assertIsNone(self.store.get(job['id'])['prompt_id'])

    def test_known_prompt_resumes_polling_after_restart(self):
        job = self.intro()
        self.store.update(job['id'], state='running', prompt_id='known-prompt')
        with patch('tools.local_media.comfy.ComfyClient.submit') as submit, \
             patch('tools.local_media.comfy.ComfyClient.history', return_value=None) as history:
            work(self.store, self.cfg, once=True)
        submit.assert_not_called()
        history.assert_called_once_with('known-prompt')

    def test_unknown_job_blocks_new_gpu_admission(self):
        first, second = self.intro(), self.intro('second')
        self.store.update(first['id'], state='outcome_unknown')
        self.permit()
        self.assertEqual(run_step(self.store, self.cfg)['id'], first['id'])
        self.assertEqual(self.store.get(second['id'])['state'], 'queued')

    def test_exclusive_worker_lock(self):
        with WorkerLock(self.store.root):
            with self.assertRaisesRegex(RuntimeError, 'already_running'):
                with WorkerLock(self.store.root):
                    self.fail('duplicate worker acquired lock')

    def test_private_path_and_cloud_model_boundaries(self):
        outside = self.root / 'secret.mp4'
        outside.write_text('private')
        for value in ['../secret.mp4', '/etc/passwd', r'C:\secret.mp4', 'http://host/a.mp4']:
            with self.assertRaises(ValueError):
                under(self.inputs, value)
        try:
            (self.inputs / 'escape.mp4').symlink_to(outside)
        except OSError:
            pass
        else:
            with self.assertRaises(ValueError):
                under(self.inputs, 'escape.mp4')
        self.cfg['local_model'] = {'url': 'https://api.moonshot.ai/v1', 'model': 'kimi', 'revision': 'pinned', 'provider': 'local'}
        path = self.root / 'config.json'
        path.write_text(json.dumps(self.cfg))
        with self.assertRaises(ValueError):
            load_config(path)
        del self.cfg['local_model']
        with self.assertRaisesRegex(ValueError, 'missing_local_model'):
            make_brief(self.cfg, 'test')

    def test_admission_expires_and_requires_explicit_reserved_resource(self):
        self.assertFalse(admitted(self.cfg))
        self.permit()
        self.assertTrue(admitted(self.cfg))
        Path(self.cfg['admission_file']).write_text(json.dumps({'reserved': True, 'resource': 'jiuquest-media', 'expires_at': time.time() - 1}))
        self.assertFalse(admitted(self.cfg))

    def test_cancel_before_atomic_completion_cannot_publish(self):
        job = self.intro()
        self.store.update(job['id'], state='processing')
        self.store.cancel(job['id'])
        completed = self.store.complete(job['id'], {'artifact_path': 'must-not-appear'})
        self.assertEqual(completed['state'], 'canceled')
        self.assertIsNone(completed['result'])

    def test_local_brief_needs_its_model_capacity_reservation(self):
        self.cfg['local_model'] = {'url': 'http://127.0.0.1:8000/v1', 'provider': 'local',
                                   'model': 'local-kimi', 'revision': 'pinned',
                                   'admission_file': str(self.root / 'model-admission.json')}
        with patch('tools.local_media.brief.build_opener') as opener:
            with self.assertRaisesRegex(ValueError, 'capacity_reservation_required'):
                make_brief(self.cfg, 'test')
        opener.assert_not_called()

    def test_reconcile_requires_prompt_receipt_for_this_exact_job(self):
        job = self.intro()
        self.store.update(job['id'], state='outcome_unknown')
        with patch('tools.local_media.comfy.ComfyClient.history', return_value={'prompt': [0, 'p', {}, {'client_id': 'other'}]}):
            with self.assertRaisesRegex(ValueError, 'must_prove'):
                reconcile(self.store, self.cfg, job['id'], 'p')
        with patch('tools.local_media.comfy.ComfyClient.history', return_value={'prompt': [0, 'p', {}, {'client_id': job['id']}]}):
            result = reconcile(self.store, self.cfg, job['id'], 'p')
        self.assertEqual(result['prompt_id'], 'p')
        self.assertEqual(result['state'], 'running')

    def test_bundled_official_starter_satisfies_the_trust_boundary(self):
        folder = Path(__file__).resolve().parents[1] / 'tools/local_media/workflows'
        workflow = load_workflow(folder / 'wan21-1_3b-480p.api.json',
                                 folder / 'wan21-1_3b-480p.manifest.json',
                                 {'prompt': 'A JiuQuest portal', 'seed': 7, 'frames': 81})
        self.assertEqual(workflow['40']['inputs']['width'], 832)
        self.assertEqual(workflow['40']['inputs']['height'], 480)
        self.assertEqual(workflow['50']['class_type'], 'SaveVideo')

    def test_api_auth_idempotency_and_browser_rejection(self):
        token = 'test-token-' + 'a' * 32
        server = create_server(self.store, self.cfg, port=0, token=token)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = 'http://127.0.0.1:' + str(server.server_port)

        def call(path, data=None, auth=True, origin=None):
            headers = {'Content-Type': 'application/json'}
            if auth:
                headers['Authorization'] = 'Bearer ' + token
            if origin:
                headers['Origin'] = origin
            req = Request(base + path, data=json.dumps(data).encode() if data is not None else None, headers=headers)
            with urlopen(req, timeout=5) as response:
                return json.load(response)

        with self.assertRaises(HTTPError) as missing:
            call('/health', auth=False)
        self.assertEqual(missing.exception.code, 401)
        with self.assertRaises(HTTPError) as browser:
            call('/health', origin='https://jiuquest.com')
        self.assertEqual(browser.exception.code, 403)
        spec = {'idempotency_key': 'api-1', 'kind': 'quest_intro', 'options': {'prompt': 'intro'}}
        job = call('/v1/jobs', spec)
        self.assertEqual(job['state'], 'queued')
        self.assertEqual(job['id'], call('/v1/jobs', spec)['id'])
        self.assertEqual(call('/v1/jobs/' + job['id'])['id'], job['id'])
        with self.assertRaises(HTTPError) as not_done:
            call('/v1/jobs/' + job['id'] + '/result')
        self.assertEqual(not_done.exception.code, 409)
        self.assertEqual(call('/v1/jobs/' + job['id'] + '/cancel', {})['state'], 'canceled')

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
    def test_real_job_produces_verified_mp4(self):
        source = self.inputs / 'coach.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=10:d=1',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(source)], check=True)
        body = {'idempotency_key': 'coach-1', 'kind': 'coach_lesson', 'source': 'coach.mp4',
                'options': {'captions': [{'start': 0, 'end': 0.9, 'text': 'Coach review draft'}]}}
        key, spec = validate_request(body, self.cfg)
        job = self.store.start(key, spec)
        self.permit()
        result = work(self.store, self.cfg, once=True)
        self.assertEqual(result['state'], 'succeeded', result.get('error'))
        artifact = self.store.root / 'outputs' / job['id'] / 'lesson.mp4'
        self.assertGreater(artifact.stat().st_size, 0)
        self.assertTrue(result['result']['local_only'])
        self.assertEqual(result['result']['evidence']['motion_source'], 'original_coach_footage')
        self.assertEqual(len(result['result']['sha256']), 64)


if __name__ == '__main__':
    unittest.main()
