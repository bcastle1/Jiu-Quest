"""Read-only pilot preflight. Never installs software or submits generation."""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from .comfy import ComfyClient, load_workflow
from .config import admitted, load_config
from .mcp import MediaClient


def command(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise ValueError(Path(args[0]).name + '_check_failed')
    return result.stdout


def inspect_host(cfg):
    checks = []

    def check(name, action):
        try:
            detail = action()
            checks.append({'name': name, 'passed': True, 'detail': detail})
        except Exception as exc:
            # Do not echo config, environment, URLs, request headers or tokens.
            checks.append({'name': name, 'passed': False,
                           'error': type(exc).__name__})

    def require(value, message):
        if not value:
            raise ValueError(message)
        return message

    check('python', lambda: require(sys.version_info >= (3, 11), 'Python 3.11+ required'))
    check('input_directory', lambda: require(Path(cfg['input_root']).is_dir(), 'private input directory exists'))
    check('ffprobe', lambda: command(['ffprobe', '-version']).splitlines()[0])
    check('ffmpeg_h264', lambda: require('libx264' in command(['ffmpeg', '-hide_banner', '-encoders']), 'libx264 encoder installed'))
    check('ffmpeg_captions', lambda: require('subtitles' in command(['ffmpeg', '-hide_banner', '-filters']), 'subtitles filter installed'))
    check('rtx_5080', lambda: require('RTX 5080' in command([
        'nvidia-smi', '--query-gpu=name', '--format=csv,noheader']), 'RTX 5080 detected; available capacity not inferred'))
    check('media_capacity', lambda: require(admitted(cfg), 'unexpired media reservation required'))

    def service():
        if cfg.get('token_file') and not os.environ.get('JIUQUEST_MEDIA_TOKEN') and not os.environ.get('JIUQUEST_MEDIA_TOKEN_FILE'):
            from .setup_host import read_token
            client = MediaClient(os.environ.get('JIUQUEST_MEDIA_URL', 'http://127.0.0.1:8190'), read_token(cfg['token_file']))
        else:
            client = MediaClient.from_env()
        result = client.call('/health')
        if result.get('service') != 'jiuquest-media' or result.get('local_only') is not True:
            raise ValueError('unexpected_private_service')
        return 'authenticated private API reachable'

    check('private_api', service)
    intro = cfg.get('quest_intro')
    if intro:
        def comfy():
            graph = load_workflow(Path(intro['workflow']), Path(intro['manifest']))
            manifest = json.loads(Path(intro['manifest']).read_text())
            client = ComfyClient(cfg.get('comfy_url', 'http://127.0.0.1:8188'))
            schemas = client._json('/object_info')
            for node in graph.values():
                if node['class_type'] not in schemas:
                    raise ValueError('required_comfy_node_missing')
            missing = []
            for pin in manifest['model_inputs']:
                schema = schemas[graph[pin['node']]['class_type']].get('input', {})
                field = {**schema.get('required', {}), **schema.get('optional', {})}.get(pin['input'])
                if not isinstance(field, list) or not field or not isinstance(field[0], list) or pin['filename'] not in field[0]:
                    missing.append(pin['filename'])
            if missing:
                # Filenames are public model names, not secrets or local paths.
                return {'nodes_available': True, 'model_files_available': False, 'missing_model_files': missing}
            return {'nodes_available': True, 'model_files_available': True,
                    'inference_verified': False}
        check('comfy_workflow_and_weights', comfy)
        last = checks[-1]
        if last['passed'] and not last['detail']['model_files_available']:
            last['passed'] = False
    else:
        checks.append({'name': 'quest_intro', 'passed': False, 'error': 'workflow_not_configured'})
    return {'preflight_passed': all(c['passed'] for c in checks),
            'activation_verified': False, 'checks': checks,
            'manual_checks_required': ['runtime outbound network isolation',
                'PAC bridge registration and assistant scope enforcement',
                'verified local model checkpoint and route, if using shot briefs',
                'actual coach lesson and intro render with coach review'],
            'actions_performed': 'read-only inventory and authenticated loopback GETs; no rendering or installation'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    args = parser.parse_args()
    try:
        result = inspect_host(load_config(args.config))
    except Exception as exc:
        result = {'preflight_passed': False, 'activation_verified': False,
                  'checks': [{'name': 'configuration', 'passed': False, 'error': type(exc).__name__}]}
    print(json.dumps(result, indent=2))
    return 0 if result['preflight_passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
