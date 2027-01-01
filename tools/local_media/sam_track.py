"""Explicit two-athlete SAM 2.1 tracking with local weights and correction prompts.

Install the reviewed SAM2 package and its CUDA dependencies separately. This
module never downloads weights and does not reconstruct bodies or animation.
Prompts must identify athletes 1 and 2 in frame zero; later prompts correct
occlusion errors. Every resulting frame remains subject to coach review.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile

from .coach import _run, file_sha256, probe_video, require_constant_frame_rate


def validate_prompts(prompts, info):
    if not isinstance(prompts, list) or not 2 <= len(prompts) <= 10000:
        raise ValueError("Supply 2–10000 explicit athlete seed/correction prompts")
    initial = set()
    for prompt in prompts:
        if not isinstance(prompt, dict) or set(prompt) != {"frame_index", "athlete_id", "points", "labels"}:
            raise ValueError("Each SAM prompt requires frame_index, athlete_id, points, labels")
        frame, athlete = prompt["frame_index"], prompt["athlete_id"]
        if type(frame) is not int or not 0 <= frame < info["frame_count"]:
            raise ValueError("SAM prompt frame_index is outside the footage")
        if type(athlete) is not int or athlete not in (1, 2):
            raise ValueError("Use explicit athlete_id 1 or 2")
        points, labels = prompt["points"], prompt["labels"]
        if not isinstance(points, list) or not 1 <= len(points) <= 100 or not isinstance(labels, list) or len(points) != len(labels):
            raise ValueError("SAM points and labels require matching nonempty lists")
        positive = False
        for point, label in zip(points, labels):
            if not isinstance(point, list) or len(point) != 2 or any(type(value) not in (int, float) for value in point):
                raise ValueError("Each SAM point must be [x, y]")
            if not 0 <= point[0] < info["width"] or not 0 <= point[1] < info["height"]:
                raise ValueError("SAM point is outside the footage")
            if type(label) is not int or label not in (0, 1):
                raise ValueError("SAM labels are 1 (include) or 0 (exclude)")
            positive = positive or label == 1
        if frame == 0 and positive:
            initial.add(athlete)
    if initial != {1, 2}:
        raise ValueError("Frame zero requires a positive seed for each of athletes 1 and 2")


def track_athletes(source: Path, output_dir: Path, checkpoint: Path, model_config: str, prompts: list) -> dict:
    """Write RGBA mask frames and a source-bound manifest from local SAM weights.

    model_config must be the name of an installed SAM config, for example
    configs/sam2.1/sam2.1_hiera_l.yaml; checkpoint must already exist locally.
    Corrections are applied before propagation so SAM revisits the full clip.
    """
    source = Path(source).resolve(strict=True)
    checkpoint = Path(checkpoint).resolve(strict=True)
    output_dir = Path(output_dir).resolve()
    if not source.is_file() or not checkpoint.is_file():
        raise ValueError("Source and SAM checkpoint must be local files")
    if output_dir.exists():
        raise ValueError("SAM output directory must be new")
    if not isinstance(model_config, str) or not model_config.startswith("configs/sam2.1/") or ".." in model_config or not model_config.endswith(".yaml"):
        raise ValueError("Choose an installed configs/sam2.1/*.yaml configuration")
    info = probe_video(source)
    if info["avg_frame_rate"] != info["r_frame_rate"]:
        raise ValueError("SAM overlay currently requires constant-frame-rate footage")
    require_constant_frame_rate(source, info)
    validate_prompts(prompts, info)
    # Imports are intentionally deferred: the baseline caption renderer needs
    # no Python GPU/model packages. Use no Hub constructors or remote IDs.
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    try:
        import numpy as np
        import torch
        from PIL import Image, ImageChops, ImageFilter
        from sam2.build_sam import build_sam2_video_predictor
    except ImportError as error:
        raise RuntimeError("Install reviewed local SAM2, PyTorch, numpy and Pillow before tracking") from error
    if not torch.cuda.is_available():
        raise RuntimeError("SAM2 tracking requires an available local CUDA GPU")
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="jq-sam-", dir=output_dir.parent) as temporary:
        temporary = Path(temporary)
        if __package__:
            from . import prepare_job_storage
            prepare_job_storage(temporary)
        frames, masks = temporary / "frames", temporary / "masks"
        frames.mkdir()
        masks.mkdir()
        _run(["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:v:0", "-fps_mode", "passthrough", "-q:v", "2", "-start_number", "0", str(frames / "%08d.jpg")])
        if len(list(frames.glob("*.jpg"))) != info["frame_count"]:
            raise RuntimeError("Frame extraction differs from source frame count")
        predictor = build_sam2_video_predictor(model_config, str(checkpoint), device="cuda")
        observed = set()
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            state = predictor.init_state(video_path=str(frames))
            for prompt in sorted(prompts, key=lambda item: item["frame_index"]):
                predictor.add_new_points_or_box(
                    inference_state=state, frame_idx=prompt["frame_index"], obj_id=prompt["athlete_id"],
                    points=np.array(prompt["points"], dtype=np.float32),
                    labels=np.array(prompt["labels"], dtype=np.int32),
                )
            for index, ids, logits in predictor.propagate_in_video(state, start_frame_idx=0):
                if set(ids) != {1, 2} or not 0 <= index < info["frame_count"] or index in observed:
                    raise RuntimeError("SAM propagation returned incomplete or unexpected athlete/frame IDs")
                rgba = Image.new("RGBA", (info["width"], info["height"]), (0, 0, 0, 0))
                for offset, athlete in enumerate(ids):
                    array = (logits[offset] > 0).detach().cpu().numpy().squeeze()
                    if array.shape != (info["height"], info["width"]):
                        raise RuntimeError("SAM mask dimensions differ from the source")
                    mask = Image.fromarray((array.astype(np.uint8) * 255), mode="L")
                    color = (41, 121, 255) if athlete == 1 else (255, 145, 0)
                    fill = Image.new("RGBA", rgba.size, color + (0,))
                    fill.putalpha(mask.point(lambda value: 55 if value else 0))
                    outline = ImageChops.subtract(mask.filter(ImageFilter.MaxFilter(5)), mask)
                    edge = Image.new("RGBA", rgba.size, color + (0,))
                    edge.putalpha(outline)
                    rgba = Image.alpha_composite(Image.alpha_composite(rgba, fill), edge)
                rgba.save(masks / f"{index:08d}.png")
                observed.add(index)
        if observed != set(range(info["frame_count"])):
            raise RuntimeError("SAM omitted frames; correct the masks before export")
        manifest = {**info, "source_sha256": file_sha256(source), "athlete_ids": [1, 2],
                    "checkpoint_sha256": file_sha256(checkpoint), "model_config": model_config,
                    "prompts": prompts, "coach_review_required": True,
                    "purpose": "segmentation_overlay_only"}
        (masks / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        shutil.move(str(masks), str(output_dir))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--model-config", required=True)
    parser.add_argument("--prompts", type=Path, required=True)
    args = parser.parse_args()
    prompts = json.loads(args.prompts.read_text(encoding="utf-8"))
    print(json.dumps(track_athletes(args.source, args.output_dir, args.checkpoint, args.model_config, prompts), indent=2))


if __name__ == "__main__":
    main()
