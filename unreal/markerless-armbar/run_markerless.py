"""Run only inside the dedicated UE 5.8 editor, after official plugin installation.

Set JQ_ARMBAR_MOCAP_CONFIG to the absolute configuration JSON path before launch.
Does not launch an editor, retarget a game character, or change acceptance.
JQ_ARMBAR_MOCAP_QUIT=1 requests normal exit after this dedicated run's report
has been saved. Leave unset when running inside an interactive editor.
Uses installed Epic 5.8 CaptureManager and MetaHumanPerformance reflected APIs.
"""

import datetime
import hashlib
import json
import os
from pathlib import Path
import time
import traceback
import uuid

import unreal


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def file_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def object_path(obj):
    return obj.get_path_name() if obj else None


def validate_capture_reuse(config, project_directory, source_hash):
    """Validate prior ingest evidence without loading or modifying any UE asset."""
    reuse = config["reuse_capture"]
    parent_path = Path(reuse["parent_report"]).resolve(strict=True)
    evidence_root = project_directory / "Saved" / "ArmbarMocap"
    if not parent_path.is_relative_to(evidence_root) or parent_path.name != "report.json":
        raise RuntimeError("Capture reuse report is outside this project's mocap evidence.")
    parent_hash = file_hash(parent_path)
    if parent_hash != reuse["parent_report_sha256"]:
        raise RuntimeError("Capture reuse parent report hash differs.")
    parent = json.loads(parent_path.read_text(encoding="utf-8-sig"))
    if Path(parent["project_directory"]).resolve() != project_directory:
        raise RuntimeError("Capture reuse parent belongs to another project.")
    if not (parent["source_sha256"] == reuse["source_sha256"] == source_hash):
        raise RuntimeError("Capture reuse source hash differs from the current reference.")
    asset_path = reuse["asset"]
    if parent.get("capture_data_asset") != asset_path or parent.get("ingest_error") != "":
        raise RuntimeError("Parent report does not establish this capture's successful ingest.")
    if not asset_path.startswith(parent["content_directory"] + "/Capture/") or ".." in asset_path:
        raise RuntimeError("Capture asset is outside the parent run's ingest directory.")
    asset_file = (project_directory / "Content" / (asset_path.split(".")[0][6:] + ".uasset")).resolve(strict=True)
    if not asset_file.is_relative_to(project_directory / "Content"):
        raise RuntimeError("Capture asset file escaped project content.")
    asset_hash = file_hash(asset_file)
    if asset_hash != reuse["capture_asset_sha256"]:
        raise RuntimeError("Saved capture asset hash differs.")
    media_directory = Path(parent["ingest_media_directory"]).resolve(strict=True)
    if not media_directory.is_relative_to(parent_path.parent) or not any(media_directory.rglob("*.png")):
        raise RuntimeError("Previously ingested media is missing from its original evidence directory.")
    return {"asset": asset_path, "parent_report": str(parent_path),
            "parent_report_sha256": parent_hash, "source_sha256": source_hash,
            "capture_asset_file": str(asset_file), "capture_asset_sha256": asset_hash,
            "media_directory": str(media_directory), "ingest_repeated": False}


def discover_markerless(engine_directory):
    found = []
    for descriptor_path in (engine_directory / "Plugins").rglob("*.uplugin"):
        raw_descriptor = descriptor_path.read_text(encoding="utf-8-sig")
        if "markerless" not in (raw_descriptor + descriptor_path.stem).lower():
            continue
        descriptor = json.loads(raw_descriptor)
        label = descriptor.get("FriendlyName", "") + " " + descriptor_path.stem
        if "markerless" in label.lower():
            found.append({
                "name": descriptor_path.stem,
                "descriptor_path": str(descriptor_path),
                "descriptor_sha256": file_hash(descriptor_path),
                "descriptor": descriptor,
                "binaries": [str(p) for p in (descriptor_path.parent / "Binaries" / "Win64").glob("*.dll")],
            })
    return found


def vector_data(vector):
    return [float(vector.x), float(vector.y), float(vector.z)]


def transform_data(transform):
    translation = transform.get_editor_property("translation")
    rotation = transform.get_editor_property("rotation")
    scale = transform.get_editor_property("scale3d")
    return {
        "translation_cm": vector_data(translation),
        "rotation_xyzw": [float(rotation.x), float(rotation.y), float(rotation.z), float(rotation.w)],
        "scale": vector_data(scale),
    }


