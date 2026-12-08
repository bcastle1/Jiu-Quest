# Private JiuQuest media worker

This is an implemented first slice, not a live PAC deployment. It provides an
authenticated local job API, durable single-worker queue, source-preserving coach
MP4 export, optional SAM 2.1 overlays, a ComfyUI adapter, and a local stdio MCP
connection. Nothing in the public web app calls a workstation or holds its token.

For measured installation and render results, see the [8 December 2026 RTX 5080 host acceptance record](local-media-host-acceptance-2026-12-08.md). PAC enrollment and end-to-end acceptance remain pending in that record.

## What works and what remains

| Capability | Implementation | Host acceptance still required |
| --- | --- | --- |
| Coach lesson | Original frames and timing, supplied captions, original narration, optional local music; FFprobe and SHA256 evidence | One real coach clip and coach review |
| Athlete illustration | SAM 2.1 helper with local checkpoint, two explicit athlete seeds, corrections, complete source-matched overlays | CUDA/SAM installation, actual masks and overlap review |
| Quest intro | Trusted API workflow, bounded prompt/seed/frames, single Comfy submission and MP4 retrieval | Installed ComfyUI, weights, reviewed API workflow and measured render |
| Shot brief | Configured local OpenAI-compatible model endpoint; no fallback | Verified local Kimi or another local model, checkpoint identity and capacity |
| PAC agent tools | MCP start/status/cancel/result/fetch/brief, verified local MP4 retrieval, and host-only verified asset staging | Register through PAC's authenticated local bridge with scoped identity; see `media-studio-local.md` |
| Music generation, Whisper, Blender, Wan Animate | Not implemented in this slice | Separate workflow installation and acceptance |

Generated intros are atmosphere, not verified technique demonstrations. The coach
workflow illustrates recorded movement; SAM does not reconstruct biomechanics.
Every completed output remains a draft requiring the applicable human review; instructional coach outputs still require coach review. There is no app
publication or automatic upload step.

## Shared Media Studio edits

The separate `media_edit` job kind consumes only staged asset IDs plus exact SHA256 values and renders typed trim/split/reorder/join, timed caption/title and bounded audio operations. It never accepts caller paths, URLs or FFmpeg expressions. See [Local Media Studio edit and PAC transport contract](media-studio-local.md) for the exact request/result schema, staging protocol, limits and required Core rollout dependency. This repository implements the real local renderer and authenticated loopback staging; it does not deploy or enroll the PAC input transport.

## Host preparation

Start with one RTX 5080 workstation. Use Python 3.11+ and an existing FFmpeg build
with FFprobe, libx264, and the subtitles/libass filter. The baseline queue and
caption export use only Python's standard library. For SAM, install a reviewed
SAM2 revision, compatible local PyTorch/CUDA, numpy and Pillow; download and hash
the matching SAM 2.1 checkpoint during installation. No helper downloads weights.

Install ComfyUI and model weights separately, recording code/node revisions and
weight hashes. Keep ComfyUI on `127.0.0.1:8188` and the media API on
`127.0.0.1:8190`. Block runtime outbound network access for the media/model
processes after installation. Installed Python nodes and a loopback model server
can themselves make outbound calls: URL validation is not a sandbox.

Keep inputs, outputs, SQLite state, private configuration and credentials outside
the repository and `public/`. Restrict their OS permissions to the service account.
The single API token is a service boundary, not a tenant system: the authenticated
PAC bridge must enforce assistant/user/project permissions before calling it.
Do not publish this API, enable browser CORS, or forward it through the public app.

## Private configuration

To prepare a new private host directory without manually handling a credential:

```sh
python3 -m tools.local_media.setup_host --root /private/jiuquest
```

Use an absolute path outside the repository whose parent already exists. On
Windows replace `python3` with the installed Python command and choose a private
service-account directory. This writes a generated service-token file, config,
input/state/outbox directories and the pinned starter workflow. It does not
download packages or weights, grant capacity, start services or register PAC.
It refuses existing directories so repeating setup cannot rotate a live token
or overwrite jobs. Windows ACLs must restrict the private root to its service
account before activation. The returned receipt contains paths and no secret.

Alternatively, create an operator JSON file outside the repository. Replace these example paths
with absolute host paths (Windows JSON paths can use forward slashes):

```json
{
  "local_only": true,
  "data_root": "/private/jiuquest/state",
  "input_root": "/private/jiuquest/inputs",
  "admission_file": "/private/jiuquest/media-capacity.json",
  "comfy_url": "http://127.0.0.1:8188",
  "quest_intro": {
    "workflow": "/private/jiuquest/wan-intro.api.json",
    "manifest": "/private/jiuquest/wan-intro.manifest.json"
  }
}
```

