"""Pure host-boundary tests; no Windows process launch or firewall mutation."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools.local_media import windows_host as host


class WindowsHostTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.paths = {key: base / key for key in
                      ("repo", "comfy", "private", "models", *host.EXECUTABLES)}
        for key in ("repo", "comfy", "private", "models"):
            self.paths[key].mkdir()
        for key in host.EXECUTABLES:
            self.paths[key].touch()
        self.root = self.paths["private"]

    def write(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")

    def isolation(self):
        self.write(self.root / "network-isolation.json", {
            "schema_version": 1, "verified": True, "local_only": True,
            "verified_at": 1,
            "programs": [str(self.paths[k]) for k in host.EXECUTABLES],
            "rule_names": ["private-rule"],
            "probes": {key: True for key in host.PROBES},
        })
        snapshot = {
            "profiles": [{"name": p, "enabled": "True"} for p in
                         ("Domain", "Private", "Public")],
            "rules": [{"name": "private-rule", "enabled": "True",
                       "direction": "Outbound", "action": "Block", "profile": "Any",
                       "programs": [str(self.paths[k]) for k in host.EXECUTABLES],
                       "remote_addresses": ["0.0.0.0-126.255.255.255",
                                            "128.0.0.0/1", "::/0"]}],
        }
        rule = snapshot["rules"][0]
        rule.update({key: ["Any"] for key in
                     ("local_addresses", "local_ports", "remote_ports", "interfaces")})
        rule.update({key: "Any" for key in
                     ("protocol", "interface_type", "service", "local_user",
                      "remote_user", "remote_machine")})
        rule.update(authentication="NotRequired", encryption="NotRequired", override="False")
        return snapshot

    def test_exact_three_commands_and_private_comfy_paths(self):
        commands = host.commands(self.paths)
        self.assertEqual(set(commands), {"comfy", "api", "worker"})
        self.assertEqual(commands["worker"][-1], "work")
        self.assertEqual(commands["api"][-3:], ["serve", "--port", "8190"])
        comfy = commands["comfy"]
        self.assertEqual(comfy[comfy.index("--listen") + 1], "127.0.0.1")
        for flag in ("--base-directory", "--input-directory", "--output-directory",
                     "--temp-directory", "--user-directory"):
            self.assertTrue(Path(comfy[comfy.index(flag) + 1]).is_relative_to(self.root))
        self.assertIn("--disable-all-custom-nodes", comfy)
        self.assertIn("--offline", comfy)
        self.assertNotIn("--enable-cors-header", comfy)

    def test_environment_excludes_inherited_secrets_and_endpoint_overrides(self):
        with patch.dict(os.environ, {
            "SystemRoot": str(self.paths["repo"]),
            "JIUQUEST_MEDIA_TOKEN": "do-not-inherit",
            "OPENAI_API_KEY": "do-not-inherit",
            "PYTHONPATH": "unreviewed",
            "JIUQUEST_MEDIA_URL": "http://remote.example",
        }, clear=True):
            env = host.child_environment(self.paths, {"token_file": self.root / "token"})
        self.assertNotIn("JIUQUEST_MEDIA_TOKEN", env)
        self.assertNotIn("OPENAI_API_KEY", env)
        self.assertNotIn("PYTHONPATH", env)
        self.assertEqual(env["JIUQUEST_MEDIA_URL"], "http://127.0.0.1:8190")
        self.assertEqual(env["JIUQUEST_MEDIA_TOKEN_FILE"], str(self.root / "token"))

    def test_isolation_accepts_equivalent_normalized_ranges(self):
        snapshot = self.isolation()
        with patch.object(host, "active_rules", return_value=snapshot):
            host.validate_isolation(self.paths)

    def test_any_remote_block_still_requires_positive_loopback_receipt(self):
        snapshot = self.isolation()
        snapshot["rules"][0]["remote_addresses"] = ["Any"]
        with patch.object(host, "active_rules", return_value=snapshot):
            host.validate_isolation(self.paths)
            receipt_path = self.root / "network-isolation.json"
            receipt = host.read_json(receipt_path)
            receipt["probes"]["media_loopback_connected"] = False
            self.write(receipt_path, receipt)
            with self.assertRaisesRegex(host.HostBlocked, "network_probes_required"):
                host.validate_isolation(self.paths)

    def test_any_remote_block_keeps_other_firewall_requirements(self):
        for field, value in (("remote_ports", ["443"]), ("action", "Allow"),
                             ("remote_addresses", ["Any", "::/0"])):
            with self.subTest(field=field):
                snapshot = self.isolation()
                snapshot["rules"][0]["remote_addresses"] = ["Any"]
                snapshot["rules"][0][field] = value
                with patch.object(host, "active_rules", return_value=snapshot):
                    with self.assertRaises((host.HostBlocked, ValueError)):
                        host.validate_isolation(self.paths)

    def test_isolation_requires_enabled_profiles_all_programs_and_ranges(self):
        for problem in ("disabled_profile", "missing_program", "loopback_block", "ipv6_gap", "restricted_port"):
            with self.subTest(problem=problem):
                snapshot = self.isolation()
                if problem == "disabled_profile":
                    snapshot["profiles"][0]["enabled"] = "False"
                elif problem == "missing_program":
                    snapshot["rules"][0]["programs"].pop()
                elif problem == "loopback_block":
                    snapshot["rules"][0]["remote_addresses"] = ["0.0.0.0/0", "::/0"]
                elif problem == "ipv6_gap":
                    snapshot["rules"][0]["remote_addresses"].pop()
                else:
                    snapshot["rules"][0]["remote_ports"] = ["443"]
                with patch.object(host, "active_rules", return_value=snapshot):
                    with self.assertRaises(host.HostBlocked):
                        host.validate_isolation(self.paths)

    def test_stale_status_and_stop_request_cannot_claim_or_stop_new_run(self):
        runtime = self.root / "runtime"
        self.write(runtime / "status.json", {"state": "running", "run_id": "old"})
        self.write(runtime / "stop.json", {"run_id": "old"})
        with patch.object(host, "lock_is_held", return_value=False):
            self.assertEqual(host.status(runtime)["state"], "stopped")
        self.assertFalse(host.stop_requested(runtime, "new"))
        self.assertTrue(host.stop_requested(runtime, "old"))

    def test_private_path_rejects_outside_root(self):
        with self.assertRaises(host.HostBlocked):
            host.private_path(self.root, self.paths["repo"], must_exist=False)

    def test_manifest_rejects_agent_supplied_commands(self):
        raw = {key: str(value) for key, value in self.paths.items()}
        raw["command"] = ["arbitrary"]
        self.write(self.root / "executables.json", raw)
        with self.assertRaises(host.HostBlocked):
            host.manifest_paths(self.root / "executables.json")

    def test_model_receipt_is_checked_against_actual_bytes(self):
        repo = self.paths["repo"]
        (repo / "tools/local_media").mkdir(parents=True)
        (repo / "tools/local_media/__main__.py").touch()
        comfy = self.paths["comfy"]
        (comfy / "main.py").touch()
        (comfy / ".git").mkdir()
        (comfy / ".git/HEAD").write_text("4ff9e843" + "0" * 32)
        for folder in ("state", "inputs", "outbox"):
            (self.root / folder).mkdir()
        token = self.root / "token"
        token.write_text("x" * 40)
        pins, receipts, hashes = [], [], {}
        for field, (folder, name) in host.MODEL_FILES.items():
            path = self.paths["models"] / folder / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b"verified fixture")
            hashes[name] = hashlib.sha256(path.read_bytes()).hexdigest()
            pins.append({"input": field, "filename": name, "node": "1"})
            receipts.append({"path": str(path), "sha256": hashes[name],
                             "size_bytes": path.stat().st_size})
        self.write(self.root / "model-install-receipt.json",
                   {"schema_version": 1, "verified": True, "models": receipts})
        self.write(self.root / "workflow.json", {})
        self.write(self.root / "workflow.manifest.json", {"model_inputs": pins})
        self.write(self.root / "config.json", {
            "local_only": True, "data_root": str(self.root / "state"),
            "input_root": str(self.root / "inputs"),
            "admission_file": str(self.root / "capacity.json"),
            "token_file": str(token), "comfy_url": "http://127.0.0.1:8188",
            "quest_intro": {"workflow": str(self.root / "workflow.json"),
                            "manifest": str(self.root / "workflow.manifest.json")},
        })
        with patch.object(host, "MODEL_HASHES", hashes), patch.object(host, "load_workflow", return_value={}):
            host.validate_host(self.paths)
            Path(receipts[0]["path"]).write_bytes(b"tampered fixture")
            with self.assertRaises(host.HostBlocked):
                host.validate_host(self.paths)


if __name__ == "__main__":
    unittest.main()
