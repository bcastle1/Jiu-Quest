# Local Media Studio edit and PAC transport contract

Status: code and tests only. This revision does not deploy a Worker, enroll a workstation, change a credential, publish a video, or make the local service reachable from Command Center.

This contract is additive to the existing `coach_lesson` and `quest_intro` paths. `coach_lesson` keeps its exact recorded-motion checks and path-based operator workflow unchanged. Shared Studio edits use the separate `media_edit` kind and content-bound staged assets.

## Typed edit request

Command Center and the PAC broker should preserve this JSON shape exactly when they add a Studio version. No path, URL, FFmpeg option, filter expression, codec, output filename or shell fragment is accepted.

```json
{
  "idempotency_key": "studio-version-or-action-key",
  "kind": "media_edit",
  "options": {
    "clips": [
      {
        "source_id": "opaque-version-id",
        "sha256": "64 lowercase hex characters",
        "start_seconds": 0.25,
        "end_seconds": 3.75
      }
    ],
    "captions": [
      {
        "start_seconds": 0.0,
        "end_seconds": 2.5,
        "text": "Caption text"
      }
    ],
    "titles": [
      {
        "start_seconds": 0.0,
        "end_seconds": 1.5,
        "text": "Title text"
      }
    ],
    "preserve_source_audio": true,
    "music_id": "opaque-music-version-id",
    "music_sha256": "64 lowercase hex characters",
    "music_volume": 0.12
  }
}
```

`clips` order is the edit decision. A row trims one staged source range. Repeating a source with separate ranges performs a split; changing row order performs a reorder; all rows are joined in order. `music_id` and `music_sha256` are optional but must occur together. `music_volume` is allowed only with staged music and defaults to `0.12`. `preserve_source_audio` defaults to `true`.

Validation limits are part of the contract:

- 1–64 clips, each at least 0.04 seconds.
- Every clip time is finite, `0 <= start < end <= 3600`.
- Combined output duration is at most 300 seconds.
- At most 200 ordered captions and 200 ordered titles, each within the combined output duration and with 1–500 safe text characters.
- Asset IDs are 1–80 characters matching `[A-Za-z0-9][A-Za-z0-9_-]*`.
- Hashes are exact lowercase SHA256 values.
- Each staged asset is at most 512 MiB; unique inputs for one edit total at most 1 GiB.
- The completed edit MP4 is at most 32 MiB, matching the existing private PAC artifact transfer ceiling.

The renderer snapshots and re-hashes every staged source before decoding it. It rejects missing versions, ID/hash mismatches, changed bytes, unsupported media types, multiple video streams, more than one source audio stream, sources over 7680x4320 or 120 fps, invalid durations and clip ranges outside the decoded source.

## Fixed local render

The implementation invokes `ffprobe` and `ffmpeg` with argument arrays and `shell=False`. Each input has the `file,pipe` protocol whitelist. Proxy variables are removed from the render subprocess, and the existing workstation firewall/job-object isolation remains required. The renderer never downloads a source.

Every clip is normalized to:

- H.264 MP4, 1280x720, square pixels, 30 fps, `yuv420p`;
- aspect-preserving scale with black padding;
- AAC stereo, 48 kHz, including generated silence for a missing/disabled source track;
- fixed generated ASS styles for timed captions and titles;
- optional looped, bounded music mixed at the validated volume.

FFmpeg writes a private temporary file. The worker probes duration/streams/dimensions/fps, enforces the 32 MiB ceiling, and hard-links the validated file to a previously absent job artifact. It never replaces an existing output.

A successful local result includes the existing artifact fields plus immutable edit metadata:

```json
{
  "artifact_path": "/v1/jobs/JOB_UUID/artifact",
  "sha256": "OUTPUT_SHA256",
  "size_bytes": 12345,
  "media_type": "video/mp4",
  "local_only": true,
  "artifact_state": "draft",
  "review_state": "review_required",
  "coach_review_required": false,
  "source_lineage": {
    "clips": [
      {
        "source_id": "opaque-version-id",
        "sha256": "SOURCE_SHA256",
        "start_seconds": 0.25,
        "end_seconds": 3.75
      }
    ],
    "music": {
      "music_id": "opaque-music-version-id",
      "sha256": "MUSIC_SHA256",
      "volume": 0.12
    }
  },
  "evidence": {
    "kind": "media_edit",
    "renderer": "ffmpeg",
    "operations": {},
    "normalization": {},
    "output": {},
    "probe": {}
  }
}
```

`music` is `null` when absent. Command Center may attach its project/version record to this receipt, but it must not rewrite the renderer's source lineage or treat `draft` as approval/publication.

## Authenticated local staging

The local stdio MCP now has one host-only tool, `jiuquest_media_asset_stage`. It is not a user/PAC application tool. The existing bearer-authenticated loopback service backs it with these fixed operations:

### Begin or resume

```json
{
  "operation": "begin",
  "asset_id": "opaque-version-id",
  "sha256": "FULL_ASSET_SHA256",
  "size_bytes": 123456,
  "media_type": "video/mp4"
}
```

HTTP mapping: `POST /v1/assets`.

### Write one verified chunk

```json
{
  "operation": "chunk",
  "asset_id": "opaque-version-id",
  "sha256": "FULL_ASSET_SHA256",
  "offset": 0,
  "content_base64": "...",
  "chunk_sha256": "CHUNK_SHA256"
}
```

HTTP mapping: `POST /v1/assets/{asset_id}/chunks`. Offsets are aligned to 32768 bytes. Non-final chunks are exactly 32768 bytes. Base64 is canonical and bounded.

