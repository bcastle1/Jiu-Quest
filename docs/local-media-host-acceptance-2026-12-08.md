# RTX 5080 host acceptance — 8 December 2026

**Status: local rendering verified; PAC enrollment and end-to-end agent use pending.**

This record describes host observations for [JiuQuest PR #62](https://github.com/bcastle1/Jiu-Quest/pull/62), source revision `dc497818538898ea9f74b0e9f32107da8fdff95a`. It does not declare the full PAC deployment live.

## Verified host and installation

| Component | Observed value |
| --- | --- |
| GPU | NVIDIA GeForce RTX 5080, 16,303 MiB |
| NVIDIA driver | 610.88 |
| Python | 3.12.10 |
| PyTorch | 2.14.1+cu130 |
| CUDA runtime | 13.0 |
| ComfyUI | v0.47.0, revision `4ff9e8438fef74e5953a852e9ce22b738f0c837a` |
| Local-media checks | 81 run: 80 passed, one optional Pillow check skipped |

The three installed starter weights were checked against their canonical SHA256 values:

| File | SHA256 |
| --- | --- |
| `wan2.1_t2v_1.3B_fp16.safetensors` | `be531024cd9018cb5b48c40cfbb6a6191645b1c792eb8bf4f8c1c6e10f924dc5` |
| `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | `c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68` |
| `wan_2.1_vae.safetensors` | `2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b` |

## Verified render and retained artifact

A real local Wan generation completed with:

| Evidence | Value |
| --- | --- |
| Media job | `9f0bdc79-0e55-4182-ae6e-d5d887cc54fa` |
| Comfy prompt | `c1e1eaea-6a92-4f02-8d81-a38c60b48911` |
| Video | H.264 MP4, 832 × 480, 16 fps, 81 frames |
| Duration | 5.0625 seconds |
| Size | 178,452 bytes |
| SHA256 | `d95519f25fe5701e6689856f41bf6b49fe505602eacdff6e01a77861a7199032` |
| Elapsed generation | 202.32 seconds |
| Peak whole-GPU memory | 13,397 MiB, including the approximately 2,800 MiB desktop baseline |

The output is a technical draft of an empty blue dojo. It proves local generation and MP4 production, not instructional accuracy, athlete motion fidelity, SAM segmentation quality, or coach acceptance. No real coach source was supplied for this acceptance run.

Native Task Scheduler restart verification closed the old listeners, restored the media host, and retained the completed artifact with the same SHA256. Two limited, per-user logon tasks are installed. The media host is running; the PAC consumer remains pending enrollment.

## Verified runtime network boundary

Seven dedicated runtime executables have outbound Windows Firewall block rules covering non-loopback IPv4 and all IPv6, on every profile. The effective ActiveStore rules and enabled firewall profiles were checked.

A fresh process from the original Python installation provided the external-connectivity positive control. Fresh dedicated base, media, and Comfy Python processes each failed the same external connection with errno 13 while successfully connecting to an IPv4 loopback listener.

This is measured isolation for the installed runtime processes. It is not a general sandbox for arbitrary executables or a claim about unreviewed future custom nodes.

## PAC connection — pending acceptance

The PAC transport implementation in [Core PR #444](https://github.com/bcastle1/brocotech-internal-llm-core/pull/444) is merged; the observed serving source receipt is `fd6d773`, a descendant containing that change. Its focused checks passed: 182. Separate broad-suite baseline failures are documented in that workstream; this record does not claim the broad suite passed.

The user-approved enrollment is limited to **Cody and Mason**. At this record's creation, the following remain unverified:

- The saved project/assistant scope grant and enrolled consumer.
- A real PAC request reaching this workstation through the production transport.
- The corresponding scoped status/result and private artifact receipt returning to PAC.
- An unauthorized assistant or project being rejected without a local render.

Update this section only after those observations exist. Merged transport source and local MCP checks are not evidence of successful production PAC use.

## Remaining capability acceptance

Real coach footage and coach review remain outstanding. SAM installation/inference and local Kimi installation/routing are not established by this record. Music generation, transcription, Blender, and Wan Animate remain separate workflows. The generated draft has not been published to the JiuQuest app.