Copy the bundled `tools/local_media/workflows/wan21-1_3b-480p.api.json` and matching
manifest into those private workflow paths, or omit `quest_intro` until installed.
Coach exports work independently. Set `JIUQUEST_MEDIA_TOKEN` to a securely generated service secret
of at least 32 non-whitespace characters using the host's private environment.
Never put the value in Git, a prompt, frontend build variables, or logs. The setup
command instead sets `token_file` in the private config; the API reads that file
if no token environment override is set.

From the repository root, start two supervised processes:

```sh
python3 -m tools.local_media --config /private/jiuquest/config.json serve
python3 -m tools.local_media --config /private/jiuquest/config.json work
```

On Windows use the installed Python executable, for example `py -3.12`, in place
of `python3`. The optional [Windows private host supervisor](windows-media-host.md)
runs ComfyUI, this API and one worker with private logs, validated installation
receipts and bounded Task Scheduler recovery. A process lock prevents two
workers consuming this queue, including after a crash.

## Capacity admission

The queue starts paused. The existing host scheduler or an operator must actually
reserve the GPU/compute window before atomically writing the admission file:

```json
{"resource":"jiuquest-media","reserved":true,"expires_at":1797000000}
```

`expires_at` is an example Unix timestamp; use a future deadline at most 24 hours
away. Missing, expired or malformed grants prevent new jobs starting. Expiration
does not kill an in-flight render. The grant is an integration contract: this
code does not register reservations with PAC's host scheduler or stop its LLMs.
The scheduler must avoid conflicting media/model grants and keep interactive PAC
capacity available. Do not issue a grant just because the GPU has 16 GB of VRAM.

## ComfyUI workflow contract

The bundled **API-format** starter adapts Comfy's official downloadable Wan2.1
1.3B graph to 832×480, 81 frames at 16 fps, batch 1 and a JiuQuest atmosphere
prompt. Its manifest records the source and adaptations, with `host_verified`
set to false. It uses native `CreateVideo` and `SaveVideo`; check their input
schemas against the installed ComfyUI, including the `format.codec` field.
The adapter
requires exactly one MP4 in that prompt's successful output history. No prompt
expansion, API nodes, cloud fallback, automatic installation or workflow upload
is permitted. Check the installed nodes and model files on the target host.

The operator manifest must contain:

- `workflow_sha256`: SHA256 of the exact API JSON bytes.
- `allowed_node_types`: every reviewed installed `class_type` used by the graph.
- `model_inputs`: exact `{node,input,filename}` pins for every model filename,
  including text encoders and VAE. Keep actual weight hashes in the host record.
- `bindings`: only the desired scalar `prompt`, `seed`, and `frames` inputs,
  each naming its `node`, `input`, `type`, and limits.

For example a binding may be
`"prompt":{"node":"6","input":"text","type":"string","max_length":2000}`.
For alternate exports use their actual node IDs and regenerate the manifest hash.
Width/height stay fixed in
the workflow; the pilot caps them at 854×480 and frame count at 121.

## Local Kimi route

Only configure this after confirming the server actually hosts the local model,
its revision and tools cannot route to a cloud provider. PAC's cloud Kimi consult
helper does not qualify. Add this object to the private configuration:

```json
{
  "local_model": {
    "provider": "local",
    "url": "http://127.0.0.1:8000/v1",
    "model": "installed-local-model-id",
    "revision": "verified-local-checkpoint-revision",
    "admission_file": "/private/jiuquest/model-capacity.json"
  }
}
```

The separate model grant uses `resource: "jiuquest-local-model"`, `reserved: true`,
and a valid `expires_at`. Missing configuration or capacity returns a blocker;
there is no alternate model request. Returned model/revision fields record
operator configuration, not an independent checkpoint attestation.

## Connect PAC agents

Register `python3 -m tools.local_media.mcp` as a **local stdio** server with the
repository as its working directory and the private service token in its
environment. Optional `JIUQUEST_MEDIA_URL` defaults to
`http://127.0.0.1:8190`. This adapter implements MCP version `2025-06-18` and six
tools: `jiuquest_media_start`, `jiuquest_media_status`, `jiuquest_media_cancel`,
`jiuquest_media_result`, `jiuquest_media_fetch`, `jiuquest_media_brief`.

When using generated credentials, set `JIUQUEST_MEDIA_TOKEN_FILE` to the private
token file instead of putting its value in environment configuration. Set
`JIUQUEST_MEDIA_OUTBOX` to an absolute private directory outside the repository
(the setup command creates one). The fetch tool accepts only the job UUID,
downloads that job's authenticated MP4, verifies size and SHA256, and returns its
local file path. A matching existing copy is reused; conflicting files are never
overwritten. Agents cannot supply a download URL or destination path. No cloud
attachment or publication occurs. The receiving local agent needs access to the
same outbox to consume the file.

