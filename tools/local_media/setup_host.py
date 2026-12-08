"""Create private pilot configuration; no installation or runtime activation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil


def prepare(root):
    supplied = Path(root).expanduser()
    if not supplied.is_absolute():
        raise ValueError('private_root_must_be_absolute')
    root = supplied.resolve()
    repo = Path(__file__).resolve().parents[2]
    if root.is_relative_to(repo):
        raise ValueError('private_root_must_be_outside_the_repository')
    # Refuse an existing path: never rotate a live credential or overwrite jobs.
    root.mkdir(mode=0o700, parents=False, exist_ok=False)
    try:
        for name in ['inputs', 'state', 'outbox', 'workflows']:
            (root / name).mkdir(mode=0o700)
        token_path = root / 'service-token.txt'
        with token_path.open('x', encoding='utf-8') as stream:
            os.chmod(token_path, 0o600)
            stream.write(secrets.token_urlsafe(48) + '\n')
        source = Path(__file__).parent / 'workflows'
        workflow_name = 'wan21-1_3b-480p.api.json'
        manifest_name = 'wan21-1_3b-480p.manifest.json'
        workflow = root / 'workflows' / workflow_name
        manifest = root / 'workflows' / manifest_name
        shutil.copyfile(source / workflow_name, workflow)
        shutil.copyfile(source / manifest_name, manifest)
        if hashlib.sha256(workflow.read_bytes()).hexdigest() != json.loads(manifest.read_text())['workflow_sha256']:
            raise ValueError('bundled_workflow_hash_mismatch')
        cfg = {'local_only': True, 'data_root': str(root / 'state'),
               'input_root': str(root / 'inputs'), 'admission_file': str(root / 'media-capacity.json'),
               'token_file': str(token_path), 'comfy_url': 'http://127.0.0.1:8188',
               'quest_intro': {'workflow': str(workflow), 'manifest': str(manifest)}}
        config_path = root / 'config.json'
        with config_path.open('x', encoding='utf-8') as stream:
            os.chmod(config_path, 0o600)
            stream.write(json.dumps(cfg, indent=2) + '\n')
    except Exception:
        # All contents were created by this call in its exclusive new directory.
        shutil.rmtree(root)
        raise
    return {'config_path': str(config_path), 'token_file': str(token_path),
            'outbox': str(root / 'outbox'), 'installed': False, 'activated': False,
            'capacity_granted': False,
            'permissions': 'Restrict this directory to the service account using Windows ACLs before activation.' if os.name == 'nt' else 'Private directory 0700, credential/config files 0600.'}


def read_token(path):
    path = Path(path)
    if not path.is_absolute() or not path.is_file():
        raise ValueError('service_token_file_must_be_an_absolute_existing_file')
    try:
        with path.open('r', encoding='utf-8') as stream:
            token = stream.read(4097).strip()
    except (OSError, UnicodeError):
        raise ValueError('private_service_token_file_is_unreadable') from None
    if not 32 <= len(token) <= 4096 or any(c.isspace() for c in token):
        raise ValueError('invalid_private_service_token_file')
    return token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, help='New private directory outside the repository; parent must exist')
    args = parser.parse_args()
    print(json.dumps(prepare(args.root), indent=2))


if __name__ == '__main__':
    main()
