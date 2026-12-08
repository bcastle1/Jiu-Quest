"""Fixed, private Windows media host. Never installs software or grants capacity."""
import argparse
import ctypes
from ctypes import wintypes
import json
import hashlib
import ipaddress
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import uuid

from .comfy import ComfyClient, load_workflow
from .config import load_config
from .setup_host import read_token
from .mcp import MediaAPIError

COMFY_REVISION = "4ff9e843"
MODEL_FILES = {
    "unet_name": ("diffusion_models", "wan2.1_t2v_1.3B_fp16.safetensors"),
    "clip_name": ("text_encoders", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"),
    "vae_name": ("vae", "wan_2.1_vae.safetensors"),
}
MODEL_HASHES = {
    "wan2.1_t2v_1.3B_fp16.safetensors": "be531024cd9018cb5b48c40cfbb6a6191645b1c792eb8bf4f8c1c6e10f924dc5",
    "umt5_xxl_fp8_e4m3fn_scaled.safetensors": "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68",
    "wan_2.1_vae.safetensors": "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
}
EXECUTABLES = ("python", "pythonw", "base_python", "base_pythonw",
               "comfy_python", "ffmpeg", "ffprobe")
PROBES = ("base_control_connected", "media_external_blocked",
          "media_loopback_connected", "comfy_external_blocked")


class HostBlocked(ValueError):
    """A non-sensitive, fixed operator-facing blocker code."""


def require(condition, reason):
    if not condition:
        raise HostBlocked(reason)


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def atomic_json(path, value):
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        temp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def absolute(value):
    path = Path(value)
    require(path.is_absolute() and not str(path).startswith("\\\\"),
            "absolute_local_path_required")
    return path.resolve()


def private_path(root, value, *, directory=False, must_exist=True):
    path = absolute(value)
    require(path.is_relative_to(root) and path != root, "path_outside_private_root")
    if must_exist:
        require(path.is_dir() if directory else path.is_file(), "private_path_missing")
    return path


def manifest_paths(path):
    manifest = absolute(path)
    raw = read_json(manifest)
    require(isinstance(raw, dict), "invalid_host_manifest")
    keys = {"repo", "comfy", "private", "models", "python", "pythonw",
            "base_python", "base_pythonw", "comfy_python", "ffmpeg", "ffprobe"}
    require(not set(raw) - keys, "unsupported_host_manifest_key")
    paths = {key: absolute(raw[key]) for key in
             ("repo", "comfy", "private", "models", *EXECUTABLES)}
    require(paths["private"].is_dir(), "private_root_missing")
    require(manifest == paths["private"] / "executables.json",
            "manifest_must_be_private_executables_json")
    require(not paths["private"].is_relative_to(paths["repo"])
            and not paths["repo"].is_relative_to(paths["private"]),
            "private_root_must_be_outside_repo")
    return paths


def comfy_revision(root):
    git = root / ".git"
    require(git.is_dir(), "comfy_git_checkout_required")
    head = (git / "HEAD").read_text().strip()
    if head.startswith("ref: "):
        ref = head[5:]
        target = (git / ref).resolve()
        require(ref.startswith("refs/") and target.is_relative_to(git.resolve()),
                "invalid_comfy_git_ref")
        if target.is_file():
            head = target.read_text().strip()
        else:
            refs = (git / "packed-refs").read_text().splitlines()
            head = next((line.split(" ")[0] for line in refs
                         if line.endswith(" " + ref)), "")
    require(len(head) == 40 and head.startswith(COMFY_REVISION),
            "comfy_revision_must_be_v0_47_0_4ff9e843")


def validate_host(paths):
    for key in ("repo", "comfy", "private", "models"):
        require(paths[key].is_dir(), key + "_directory_missing")
    for key in EXECUTABLES:
        require(paths[key].is_file(), key + "_executable_missing")
    require((paths["repo"] / "tools/local_media/__main__.py").is_file(),
            "media_source_missing")
    require((paths["comfy"] / "main.py").is_file(), "comfy_source_missing")
    comfy_revision(paths["comfy"])
    root = paths["private"]
    cfg = load_config(private_path(root, root / "config.json"))
    require(cfg.get("comfy_url") == "http://127.0.0.1:8188", "fixed_comfy_loopback_required")
    for key in ("data_root", "input_root"):
        private_path(root, cfg[key], directory=True)
    private_path(root, cfg["admission_file"], must_exist=False)
    private_path(root, cfg["token_file"])
    # Validate the file; never pass its contents through argv, env or logs.
    read_token(cfg["token_file"])
    private_path(root, root / "outbox", directory=True)
    intro = cfg["quest_intro"]
    workflow = private_path(root, intro["workflow"])
    manifest = private_path(root, intro["manifest"])
    graph = load_workflow(workflow, manifest)
    pins = read_json(manifest)["model_inputs"]
    require(len(pins) == len(MODEL_FILES), "fixed_pilot_models_required")
    require({(p["input"], p["filename"]) for p in pins} ==
            {(field, name) for field, (_, name) in MODEL_FILES.items()},
            "fixed_pilot_models_required")
    receipt = read_json(root / "model-install-receipt.json")
    require(receipt.get("schema_version") == 1 and receipt.get("verified") is True,
            "verified_model_receipt_required")
    records = {absolute(item["path"]): item for item in receipt["models"]}
    for folder, name in MODEL_FILES.values():
        model = (paths["models"] / folder / name).resolve()
        require(model.is_relative_to(paths["models"]) and model.is_file()
                and model.stat().st_size > 0, "installed_model_missing")
        recorded = records.get(model, {})
        require(recorded.get("sha256") == MODEL_HASHES[name]
                and type(recorded.get("size_bytes")) is int
                and recorded["size_bytes"] == model.stat().st_size,
                "model_receipt_mismatch")
        with model.open("rb") as stream:
            require(hashlib.file_digest(stream, "sha256").hexdigest() == MODEL_HASHES[name],
                    "installed_model_hash_mismatch")
    return cfg, graph, pins


# Fixed PowerShell source; receipt names are JSON stdin, never command text.
FIREWALL_QUERY = r"""
$ErrorActionPreference = 'Stop'
$names = @($input | Out-String | ConvertFrom-Json)
$rows = @(foreach ($name in $names) {
    foreach ($rule in @(Get-NetFirewallRule -PolicyStore ActiveStore -Name $name -ErrorAction Stop)) {
        $app = @($rule | Get-NetFirewallApplicationFilter)
        $address = $rule | Get-NetFirewallAddressFilter
        $port = $rule | Get-NetFirewallPortFilter
        $interface = $rule | Get-NetFirewallInterfaceFilter
        $type = $rule | Get-NetFirewallInterfaceTypeFilter
        $service = $rule | Get-NetFirewallServiceFilter
        $security = $rule | Get-NetFirewallSecurityFilter
        [pscustomobject]@{
            name = $rule.Name; enabled = [string]$rule.Enabled
            direction = [string]$rule.Direction; action = [string]$rule.Action
            profile = [string]$rule.Profile; programs = @($app.Program)
            remote_addresses = @($address.RemoteAddress)
            local_addresses = @($address.LocalAddress)
            protocol = [string]$port.Protocol
            local_ports = @($port.LocalPort); remote_ports = @($port.RemotePort)
            interfaces = @($interface.InterfaceAlias)
            interface_type = [string]$type.InterfaceType
            service = [string]$service.Service
            authentication = [string]$security.Authentication
            encryption = [string]$security.Encryption
            local_user = [string]$security.LocalUser
            remote_user = [string]$security.RemoteUser
            remote_machine = [string]$security.RemoteMachine
            override = [string]$security.OverrideBlockRules
        }
    }
})
$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore | ForEach-Object {
    [pscustomobject]@{name = [string]$_.Name; enabled = [string]$_.Enabled}
})
ConvertTo-Json -InputObject @{rules=$rows; profiles=$profiles} -Depth 5 -Compress
"""


def active_rules(names):
    system = Path(os.environ["SystemRoot"])
    ps = system / "System32/WindowsPowerShell/v1.0/powershell.exe"
    result = subprocess.run([str(ps), "-NoLogo", "-NoProfile", "-NonInteractive",
                             "-Command", FIREWALL_QUERY],
                            input=json.dumps(names), capture_output=True, text=True,
                            timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
    require(result.returncode == 0, "active_firewall_rules_unavailable")
    return json.loads(result.stdout)


def address_ranges(values):
    """Compare equivalent CIDRs/ranges without accepting loopback coverage."""
    ranges = []
    for value in values:
        if "-" in value:
            first, last = (ipaddress.ip_address(v.strip()) for v in value.split("-", 1))
            require(first.version == last.version and int(first) <= int(last),
                    "invalid_firewall_range")
        else:
            network = ipaddress.ip_network(value, strict=False)
            first, last = network.network_address, network.broadcast_address
        ranges.append((first.version, int(first), int(last)))
    merged = []
    for version, first, last in sorted(ranges):
        if merged and merged[-1][0] == version and first <= merged[-1][2] + 1:
            merged[-1] = (version, merged[-1][1], max(last, merged[-1][2]))
        else:
            merged.append((version, first, last))
    return merged


def validate_isolation(paths):
    receipt = read_json(paths["private"] / "network-isolation.json")
    require(receipt.get("schema_version") == 1 and receipt.get("verified") is True
            and receipt.get("local_only") is True, "network_receipt_required")
    when = receipt.get("verified_at")
    require(type(when) in (int, float) and 0 < when <= time.time() + 60,
            "invalid_network_receipt_time")
    require(all(receipt.get("probes", {}).get(p) is True for p in PROBES),
            "network_probes_required")
    required = {paths[k] for k in EXECUTABLES}
    recorded = {absolute(p) for p in receipt["programs"]}
    require(required <= recorded, "network_receipt_programs_mismatch")
    names = receipt.get("rule_names")
    require(isinstance(names, list) and 1 <= len(names) <= 64
            and all(isinstance(n, str) and n and len(n) <= 256 for n in names)
            and len(set(names)) == len(names), "invalid_firewall_rule_names")
    snapshot = active_rules(names)
    profiles = snapshot["profiles"]
    require({p["name"] for p in profiles} == {"Domain", "Private", "Public"}
            and all(p["enabled"] == "True" for p in profiles),
            "firewall_profiles_must_be_enabled")
    rows = snapshot["rules"]
    expected_ranges = address_ranges([
        "0.0.0.0-126.255.255.255", "128.0.0.0-255.255.255.255", "::/0"])
    require(len(rows) == len(names) and {r["name"] for r in rows} == set(names),
            "firewall_rule_missing")
    covered = set()
    for rule in rows:
        require(rule["enabled"] == "True" and rule["direction"] == "Outbound"
                and rule["action"] == "Block" and rule["profile"] == "Any",
                "firewall_rule_not_active_outbound_block_all_profiles")
        require(all(rule[key] == ["Any"] for key in
                    ("local_addresses", "local_ports", "remote_ports", "interfaces"))
                and all(rule[key] == "Any" for key in
                        ("protocol", "interface_type", "service", "local_user",
                         "remote_user", "remote_machine"))
                and rule["authentication"] == "NotRequired"
                and rule["encryption"] == "NotRequired" and rule["override"] == "False",
                "firewall_rule_has_restricted_filters")
        # Windows may exempt loopback even with an Any outbound block.
        # The mandatory positive loopback receipt above is still required.
        remote = rule["remote_addresses"]
        require(remote == ["Any"] or address_ranges(remote) == expected_ranges,
                "firewall_remote_ranges_mismatch")
        covered.update(absolute(p) for p in rule["programs"])
    require(required <= covered, "firewall_program_coverage_missing")


def child_environment(paths, cfg):
    allowed = {"SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT",
               "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "APPDATA",
               "LOCALAPPDATA", "USERPROFILE", "USERNAME", "NUMBER_OF_PROCESSORS",
               "PROCESSOR_ARCHITECTURE"}
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    private = paths["private"]
    system = Path(os.environ["SystemRoot"])
    env.update({
        "PATH": os.pathsep.join(dict.fromkeys(str(p) for p in
            (paths["ffmpeg"].parent, paths["ffprobe"].parent,
             paths["python"].parent, paths["base_python"].parent,
             paths["comfy_python"].parent, system / "System32", system))),
        "TEMP": str(private / "temp"), "TMP": str(private / "temp"),
        "HF_HOME": str(private / "cache/huggingface"),
        "TORCH_HOME": str(private / "cache/torch"),
        "XDG_CACHE_HOME": str(private / "cache"),
        "PYTHONNOUSERSITE": "1", "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUNBUFFERED": "1", "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1", "HF_DATASETS_OFFLINE": "1",
        "JIUQUEST_MEDIA_TOKEN_FILE": str(cfg["token_file"]),
        "JIUQUEST_MEDIA_URL": "http://127.0.0.1:8190",
        "JIUQUEST_MEDIA_OUTBOX": str(private / "outbox"),
    })
    return env


def commands(paths):
    root = paths["private"]
    comfy = [str(paths["comfy_python"]), str(paths["comfy"] / "main.py"),
             "--listen", "127.0.0.1", "--port", "8188",
             "--base-directory", str(root / "comfy"),
             "--models-directory", str(paths["models"])]
    for flag, folder in (("input", "comfy-input"), ("output", "comfy-output"),
                         ("temp", "comfy-temp"), ("user", "comfy-user")):
        comfy.extend(["--" + flag + "-directory", str(root / folder)])
    comfy.extend(["--offline", "--disable-all-custom-nodes", "--disable-auto-launch",
                  "--disable-metadata", "--disable-assets", "--reserve-vram", "2"])
    media = [str(paths["python"]), "-m", "tools.local_media",
             "--config", str(root / "config.json")]
    return {"comfy": comfy, "api": media + ["serve", "--port", "8190"],
            "worker": media + ["work"]}


def runtime_file(runtime, name):
    return private_path(runtime.parent, runtime / name, must_exist=False)


class HostLock:
    """Persistent lock file; the OS, not the status JSON, owns the lock."""
    def __init__(self, path):
        self.path = path
        self.stream = None

    def acquire(self):
        import msvcrt
        self.stream = self.path.open("a+b")
        self.stream.seek(0, 2)
        if self.stream.tell() == 0:
            self.stream.write(b"0")
            self.stream.flush()
        self.stream.seek(0)
        try:
            msvcrt.locking(self.stream.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            self.close()
            return False
        return True

    def close(self):
        if self.stream:
            self.stream.close()
            self.stream = None


def contain_current_process():
    """Keep this handle open until process exit, which also kills descendants."""
    class Basic(ctypes.Structure):
        _fields_ = [("process_time", ctypes.c_longlong), ("job_time", ctypes.c_longlong),
                    ("flags", wintypes.DWORD), ("min_ws", ctypes.c_size_t),
                    ("max_ws", ctypes.c_size_t), ("process_limit", wintypes.DWORD),
                    ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                    ("scheduling", wintypes.DWORD)]

    class Extended(ctypes.Structure):
        _fields_ = [("basic", Basic), ("io", ctypes.c_ulonglong * 6),
                    ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                    ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t)]

    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    api.CreateJobObjectW.restype = wintypes.HANDLE
    api.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int,
                                            ctypes.c_void_p, wintypes.DWORD]
    api.SetInformationJobObject.restype = wintypes.BOOL
    api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    api.AssignProcessToJobObject.restype = wintypes.BOOL
    api.GetCurrentProcess.restype = wintypes.HANDLE
    api.GetCurrentProcess.argtypes = []
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    api.CloseHandle.restype = wintypes.BOOL
    handle = api.CreateJobObjectW(None, None)
    require(bool(handle), "windows_job_creation_failed")
    limits = Extended()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (api.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits))
            and api.AssignProcessToJobObject(handle, api.GetCurrentProcess())):
        api.CloseHandle(handle)
        raise HostBlocked("windows_job_containment_failed")
    return handle  # Deliberately not closed while this process can create children.


