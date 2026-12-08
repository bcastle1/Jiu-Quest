import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from tools.local_media.doctor import inspect_host


class DoctorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.cfg = {'input_root': str(self.root), 'admission_file': str(self.root / 'missing.json')}

    def test_missing_dependencies_are_actionable_and_never_activate(self):
        with patch('tools.local_media.doctor.command', side_effect=FileNotFoundError), \
             patch('tools.local_media.doctor.MediaClient.from_env', side_effect=ValueError('SECRET')):
            report = inspect_host(self.cfg)
        self.assertFalse(report['preflight_passed'])
        self.assertFalse(report['activation_verified'])
        self.assertNotIn('SECRET', json.dumps(report))
        self.assertEqual({c['name'] for c in report['checks'] if not c['passed']},
                         {'ffprobe', 'ffmpeg_h264', 'ffmpeg_captions', 'rtx_5080', 'media_capacity', 'private_api', 'quest_intro'})

    def test_installed_nodes_do_not_mean_weights_are_available(self):
        self.cfg['quest_intro'] = {'workflow': '/unused', 'manifest': str(self.root / 'manifest.json')}
        (self.root / 'manifest.json').write_text(json.dumps({'model_inputs': [
            {'node': '1', 'input': 'unet_name', 'filename': 'wan.safetensors'}]}))
        with patch('tools.local_media.doctor.command', return_value='libx264 subtitles RTX 5080'), \
             patch('tools.local_media.doctor.admitted', return_value=True), \
             patch('tools.local_media.doctor.MediaClient.from_env') as api, \
             patch('tools.local_media.doctor.load_workflow', return_value={'1': {'class_type': 'UNETLoader'}}), \
             patch('tools.local_media.doctor.ComfyClient') as comfy:
            api.return_value.call.return_value = {'service': 'jiuquest-media', 'local_only': True}
            comfy.return_value._json.return_value = {'UNETLoader': {'input': {'required': {'unet_name': [['different.safetensors']]}}}}
            report = inspect_host(self.cfg)
            api.return_value.call.assert_called_once_with('/health')
            comfy.return_value._json.assert_called_once_with('/object_info')
            comfy.return_value.submit.assert_not_called()
        self.assertFalse(report['preflight_passed'])
        self.assertEqual(report['checks'][-1]['detail']['missing_model_files'], ['wan.safetensors'])

    def test_successful_inventory_still_requires_real_host_acceptance(self):
        self.cfg['quest_intro'] = {'workflow': '/unused', 'manifest': str(self.root / 'manifest.json')}
        (self.root / 'manifest.json').write_text('{"model_inputs":[]}')
        with patch('tools.local_media.doctor.command', return_value='libx264 subtitles RTX 5080'), \
             patch('tools.local_media.doctor.admitted', return_value=True), \
             patch('tools.local_media.doctor.MediaClient.from_env') as api, \
             patch('tools.local_media.doctor.load_workflow', return_value={'1': {'class_type': 'Node'}}), \
             patch('tools.local_media.doctor.ComfyClient') as comfy:
            api.return_value.call.return_value = {'service': 'jiuquest-media', 'local_only': True}
            comfy.return_value._json.return_value = {'Node': {}}
            report = inspect_host(self.cfg)
        self.assertTrue(report['preflight_passed'])
        self.assertFalse(report['activation_verified'])
        self.assertGreater(len(report['manual_checks_required']), 0)
