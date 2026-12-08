"""Authenticated loopback service, separate from JiuQuest's public static app."""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from .assets import AssetStore, valid_asset_id, valid_sha256
from .brief import make_brief
from .config import admitted, valid_id, validate_request


def public_job(job):
    return {k: job[k] for k in ['id', 'state', 'created', 'updated', 'prompt_id',
                                'cancel_requested', 'result', 'error']}


def create_server(store, cfg, port=8190, token=None):
    assets = AssetStore(store.root)
    token = token or os.environ.get('JIUQUEST_MEDIA_TOKEN', '')
    if not token and cfg.get('token_file'):
        from .setup_host import read_token
        token = read_token(cfg['token_file'])
    if not isinstance(token, str) or len(token) < 32:
        raise ValueError('JIUQUEST_MEDIA_TOKEN_requires_at_least_32_characters')

    class Handler(BaseHTTPRequestHandler):
        server_version = 'JiuQuestMedia/0.2'

        def log_message(self, *_):
            pass  # No prompts, tokens or asset names in access logs.

        def send_json(self, status, body):
            data = json.dumps(body, allow_nan=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(data)

        def authorized(self):
            if self.headers.get('Origin'):
                self.send_json(403, {'error': 'browser_origins_not_supported_use_private_agent_bridge'})
                return False
            supplied = self.headers.get('Authorization', '')
            if not hmac.compare_digest(supplied, 'Bearer ' + token):
                self.send_json(401, {'error': 'unauthorized'})
                return False
            return True

        def body(self):
            if self.headers.get('Transfer-Encoding'):
                raise ValueError('chunked_requests_not_supported')
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 65536:
                raise ValueError('json_body_required_maximum_65536_bytes')
            if self.headers.get_content_type() != 'application/json':
                raise ValueError('content_type_must_be_application_json')
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError('incomplete_request_body')
            value = json.loads(data, parse_constant=lambda x: (_ for _ in ()).throw(ValueError('nonfinite_json_number')))
            if not isinstance(value, dict):
                raise ValueError('body_must_be_an_object')
            return value

        def job_route(self):
            path = urlsplit(self.path)
            if path.query or path.fragment:
                raise ValueError('query_parameters_not_supported')
            parts = path.path.strip('/').split('/')
            if len(parts) not in (3, 4) or parts[:2] != ['v1', 'jobs']:
                raise KeyError('route_not_found')
            return valid_id(parts[2]), parts[3] if len(parts) == 4 else ''

        def asset_route(self):
            path = urlsplit(self.path)
            if path.query or path.fragment:
                raise ValueError('query_parameters_not_supported')
            parts = path.path.strip('/').split('/')
            if len(parts) not in (3, 4) or parts[:2] != ['v1', 'assets']:
                raise KeyError('route_not_found')
            asset_id = valid_asset_id(parts[2])
            return asset_id, parts[3] if len(parts) == 4 else ''

        def do_GET(self):
            if not self.authorized():
                return
            try:
                if self.path == '/health':
                    return self.send_json(200, {'service': 'jiuquest-media', 'local_only': True,
                                               'accepting_jobs': True, 'capacity_reserved': admitted(cfg)})
                if self.path.startswith('/v1/assets/'):
                    asset_id, digest = self.asset_route()
                    if not digest:
                        raise KeyError('route_not_found')
                    return self.send_json(200, assets.status(asset_id, valid_sha256(digest), verify_ready=True))
                job_id, action = self.job_route()
                job = store.get(job_id)
                if not action:
                    return self.send_json(200, public_job(job))
                if action not in {'result', 'artifact'}:
                    raise KeyError('route_not_found')
                if job['state'] != 'succeeded' or not job['result']:
                    return self.send_json(409, {'error': 'result_not_available', 'state': job['state']})
                if action == 'result':
                    return self.send_json(200, job['result'])
                path = store.root / 'outputs' / job_id / 'lesson.mp4'
                # Never use request data or result JSON as an arbitrary file path.
                if not path.is_file() or path.is_symlink():
                    return self.send_json(409, {'error': 'artifact_missing'})
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(path.stat().st_size))
                self.send_header('Content-Disposition', 'attachment; filename="jiuquest-' + job_id + '.mp4"')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.end_headers()
                with path.open('rb') as stream:
                    while chunk := stream.read(1024 * 1024):
                        self.wfile.write(chunk)
            except KeyError as exc:
                self.send_json(404, {'error': str(exc)})
            except (ValueError, TypeError) as exc:
                self.send_json(400, {'error': str(exc)[:4000]})

        def do_POST(self):
            if not self.authorized():
                return
            try:
                body = self.body()
                if self.path == '/v1/jobs':
                    key, spec = validate_request(body, cfg)
                    job = store.start(key, spec)
                    return self.send_json(202, public_job(job))
                if self.path == '/v1/assets':
                    if set(body) != {'asset_id', 'sha256', 'size_bytes', 'media_type'}:
                        raise ValueError('asset_begin_requires_id_sha256_size_media_type')
                    return self.send_json(200, assets.begin(body['asset_id'], body['sha256'],
                                                            body['size_bytes'], body['media_type']))
                if self.path.startswith('/v1/assets/'):
                    asset_id, action = self.asset_route()
                    if action != 'chunks' or set(body) != {'sha256', 'offset', 'content_base64', 'chunk_sha256'}:
                        raise KeyError('route_not_found')
                    return self.send_json(200, assets.put_chunk(asset_id, body['sha256'], body['offset'],
                                                                body['content_base64'], body['chunk_sha256']))
                if self.path == '/v1/brief':
                    if set(body) != {'topic'}:
                        raise ValueError('brief_requires_only_topic')
                    return self.send_json(200, make_brief(cfg, body['topic']))
                job_id, action = self.job_route()
                if action == 'cancel' and not body:
                    return self.send_json(200, public_job(store.cancel(job_id)))
                raise KeyError('route_not_found')
            except KeyError as exc:
                self.send_json(404, {'error': str(exc)})
            except (ValueError, TypeError) as exc:
                conflicts = {'idempotency_key_conflict', 'asset_version_conflict', 'asset_chunk_conflict'}
                status = 409 if str(exc) in conflicts else 400
                self.send_json(status, {'error': str(exc)[:4000]})
            except Exception as exc:
                self.send_json(502, {'error': (type(exc).__name__ + ': ' + str(exc))[:4000]})

    class Server(ThreadingHTTPServer):
        daemon_threads = True

        def get_request(self):
            connection, address = super().get_request()
            connection.settimeout(100)
            return connection, address

    return Server(('127.0.0.1', port), Handler)