def frame_data(frame, index):
    body = frame.get_editor_property("body_animation_data")
    raw_body = frame.get_editor_property("raw_body_animation_smplx_data")
    return {
        "animation_frame_index": index,
        "body_bone_count": len(body),
        "body_bones": {str(name): transform_data(value) for name, value in body.items()},
        "raw_smplx_bones": {str(name): transform_data(value) for name, value in raw_body.items()},
        "raw_smplx_shape": list(frame.get_editor_property("raw_body_animation_smplx_shape")),
        "raw_smplx_pose": list(frame.get_editor_property("raw_body_animation_smplx_pose")),
        "raw_smplx_translation": vector_data(frame.get_editor_property("raw_body_animation_smplx_translation")),
    }


def main():
    config_path = Path(os.environ["JQ_ARMBAR_MOCAP_CONFIG"]).resolve(strict=True)
    config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    project_directory = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir())).resolve()
    expected_directory = Path(config["expected_project_directory"]).resolve()
    if project_directory != expected_directory:
        raise RuntimeError("Refusing to run in a different project: " + str(project_directory))

    run_id = datetime.datetime.now(datetime.timezone.utc).strftime("Run_%Y%m%dT%H%M%SZ_") + uuid.uuid4().hex[:8]
    evidence_directory = project_directory / "Saved" / "ArmbarMocap" / run_id
    evidence_directory.mkdir(parents=True, exist_ok=False)
    report_path = evidence_directory / "report.json"
    report = {
        "run_id": run_id,
        "started_utc": utc_now(),
        "status": "starting",
        "config": config,
        "config_path": str(config_path),
        "script_sha256": file_hash(Path(__file__)),
        "project_directory": str(project_directory),
        "engine_version": unreal.SystemLibrary.get_engine_version(),
        "visual_verified": False,
        "paired_technique_verified": False,
        "production_accepted": False,
        "warnings": [
            "This is a single-subject solver trial on two overlapping grapplers in loose clothing.",
            "An exported animation does not establish correct subject selection, contacts, grips, or exact technique.",
            "No retargeting, character customization validation, or production deployment is performed.",
        ],
    }
    write_json(report_path, report)
    unreal.log("ARMBAR_MARKERLESS_REPORT=" + str(report_path))

    performance = None
    capture_settings = None
    old_media_directory = None
    old_import_directory = None
    try:
        engine_directory = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.engine_dir())).resolve()
        plugins = discover_markerless(engine_directory)
        report["markerless_plugins"] = plugins
        if not plugins or not any(p["binaries"] for p in plugins):
            raise RuntimeError("Official Markerless plugin descriptor and Win64 binaries are not installed yet.")
        source_video = Path(config["source_video"]).resolve(strict=True)
        report["source_sha256"] = file_hash(source_video)
        if report["source_sha256"] != config["source_sha256"]:
            raise RuntimeError("Source video hash differs from the approved reference.")
        start_frame = int(config["start_frame"])
        end_frame = int(config["end_frame_exclusive"])
        if start_frame < 0 or end_frame <= start_frame:
            raise ValueError("Invalid processing frame range.")
        content_root = config["content_root"].rstrip("/")
        if not content_root.startswith("/Game/") or ".." in content_root:
            raise ValueError("Content root must be a project /Game/ path.")
        run_content = content_root + "/" + run_id
        report["content_directory"] = run_content
        if "reuse_capture" in config:
            # Reuse is an exclusive branch. A failed validation/load never falls
            # back to ingest and never mutates/saves the original capture asset.
            report["status"] = "reusing_capture"
            write_json(report_path, report)
            report["capture_reuse"] = validate_capture_reuse(config, project_directory, report["source_sha256"])
            capture_data = unreal.load_asset(report["capture_reuse"]["asset"])
            if not capture_data or capture_data.get_class().get_name() != "FootageCaptureData":
                raise RuntimeError("Pinned capture asset did not load as FootageCaptureData.")
            report["capture_data_asset"] = object_path(capture_data)
            report["ingest_error"] = ""
            write_json(report_path, report)
        else:
            report["status"] = "ingesting"
            write_json(report_path, report)
            # These settings are restored below; only new ingest uses this branch.
            capture_settings = unreal.CaptureManagerEditorSettings.get_capture_manager_editor_settings()
            old_media_directory = capture_settings.get_editor_property("media_directory")
            old_import_directory = capture_settings.get_editor_property("import_directory")
            media_directory = unreal.DirectoryPath()
            media_directory.set_editor_property("path", str(evidence_directory / "Media"))
            import_directory = unreal.DirectoryPath()
            import_directory.set_editor_property("path", run_content + "/Capture")
            capture_settings.set_media_directory(media_directory)
            capture_settings.set_import_directory(import_directory)
            report["ingest_media_directory"] = str(capture_settings.get_editor_property("media_directory").path)
            report["ingest_import_directory"] = str(capture_settings.get_editor_property("import_directory").path)
            params = unreal.CaptureManagerConversionParams()
            capture_data, error = unreal.CaptureManagerIngestBlueprintLibrary.ingest_mono_video_sync(
                str(source_video), "", "Armbar_" + run_id, 1, params
            )
            report["ingest_error"] = str(error)
            report["capture_data_asset"] = object_path(capture_data)
            if not capture_data:
                raise RuntimeError("CaptureManager ingest failed: " + str(error))
            if not object_path(capture_data).startswith(run_content + "/"):
                raise RuntimeError("CaptureManager returned an asset outside this run's content directory.")
            if not unreal.EditorAssetLibrary.save_loaded_asset(capture_data):
                raise RuntimeError("Could not save the newly ingested capture asset.")

        performance = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
            asset_name="MHP_Armbar_FirstTrial",
            package_path=run_content,
            asset_class=unreal.MetaHumanPerformance,
            factory=unreal.MetaHumanPerformanceFactoryNew(),
        )
        if not performance:
            raise RuntimeError("Could not create MetaHumanPerformance asset.")
        report["performance_asset"] = object_path(performance)
        required_methods = ("set_blocking_processing", "start_pipeline", "can_process", "is_processing",
                            "contains_animation_data_type", "can_export_animation", "get_animation_data",
                            "get_number_of_processed_frames", "diagnostics_indicates_processing_issue")
        report["runtime_api"] = {
            "performance_class": performance.get_class().get_path_name(),
            "required_callable_methods": {name: callable(getattr(performance, name, None)) for name in required_methods},
            "blueprint_setter_methods": {name: callable(getattr(performance, name, None)) for name in
                ("set_input_type", "set_footage_capture_data", "set_body_tracking")},
            "setup_method": "set_editor_property with native PostEditChangeProperty notification",
            "configuration_only": bool(config.get("prepare_only", False)),
        }
        write_json(report_path, report)
        if not all(report["runtime_api"]["required_callable_methods"].values()):
            raise RuntimeError("Required reflected performance callable is missing; see runtime_api.")
        # Epic's installed process_monocular_performance.py uses these reflected
        # properties. BlueprintSetter-only functions aren't standalone Python
        # methods. MetaHumanPerformance::PostEditChangeProperty performs their
        # native setup when these editor properties are assigned.
        performance.set_editor_property("input_type", unreal.DataInputType.MONO_FOOTAGE)
        performance.set_editor_property("footage_capture_data", capture_data)
        performance.set_editor_property("face_tracking", False)
        performance.set_editor_property("body_tracking", True)
        performance.set_editor_property("enable_foot_locking", bool(config["enable_foot_locking"]))
        performance.set_editor_property("start_frame_to_process", start_frame)
        performance.set_editor_property("end_frame_to_process", end_frame)
        report["processing_settings"] = {
            key: str(performance.get_editor_property(key))
            for key in (
                "input_type", "face_tracking", "body_tracking", "auto_body_height", "body_height",
                "body_detection_confidence", "body_tracking_confidence", "enable_foot_locking",
                "start_frame_to_process", "end_frame_to_process",
            )
        }
        if not performance.get_editor_property("body_tracking") or performance.get_editor_property("face_tracking"):
            raise RuntimeError("Body-only settings were not retained by the performance.")
        actual_range = (
            int(performance.get_editor_property("start_frame_to_process")),
            int(performance.get_editor_property("end_frame_to_process")),
        )
        if actual_range != (start_frame, end_frame):
            raise RuntimeError("Processing range was clamped: " + str(actual_range))
        unreal.EditorAssetLibrary.save_loaded_asset(performance)
        report["can_process"] = bool(performance.can_process())
        if not report["can_process"]:
            raise RuntimeError("MetaHumanPerformance reports CanProcess=false; see native log.")
        if config.get("prepare_only", False):
            report["status"] = "prepared_without_processing"
            return
        report["status"] = "processing"
        write_json(report_path, report)
        performance.set_blocking_processing(True)
        solve_start = time.monotonic()
        start_error = performance.start_pipeline()
        report["solve_seconds"] = time.monotonic() - solve_start
        report["start_pipeline_error"] = str(start_error)
        report["is_processing_after_blocking_call"] = bool(performance.is_processing())
        # UE5.8 implementation of this legacy getter counts FACE curve frames.
        # For body-only success use contains_body_data and per-frame bone data.
        report["legacy_face_processed_frame_count"] = performance.get_number_of_processed_frames()
        report["contains_body_data"] = bool(performance.contains_animation_data_type(unreal.FrameAnimationDataType.BODY))
        report["can_export_animation"] = bool(performance.can_export_animation())
        report["processing_excluded_frames"] = str(performance.get_editor_property("processing_excluded_frames"))
        report["diagnostics"] = str(performance.diagnostics_indicates_processing_issue())
        unreal.EditorAssetLibrary.save_loaded_asset(performance)
        write_json(report_path, report)
        if start_error != unreal.StartPipelineErrorType.NONE:
            raise RuntimeError("MetaHuman start_pipeline failed: " + str(start_error))
        if report["is_processing_after_blocking_call"]:
            raise RuntimeError("Blocking call returned while processing is still active.")
        if not report["contains_body_data"] or not report["can_export_animation"]:
            raise RuntimeError("Solve returned no exportable body data.")

        # Preserve frame-by-frame solver output before any game-skeleton retarget.
        frames = performance.get_animation_data()
        source_data = [frame_data(frame, index) for index, frame in enumerate(frames)]
        write_json(evidence_directory / "source-body-data.json", source_data)
        report["animation_data_frame_count"] = len(source_data)
        report["frames_with_body_data"] = sum(bool(frame["body_bone_count"]) for frame in source_data)
        report["source_body_data_path"] = str(evidence_directory / "source-body-data.json")
        report["status"] = "exporting"
        write_json(report_path, report)

        settings = unreal.MetaHumanPerformanceExportAnimationSettings()
        settings.set_editor_property("show_export_dialog", False)
        settings.set_editor_property("auto_save_anim_sequence", True)
        settings.set_editor_property("package_path", run_content + "/Export")
        settings.set_editor_property("asset_name", "AS_Armbar_Performer_FirstTrial")
        settings.set_editor_property("export_face", False)
        settings.set_editor_property("export_body", True)
        settings.set_editor_property("export_skeleton", unreal.PerformanceExportSkeleton.PERFORMER_SKELETON)
        settings.set_editor_property("export_range", unreal.PerformanceExportRange.PROCESSING_RANGE)
        # Neutral pose makes dropped frames visible in this diagnostic trial.
        settings.set_editor_property("body_unsolved_behavior", unreal.BodyUnsolvedFrameBehavior.NEUTRAL_POSE)
        animation = unreal.MetaHumanPerformanceExportUtils.export_animation_sequence(performance, settings)
        report["animation_asset"] = object_path(animation)
        report["performer_mesh_asset"] = object_path(settings.get_editor_property("target_skeleton_or_skeletal_mesh"))
        if not animation:
            raise RuntimeError("Body animation export returned no animation asset; see native log.")
        report["animation_frame_count"] = unreal.AnimationLibrary.get_num_frames(animation)
        report["animation_duration_seconds"] = unreal.AnimationLibrary.get_sequence_length(animation)
        report["animation_track_names"] = [str(name) for name in unreal.AnimationLibrary.get_animation_track_names(animation)]
        report["animation_skeleton"] = object_path(animation.get_editor_property("skeleton"))
        if not report["animation_track_names"] or report["animation_duration_seconds"] <= 0:
            raise RuntimeError("Export produced an empty or zero-duration animation.")
        unreal.EditorAssetLibrary.save_loaded_asset(animation)
        report["status"] = "exported_unreviewed"
        unreal.log("ARMBAR_MARKERLESS_EXPORTED_UNREVIEWED=" + object_path(animation))
    except Exception as error:
        report["status"] = "failed"
        report["error"] = str(error)
        report["traceback"] = traceback.format_exc()
        unreal.log_error(report["traceback"])
        if performance:
            try:
                unreal.EditorAssetLibrary.save_loaded_asset(performance)
            except Exception as save_error:
                report["failure_save_error"] = str(save_error)
    finally:
        if capture_settings and old_media_directory is not None and old_import_directory is not None:
            try:
                capture_settings.set_media_directory(old_media_directory)
                capture_settings.set_import_directory(old_import_directory)
            except Exception as restore_error:
                report["settings_restore_error"] = str(restore_error)
        report["finished_utc"] = utc_now()
        report["quit_requested"] = os.environ.get("JQ_ARMBAR_MOCAP_QUIT") == "1"
        write_json(report_path, report)
        unreal.log("ARMBAR_MARKERLESS_FINAL_STATUS=" + report["status"])
        # main() rejects any other project before entering this try/finally.
        # Preserve the final evidence before requesting this fresh editor exit.
        if report["quit_requested"]:
            unreal.SystemLibrary.quit_editor()


if __name__ == "__main__":
    main()