### Read staging status

```json
{
  "operation": "status",
  "asset_id": "opaque-version-id",
  "sha256": "FULL_ASSET_SHA256"
}
```

HTTP mapping: `GET /v1/assets/{asset_id}/{sha256}`.

The response is `{asset_id,sha256,size_bytes,media_type,state,next_offset,chunk_bytes,local_only}`. State is `staging` or `ready`. Repeating an identical begin/chunk is safe. A conflicting manifest/chunk is refused. Chunks are written as new files, the complete asset is assembled and fully hashed, and a same-directory hard link publishes `asset.bin` only if absent. An existing version is never overwritten. Different hashes under the same opaque ID remain separate versions.

The local service accepts bytes only; it has no source download operation. The authenticated PAC parent transport is the only component permitted to read a private Command Center asset and feed these verified chunks.

## Required PAC Core companion change

The current Private AI Core media bridge in PR #451 has six public application tools and only host-to-Core artifact `upload`. Its host config also requires `project_id === "jiuquest"` and maps coach IDs to static operator paths. That code cannot deliver a user's Studio source to this renderer without an additive transport change.

Keep the six public tool names. Extend only `jiuquest_media_start` with `kind:"media_edit"` and the exact options schema above. `jiuquest_media_asset_stage` must remain local/host-only and must not enter the assistant catalog.

Use host protocol version 2 so an old consumer cannot silently accept a claim it does not understand:

1. After the broker authenticates the original principal, caller, workspace, assistant and exact Studio project, resolve every clip/music `(asset_id,sha256)` to a private immutable project version. Persist sealed descriptors `{asset_id,sha256,size_bytes,media_type}` with the media operation.
2. A version-2 poll claim carries those descriptors in an `assets` array in addition to the existing exact scope and tool arguments. It carries no URL, provider credential or filesystem path.
3. Add a claim-bound bridge read mode:

   ```json
   {
     "mode": "download",
     "host_id": "EXACT_HOST",
     "job_id": "PAC_OPERATION_SHA256",
     "claim_token": "CLAIM_TOKEN",
     "asset_id": "opaque-version-id",
     "sha256": "FULL_ASSET_SHA256",
     "offset": 0
   }
   ```

   The response is:

   ```json
   {
     "jobId": "PAC_OPERATION_SHA256",
     "state": "claimed",
     "asset": {
       "asset_id": "opaque-version-id",
       "sha256": "FULL_ASSET_SHA256",
       "size_bytes": 123456,
       "media_type": "video/mp4"
     },
     "offset": 0,
     "content_base64": "...",
     "chunk_sha256": "CHUNK_SHA256",
     "nextOffset": 32768,
     "eof": false
   }
   ```

4. Recheck the original identity/project authorization and exact asset ownership/version on every download read. Only aligned 32768-byte chunks from the sealed descriptors are readable. Do not put a public URL in a claim.
5. The host opens one fixed local stdio MCP session, downloads/stages assets while the claim is still `claimed`, heartbeats as needed, and sends repeated `jiuquest_media_asset_stage` calls over that same process. It reconciles an uncertain chunk with `operation:"status"`, verifies every chunk and the final size/hash, writes its existing durable invocation fence, then sends `started` immediately before the single local `jiuquest_media_start` call in that session. Do not spawn one Python/MCP process per 32768-byte chunk. Read/staging retries are safe; a started local invocation is never replayed.
6. Preserve existing output `upload` and encrypted private result chunks. Extend result/fetch receipts to retain `artifact_state`, `review_state` and `source_lineage`; do not reduce the current local-job ownership checks.

### Studio scope

Core should accept only the explicit project labels `jiuquest` and `media-studio`, not arbitrary strings. A `media-studio` enrollment remains an array of exact five-field tuples:

```json
{
  "assistant_id": "VERIFIED_AUTHORIZED_SEAT",
  "principal_id": "VERIFIED_ORIGINAL_PRINCIPAL",
  "workspace_scope": "VERIFIED_WORKSPACE_SCOPE",
  "caller_scope": "VERIFIED_CALLER_SCOPE",
  "project_id": "media-studio"
}
```

Command Center membership is responsible for deciding which human users and IT, Sales or Marketing PAC seats may create/read a specific Studio project. Core must copy only verified tuples into enrollment. It must not infer access from a department string, broaden all tools for a seat, or grant release/desktop/other bridge privileges. The dedicated host credential from PR #451 remains restricted to the exact host and `pac_media_bridge`; no credential from another host is copied.

## Rollout order and blockers

1. Review/merge the local renderer change and the separate Command Center project/version work.
2. Review/merge PR #451's host-specific credential work.
3. Implement/review the Core version-2 asset download and Studio-scope companion change above.
4. Deploy Core code with empty Media Studio settings through its existing approved release process.
5. Separately enroll exact authorized `media-studio` scope tuples and the exact host verifier. Do not change secrets or scopes from this repository.
6. Install the reviewed Jiu-Quest revision on the already authorized workstation, retain the existing firewall/process isolation, and run host acceptance with a real private source.
7. Record the local result hash, broker chunk verification, Command Center version receipt and human review before calling the service operational.

Current blockers: the concurrent `cody/shared-media-studio-20261208` Command Center branch was not available for inspection when this contract was written; the Core version-2 input transport does not yet exist; PR #451 is still a draft dependency; no host enrollment/deployment was performed. Therefore this change is not a live shared Media Studio service.