PAC's cloud Worker cannot reach a workstation through its own `127.0.0.1`.
Its authenticated local bridge must own this stdio connection, enforce scoped
access and deliver the private artifact reference/bytes. That production bridge
registration and delivery into PAC's cloud chat are not included in this change.
The local MP4 retrieval step is implemented by the fetch tool above.
Existing PAC document rendering has a 4 MiB limit and OneDrive publication;
do not route private MP4s through it unchanged.

A coach job request is:

```json
{
  "idempotency_key": "coach-lesson-001",
  "kind": "coach_lesson",
  "source": "coach/lesson-001.mp4",
  "options": {
    "captions": [{"start":0,"end":2,"text":"Coach review draft"}],
    "preserve_narration": true
  }
}
```

Paths are relative to `input_root`. Supply `masks_dir` for completed SAM overlays
and `music_path` for an existing local music file. `music_volume` ranges 0–1.
Captions are supplied text; transcription is not implemented here.

Prepare SAM overlays separately with local weights and reviewed point prompts:

```sh
python3 -m tools.local_media.sam_track INPUT.mp4 MASKS_DIRECTORY \
  --checkpoint LOCAL_SAM2_1.pt \
  --model-config configs/sam2.1/sam2.1_hiera_l.yaml --prompts PROMPTS.json
```

Each prompt is `{frame_index,athlete_id,points,labels}`. Athletes 1 and 2 both
need a positive frame-zero seed; later entries correct overlap. Masked export
currently requires constant-frame-rate footage with matching dimensions,
timestamps and source hash. Normalize variable-frame-rate phone footage to a
separate reviewed copy before SAM preparation.

## State, cancellation and failures

Submission returns `queued`, not completed. Poll the durable job ID. A successful
result includes private authenticated artifact path, MP4 size, SHA256, FFprobe
evidence and coach-review status. Download through the private bridge; no public
URL or app publication is created. One submitted job occupies the render lane
until it settles. Transient status failures never resubmit generation.

A running cancellation is a request: the job settles before the output is
discarded. It does not interrupt other ComfyUI users. Do not claim the GPU has
been freed when `cancel_requested` becomes true.

A submission timeout/restart can produce `outcome_unknown`; it blocks later jobs
to avoid duplicates and unaccounted GPU use. Inspect the Comfy queue/history for
the job's `client_id`. Once a matching prompt has a history receipt, attach it:

```sh
python3 -m tools.local_media --config /private/jiuquest/config.json reconcile \
  --job-id JOB_UUID --prompt-id COMFY_PROMPT_ID
```

The receipt must prove the same client ID. The worker then polls and finishes the
existing prompt. Never assume a missing receipt proves no generation occurred.
An interrupted local FFmpeg job is failed, with partial files unavailable through
the API; a new intentional request needs a new idempotency key.

## Verification and next host acceptance

Once the private configuration and local API exist, run this read-only readiness
check on the selected RTX 5080 (use `py -3.12` on Windows if appropriate):

```sh
python3 -m tools.local_media.doctor --config /private/jiuquest/config.json
```

It checks Python, FFmpeg/FFprobe, captions, the 5080, the capacity grant, API
authentication, workflow node availability and the pinned models in Comfy's
installed-file menus. It performs only local inventory and authenticated
loopback GETs, without installing, rendering or altering jobs. A failed check
returns exit code 1; exception text and service secrets are omitted. Even a
passing inventory explicitly leaves `activation_verified` false until actual
rendering, PAC registration, network isolation and coach review are established.

Run `python3 -m unittest discover -s tests -p 'test_local_media*.py' -v`.
Tests cover real FFmpeg exports and overlays, the complete local queued coach
job, API/MCP integration, idempotency, auth, path boundaries, queue recovery,
uncertain submissions, cancellation and mock Comfy HTTP behavior. They do not
prove GPU generation, actual SAM inference, PAC registration or 5080 speed.

Before calling the deployment live, install and inspect the actual host, prove
runtime egress isolation and resource reservation, register the PAC bridge,
generate one coach lesson and one five-second intro, and review both outputs.
Measure peak memory, time, competing PAC workload and movement/overlay quality.
Add ACE-Step music and larger Spark/Wan Animate pilots after that first acceptance.

## Primary integration references

- [ComfyUI API routes](https://docs.comfy.org/development/comfyui-server/comms_routes)
- [SAM 2.1 predictor and checkpoints](https://github.com/facebookresearch/sam2)
- [Wan2.1 local generation](https://github.com/Wan-Video/Wan2.1)
- [Official Comfy Wan2.1 API workflow source](https://comfy.org/hub/workflows/wan-2-1-text-to-video-105559626c80/)
- [NVIDIA Spark ComfyUI video playbook](https://build.nvidia.com/spark/comfyui/video-gen-workflow)
- [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)