def lock_is_held(runtime):
    path = runtime_file(runtime, "host.lock")
    if not path.is_file():
        return False
    lock = HostLock(path)
    try:
        return not lock.acquire()
    finally:
        lock.close()


def status(runtime):
    try:
        result = read_json(runtime_file(runtime, "status.json"))
    except (OSError, ValueError):
        result = {"state": "stopped"}
    running = lock_is_held(runtime)
    if not running:
        result["state"] = "stopped"
    result["supervisor_running"] = running
    return result


def stop_requested(runtime, run_id):
    try:
        return read_json(runtime_file(runtime, "stop.json")).get("run_id") == run_id
    except (OSError, ValueError, AttributeError):
        return False


def stop(runtime):
    current = status(runtime)
    if not current["supervisor_running"]:
        return current
    require(isinstance(current.get("run_id"), str), "supervisor_starting_retry_stop")
    atomic_json(runtime_file(runtime, "stop.json"), {"run_id": current["run_id"]})
    deadline = time.monotonic() + 30
    while lock_is_held(runtime) and time.monotonic() < deadline:
        time.sleep(0.2)
    return status(runtime)


def port_free(port):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))


def run(paths):
    root = paths["private"]
    runtime = private_path(root, root / "runtime", must_exist=False)
    runtime.mkdir(exist_ok=True)
    lock = HostLock(runtime_file(runtime, "host.lock"))
    require(lock.acquire(), "media_host_already_running")
    children = {}
    run_id = str(uuid.uuid4())
    record = {"run_id": run_id, "supervisor_pid": os.getpid(), "state": "starting",
              "children": {}, "capacity_managed_by_supervisor": False,
              "pac_registration_managed_by_supervisor": False}
    exit_code = 1
    job_handle = None

    def publish(state):
        record.update(state=state, updated_at=time.time(),
                      children={name: {"pid": p.pid, "exit_code": p.poll()}
                                for name, p in children.items()})
        atomic_json(runtime_file(runtime, "status.json"), record)

    try:
        publish("validating")
        cfg, graph, pins = validate_host(paths)
        # Contain the firewall query and all later descendants as well.
        job_handle = contain_current_process()
        validate_isolation(paths)
        for port in (8188, 8190):
            port_free(port)
        for folder in ("logs", "temp", "cache", "comfy", "comfy-input",
                       "comfy-output", "comfy-temp", "comfy-user"):
            private_path(root, root / folder, must_exist=False).mkdir(exist_ok=True)
        env = child_environment(paths, cfg)

        def launch(name):
            log_path = private_path(root, root / "logs" / (name + ".log"), must_exist=False)
            with log_path.open("ab") as log:
                children[name] = subprocess.Popen(
                    commands(paths)[name], cwd=str(paths["comfy"] if name == "comfy" else paths["repo"]),
                    env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW, close_fds=True)
            publish("starting")

        def wait_ready(check):
            deadline = time.monotonic() + 180
            while time.monotonic() < deadline:
                if stop_requested(runtime, run_id):
                    return False
                require(all(p.poll() is None for p in children.values()), "child_exited")
                try:
                    check()
                    return True
                except (OSError, ValueError, RuntimeError, MediaAPIError):
                    time.sleep(0.5)
            raise HostBlocked("child_startup_timeout")

        def comfy_ready():
            schemas = ComfyClient("http://127.0.0.1:8188", timeout=2)._json("/object_info")
            for node in graph.values():
                require(node["class_type"] in schemas, "comfy_node_missing")
            for pin in pins:
                schema = schemas[graph[pin["node"]]["class_type"]].get("input", {})
                field = {**schema.get("required", {}), **schema.get("optional", {})}.get(pin["input"])
                require(isinstance(field, list) and field and isinstance(field[0], list)
                        and pin["filename"] in field[0], "comfy_model_not_available")

        def api_ready():
            from .mcp import MediaClient
            health = MediaClient("http://127.0.0.1:8190", read_token(cfg["token_file"]), timeout=2).call("/health")
            require(health.get("service") == "jiuquest-media"
                    and health.get("local_only") is True, "unexpected_media_api")

        launch("comfy")
        if not wait_ready(comfy_ready):
            exit_code = 0
            return exit_code
        launch("api")
        if not wait_ready(api_ready):
            exit_code = 0
            return exit_code
        launch("worker")
        publish("running")
        while not stop_requested(runtime, run_id):
            require(all(p.poll() is None for p in children.values()), "child_exited")
            time.sleep(0.5)
        exit_code = 0
    except Exception as exc:
        # Never include exception text, configuration, prompts or credentials.
        record["failure"] = str(exc) if isinstance(exc, HostBlocked) else type(exc).__name__
    finally:
        publish("stopping")
        for process in reversed(list(children.values())):
            if process.poll() is None:
                process.terminate()
        for process in children.values():
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        record["exit_code"] = exit_code
        publish("stopped")
        lock.close()
        # Do not close job_handle here: this supervisor is itself a member.
        # Interpreter exit closes it and kills any surviving FFmpeg descendants.
    return exit_code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("command", choices=("run", "status", "stop"))
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Windows only")
    try:
        paths = manifest_paths(args.manifest)
        runtime = private_path(paths["private"], paths["private"] / "runtime", must_exist=False)
        if args.command == "run":
            return run(paths)
        result = stop(runtime) if args.command == "stop" else status(runtime)
        print(json.dumps(result, indent=2))
        return 0 if args.command == "status" or not result["supervisor_running"] else 1
    except Exception as exc:
        print(json.dumps({"state": "blocked", "error": str(exc) if isinstance(exc, HostBlocked) else type(exc).__name__}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
