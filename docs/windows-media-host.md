# Windows private media host

`tools.local_media.windows_host` supervises exactly three processes: ComfyUI,
the loopback media API, and one durable queue worker. It neither grants capacity
nor registers a PAC bridge. It accepts only an operator-owned path manifest;
there is no configurable command, extra child, or agent-facing shell.

## Prepare the private host

Install dependencies separately. Restrict the private root, executable manifest,
model receipts and logs to the Windows account running the host. Keep both the
private root and repository outside one another. Do not grant agents write access
to this configuration or to executable/model directories.

Create `PRIVATE/executables.json` using actual absolute paths (forward slashes
are valid Windows JSON):

```json
{
  "repo": "D:/JiuQuest/repo",
  "comfy": "D:/JiuQuest/ComfyUI",
  "private": "D:/JiuQuest/private",
  "models": "D:/JiuQuest/models",
  "python": "D:/JiuQuest/media-venv/Scripts/python.exe",
  "pythonw": "D:/JiuQuest/media-venv/Scripts/pythonw.exe",
  "base_python": "D:/JiuQuest/Python/python.exe",
  "base_pythonw": "D:/JiuQuest/Python/pythonw.exe",
  "comfy_python": "D:/JiuQuest/gpu-venv/Scripts/python.exe",
  "ffmpeg": "D:/JiuQuest/ffmpeg/bin/ffmpeg.exe",
  "ffprobe": "D:/JiuQuest/ffmpeg/bin/ffprobe.exe"
}
```

The existing `PRIVATE/config.json` must use its private `token_file`, input/state
paths and the pinned Wan workflow/manifest. `PRIVATE/outbox` must already exist.
ComfyUI must be the v0.47.0 Git checkout at commit `4ff9e843…`. The fixed command
uses `127.0.0.1:8188`, private base/input/output/temp/user directories, the declared
model directory, offline mode, no custom nodes, no browser launch, no metadata,
no assets and a 2 GiB VRAM reserve. The API binds `127.0.0.1:8190`.

Media Studio input versions are stored under the private state directory's `assets` subtree, not in the repository, OneDrive or public input folder. The loopback API accepts them only as authenticated, size/hash-verified 32768-byte chunks and atomically preserves each ID/hash version. The media service never downloads a Studio source; only the separately authorized PAC parent transport may feed those chunks. Treat staged inputs as private project data when setting ACLs, backup and retention.

Before activation, an operator must provide two receipts from actual checks:

- `PRIVATE/model-install-receipt.json`: `{"schema_version":1,"verified":true,"models":[{"path":"ABSOLUTE_MODEL","sha256":"FULL_SHA256","size_bytes":123}]}`.
  Include all three fixed files under `models/diffusion_models`,
  `models/text_encoders` and `models/vae`. Each `run` rehashes actual bytes against
  the canonical hashes in the helper and checks recorded sizes. Status/stop do
  not rehash weights.
- `PRIVATE/network-isolation.json`: `schema_version:1`, `verified:true`,
  `local_only:true`, a real Unix `verified_at`, `programs` containing all seven
  executable paths above, and `rule_names` naming their installed outbound
  firewall rules. `probes` must record true for `base_control_connected`,
  `media_external_blocked`, `media_loopback_connected` and
  `comfy_external_blocked`.

The helper rechecks those named rules in Windows Firewall's ActiveStore before
starting children. All profiles must be enabled, all seven executables covered,
and rules must block outbound traffic on all profiles without protocol, port,
interface, service, local-address or security restrictions. Remote addresses
must either be exactly `Any`, or cover exactly
`0.0.0.0-126.255.255.255`, `128.0.0.0-255.255.255.255` and `::/0`
(equivalent normalized ranges are accepted). Some Windows versions reject the
explicit ranges. An `Any` block is accepted only with all mandatory successful
network probes, including actual positive IPv4 loopback reachability under the
installed rules. Do not infer loopback exemption from the rule's address field:
prove it on the target host and record the result before activation. The helper never creates rules,
changes global profiles or manufactures a receipt. A receipt is an operator
record; it is not an independent firewall attestation or ongoing egress probe.

## Run and inspect

From the repository root in PowerShell, with actual paths:

```powershell
$manifest = 'D:/JiuQuest/private/executables.json'
$paths = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
& $paths.base_python -m tools.local_media.windows_host --manifest $manifest run
```

Use another terminal for `status` or `stop` in place of `run`. Status comes from
`PRIVATE/runtime/status.json` plus the live kernel lock, so a stale PID cannot
claim a live supervisor. Stop writes a request for the current run ID and waits
up to 30 seconds; repeat status if validation or shutdown is still in progress.
It never kills a PID read from disk. Child stdout/stderr append only to
`PRIVATE/logs/{comfy,api,worker}.log`. The token value is never put in command
arguments or child environment: only its private file path is supplied.
Inherited cloud credentials, token values and Python-path overrides are omitted.

All descendants belong to a Windows kill-on-close Job Object. If any child exits,
the entire group stops; a worker is never restarted over a surviving FFmpeg
process. Windows releases the persistent kernel lock after a crash and kills
remaining descendants. Existing SQLite jobs, inputs, outbox and capacity grants
are preserved. Interrupted work uses the existing worker recovery rules,
including `outcome_unknown`; inspect/reconcile it rather than resubmitting.

## Optional per-user logon task

After a successful supervised foreground check, the operator can register this
non-elevated interactive task. It stores no password and starts only for that
signed-in user. It restarts the whole group at most three times after failure,
one minute apart; a requested normal stop exits successfully.

```powershell
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $paths.base_pythonw -WorkingDirectory $paths.repo -Argument ('-m tools.local_media.windows_host --manifest "' + $manifest + '" run')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'JiuQuest Private Media' -Action $action -Trigger $trigger -Principal $principal -Settings $settings
```

Registration does not start the task immediately. Stop a foreground instance
before explicitly starting the task or signing in again. Use the helper's
`stop` for normal shutdown; disable the scheduled task to prevent the next logon
start. Do not add an unreviewed bridge command to this host. PAC bridge identity,
scope checks, capacity admission and coach review remain separate requirements.

Focused checks: `python -m unittest discover -s tests -p 'test_local_media_windows_host.py' -v`.
These test configuration, canonical-model verification, fixed commands and
receipt boundaries; they do not exercise Windows Job Objects, firewall policy,
Task Scheduler, GPU inference or real host activation.
