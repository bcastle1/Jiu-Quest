"""Private MP4 delivery must verify bytes without publishing or regenerating."""
import contextlib
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from tools.local_media.artifact import fetch_artifact, MAX_ARTIFACT_BYTES, REPOSITORY_ROOT
from tools.local_media.mcp import MediaClient, call_tool


TOKEN = 'private-artifact-test-' + 'x' * 32
JOB_ID = '6f03727f-3c40-422f-8b42-13c439622f24'
VIDEO = b'\x00\x00\x00\x18ftypisom' + b'local-output' * 20


def metadata(data=VIDEO):
    return {'artifact_path': 'https://external.invalid/do-not-follow',
            'sha256': hashlib.sha256(data).hexdigest(), 'size_bytes': len(data),
            'media_type': 'video/mp4', 'local_only': True}


@contextlib.contextmanager
def service(*, result=None, video=VIDEO, content_type='video/mp4', length=None, redirect=None):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            calls.append((self.path, self.headers.get('Authorization')))
            if self.path.endswith('/result'):
                data = json.dumps(metadata() if result is None else result).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
            elif redirect:
                self.send_response(302)
                self.send_header('Location', redirect)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            else:
                data = video
                self.send_response(200)
                self.send_header('Content-Type', content_type)
                self.send_header('Content-Length', str(len(data) if length is None else length))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield MediaClient('http://127.0.0.1:' + str(server.server_port), TOKEN), calls
    finally:
        server.shutdown()
        server.server_close()
        thread.join(2)


class ArtifactTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.outbox = self.root / 'private-outbox'

    def test_verified_download_is_private_idempotent_and_uses_fixed_path(self):
        with service() as (client, calls):
            first = fetch_artifact(client, JOB_ID, self.outbox)
            second = fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual(first, second)
        self.assertEqual(Path(first['local_path']).read_bytes(), VIDEO)
        self.assertFalse(first['published'])
        self.assertTrue(first['coach_review_required'])
        self.assertEqual([p for p, _ in calls], ['/v1/jobs/' + JOB_ID + '/result', '/v1/jobs/' + JOB_ID + '/artifact', '/v1/jobs/' + JOB_ID + '/result'])
        self.assertTrue(all(auth == 'Bearer ' + TOKEN for _, auth in calls))
        self.assertEqual(list(self.outbox.glob('*.partial-*')), [])

    def test_corrupt_download_is_not_published_and_cleans_partial(self):
        with service(video=b'x' * len(VIDEO)) as (client, _):
            with self.assertRaisesRegex(ValueError, 'SHA256'):
                fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual(list(self.outbox.iterdir()), [])

    def test_invalid_metadata_blocks_binary_request(self):
        invalid = [dict(metadata(), sha256='x'), dict(metadata(), size_bytes=0),
                   dict(metadata(), size_bytes=True), dict(metadata(), size_bytes=MAX_ARTIFACT_BYTES + 1),
                   dict(metadata(), media_type='text/html'), dict(metadata(), local_only=False),
                   dict(metadata(), artifact_state='draft', review_state='review_required', source_lineage={})]
        for item in invalid:
            with self.subTest(metadata=item), service(result=item) as (client, calls):
                with self.assertRaises(ValueError):
                    fetch_artifact(client, JOB_ID, self.outbox)
                self.assertEqual(len(calls), 1)
        self.assertFalse(self.outbox.exists())

    def test_invalid_job_and_unsafe_outbox_never_reach_http(self):
        with service() as (client, calls):
            for job in [JOB_ID + '/../secret', JOB_ID.upper(), None]:
                with self.subTest(job=job), self.assertRaises(ValueError):
                    fetch_artifact(client, job, self.outbox)
            for outbox in ['', 'relative', REPOSITORY_ROOT, REPOSITORY_ROOT / 'public']:
                with self.subTest(outbox=outbox), self.assertRaises(ValueError):
                    fetch_artifact(client, JOB_ID, outbox)
        self.assertEqual(calls, [])

    def test_missing_mcp_outbox_does_not_reach_http(self):
        with service() as (client, calls), patch.dict('os.environ', {}, clear=True):
            with self.assertRaises(ValueError):
                call_tool(client, 'jiuquest_media_fetch', {'job_id': JOB_ID})
        self.assertEqual(calls, [])

    def test_existing_mismatch_and_symlink_are_not_overwritten(self):
        self.outbox.mkdir()
        final = self.outbox / ('jiuquest-' + JOB_ID + '.mp4')
        final.write_bytes(b'keep this')
        with service() as (client, calls):
            with self.assertRaisesRegex(ValueError, 'refusing to overwrite'):
                fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual(final.read_bytes(), b'keep this')
        self.assertEqual(len(calls), 1)
        final.unlink()
        target = self.root / 'elsewhere.mp4'
        target.write_bytes(VIDEO)
        try:
            final.symlink_to(target)
        except OSError:
            return
        with service() as (client, _), self.assertRaisesRegex(ValueError, 'refusing to overwrite'):
            fetch_artifact(client, JOB_ID, self.outbox)
        self.assertTrue(final.is_symlink())

    def test_redirect_does_not_leak_bearer_token(self):
        with service() as (destination, received):
            with service(redirect=destination.base_url + '/leak') as (client, _):
                with self.assertRaisesRegex(ValueError, 'HTTP 302'):
                    fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual(received, [])
        self.assertEqual(list(self.outbox.iterdir()), [])

    def test_bad_http_length_or_type_blocks_output(self):
        for args in [{'length': len(VIDEO) + 1}, {'content_type': 'text/html'}]:
            with self.subTest(args=args), service(**args) as (client, _):
                with self.assertRaises(ValueError):
                    fetch_artifact(client, JOB_ID, self.outbox)
            self.assertEqual(list(self.outbox.iterdir()), [])

    def test_partial_read_failure_is_cleaned_up(self):
        with service(video=VIDEO[:-10], length=len(VIDEO)) as (client, _):
            with self.assertRaisesRegex(ValueError, 'verification|transfer failed'):
                fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual(list(self.outbox.iterdir()), [])

    def test_atomic_publication_never_replaces_concurrent_file(self):
        import os
        original = os.link

        def collide(source, destination):
            Path(destination).write_bytes(b'concurrent unrelated file')
            original(source, destination)

        with service() as (client, _), patch('tools.local_media.artifact.os.link', side_effect=collide):
            with self.assertRaisesRegex(ValueError, 'concurrent local artifact'):
                fetch_artifact(client, JOB_ID, self.outbox)
        self.assertEqual((self.outbox / ('jiuquest-' + JOB_ID + '.mp4')).read_bytes(), b'concurrent unrelated file')
        self.assertEqual(list(self.outbox.glob('*.partial-*')), [])

    def test_private_filesystem_errors_are_reportable_without_leaking_paths(self):
        with service() as (client, calls), patch('tools.local_media.artifact.Path.mkdir', side_effect=PermissionError('secret-private-path')):
            with self.assertRaisesRegex(ValueError, 'PermissionError') as caught:
                fetch_artifact(client, JOB_ID, self.outbox)
        self.assertNotIn('secret-private-path', str(caught.exception))
        self.assertEqual(len(calls), 1)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
    def test_real_queue_export_and_authenticated_local_delivery(self):
        from tools.local_media.server import create_server
        from tools.local_media.store import Store
        from tools.local_media.worker import work
        inputs = self.root / 'inputs'
        inputs.mkdir()
        source = inputs / 'coach.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=10:d=1',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(source)], check=True)
        grant = self.root / 'capacity.json'
        grant.write_text(json.dumps({'resource': 'jiuquest-media', 'reserved': True, 'expires_at': time.time() + 60}))
        cfg = {'input_root': str(inputs), 'data_root': str(self.root / 'state'), 'admission_file': str(grant)}
        store = Store(cfg['data_root'])
        api = create_server(store, cfg, port=0, token=TOKEN)
        thread = threading.Thread(target=api.serve_forever, daemon=True)
        thread.start()
        try:
            client = MediaClient('http://127.0.0.1:' + str(api.server_port), TOKEN)
            job = client.call('/v1/jobs', {'idempotency_key': 'delivery-test', 'kind': 'coach_lesson',
                                         'source': 'coach.mp4', 'options': {'captions': [{'start': 0, 'end': .9, 'text': 'Review draft'}]}})
            self.assertEqual(job['state'], 'queued')
            self.assertEqual(work(store, cfg, once=True)['state'], 'succeeded')
            with patch.dict('os.environ', {'JIUQUEST_MEDIA_OUTBOX': str(self.outbox)}):
                first = call_tool(client, 'jiuquest_media_fetch', {'job_id': job['id']})
            second = fetch_artifact(client, job['id'], self.outbox)
            self.assertEqual(first, second)
            self.assertEqual(Path(first['local_path']).read_bytes(), (store.root / 'outputs' / job['id'] / 'lesson.mp4').read_bytes())
            self.assertFalse(first['published'])
        finally:
            api.shutdown()
            api.server_close()
            thread.join(2)


if __name__ == '__main__':
    unittest.main()
