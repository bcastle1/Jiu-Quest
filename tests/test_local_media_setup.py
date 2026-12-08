import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools.local_media.config import load_config
from tools.local_media.mcp import MediaClient
from tools.local_media.server import create_server
from tools.local_media.setup_host import prepare, read_token
from tools.local_media.store import Store


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'private'

    def test_private_setup_is_complete_but_never_activates_or_grants_capacity(self):
        receipt = prepare(self.path)
        cfg = load_config(receipt['config_path'])
        token = read_token(receipt['token_file'])
        self.assertGreaterEqual(len(token), 32)
        self.assertNotIn(token, json.dumps(receipt))
        self.assertFalse(receipt['activated'])
        self.assertFalse(receipt['installed'])
        self.assertFalse(Path(cfg['admission_file']).exists())
        for name in ['state', 'inputs', 'outbox', 'workflows']:
            self.assertTrue((self.path / name).is_dir())
        if os.name != 'nt':
            self.assertEqual(self.path.stat().st_mode & 0o777, 0o700)
            self.assertEqual(Path(receipt['token_file']).stat().st_mode & 0o777, 0o600)
        with patch.dict(os.environ, {'JIUQUEST_MEDIA_TOKEN': '', 'JIUQUEST_MEDIA_TOKEN_FILE': receipt['token_file']}):
            self.assertEqual(MediaClient.from_env().token, token)
        server = create_server(Store(cfg['data_root']), cfg, port=0)
        self.addCleanup(server.server_close)
        self.assertEqual(server.server_address[0], '127.0.0.1')

    def test_repeated_setup_preserves_existing_credentials_and_state(self):
        receipt = prepare(self.path)
        before = Path(receipt['token_file']).read_bytes()
        with self.assertRaises(FileExistsError):
            prepare(self.path)
        self.assertEqual(Path(receipt['token_file']).read_bytes(), before)

    def test_bad_bundle_rolls_back_only_the_new_private_directory(self):
        with patch('tools.local_media.setup_host.shutil.copyfile', side_effect=OSError('missing source')):
            with self.assertRaises(OSError):
                prepare(self.path)
        self.assertFalse(self.path.exists())

    def test_no_relative_or_repository_destination_and_no_bad_tokens(self):
        with self.assertRaisesRegex(ValueError, 'absolute'):
            prepare('relative')
        repo = Path(__file__).resolve().parents[1]
        with self.assertRaisesRegex(ValueError, 'outside'):
            prepare(repo / 'public' / 'private-media')
        secret = Path(self.temp.name) / 'bad.txt'
        secret.write_text('too short')
        with self.assertRaisesRegex(ValueError, 'invalid_private'):
            read_token(secret)
