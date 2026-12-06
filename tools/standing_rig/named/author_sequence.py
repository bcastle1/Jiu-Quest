"""Duplicate a paired Level Sequence, replacing both skeletal takes and preserving the camera."""

import json
import sys
from pathlib import Path

import unreal

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def author_sequence(source_sequence, output_sequence, build_role, frames=None):
    """Call build_role(source_animation, role) for each camera-visible body binding."""
    assets = unreal.EditorAssetLibrary
    if assets.does_asset_exist(output_sequence):
        raise ValueError(f"Choose a new output asset for the revised sequence: {output_sequence}")
    seq = assets.duplicate_asset(source_sequence, output_sequence)
    if not seq:
        raise RuntimeError(f"Could not copy {source_sequence}")
    roles = []
    for binding in seq.get_bindings():
        for track in binding.get_tracks():
            if not isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                continue
            for section in track.get_sections():
                params = section.get_editor_property("params")
                if not params.animation:
                    continue
                role = str(binding.get_parent().get_name()).split("_")[-1]
                if role not in ("Attacker", "Defender"):
                    raise ValueError(f"Unknown body binding {role}")
                params.animation = build_role(params.animation, role)
                section.set_editor_property("params", params)
                if frames is not None:
                    section.set_end_frame(frames)
                roles.append(role)
    if sorted(roles) != ["Attacker", "Defender"]:
        raise ValueError(f"Expected both athletes, found {roles}")
    if frames is not None:
        seq.set_playback_end(frames)
        for track in seq.get_tracks():
            if isinstance(track, unreal.MovieSceneCameraCutTrack):
                for section in track.get_sections():
                    section.set_end_frame(frames)
    if not assets.save_loaded_asset(seq, False):
        raise RuntimeError(f"Could not save {output_sequence}")
    return seq


def author_published_stance(source_report, destination, fitted_jacket, reference_hands=None):
    """Author one published named view in a new /Game folder and return its capture spec.

    source_report is that take's native capture JSON. fitted_jacket is the
    approved standing gi asset. Sambo and Capoeira take the reference-hand
    animation from the fitted default standing pose. Sumo uses its ready-hands
    donor unless reference_hands supplies a different version of that donor.
    """
    report = json.loads(Path(source_report).read_text(encoding="utf-8-sig"))
    spec = report["spec"].copy()
    label, view = spec["view"].split("/")
    take = label.removeprefix("stance_")
    performer, camera = view.split("-")
    if take not in ("capoeira", "sambo", "sumo", "karate"):
        raise ValueError(f"Unsupported source {label}")
    if not destination.startswith("/Game/") or not unreal.EditorAssetLibrary.does_asset_exist(
        fitted_jacket
    ):
        raise ValueError("Invalid native asset paths")
    roles = report["captures"][0]["state"]["roles"]
    donor = None
    curves = None
    if reference_hands:
        donor = unreal.load_asset(reference_hands)
    if take in ("capoeira", "sambo"):
        if donor is None:
            donor = unreal.load_asset(
                "/Game/StandingPortrait_20261205_v3final/AS_StandingReference_Attacker"
            )
        if not isinstance(donor, unreal.AnimSequence):
            raise ValueError("Missing fitted standing hand donor")
        curves = json.loads((HERE / "sambo_capoeira_gaze.json").read_text())[take + "-" + performer]

    def build(source, binding_role):
        asset = f"{destination}/{take}_{performer}/{camera}/AS_{binding_role}_{source.get_name()}"
        if take == "sumo":
            from sumo_rig import bake

            swap = performer == "opponent"
            selected = binding_role == "Attacker"
            actual = ("Defender" if selected else "Attacker") if swap else binding_role
            return bake(
                source,
                asset,
                roles[actual],
                selected=selected,
                opponent_take=swap,
                ready_hands=donor,
            )
        if take == "karate":
            from karate import pose_karate

            return pose_karate(
                source, asset, roles[binding_role]["bodyWorldTransform"], role=binding_role
            )
        from sambo_capoeira import pose_stance

        return pose_stance(source, asset, take, performer, binding_role, roles, donor, curves)

    frames = 96 if take == "capoeira" else 54
    seq_path = f"{destination}/{take}_{performer}/{camera}/LS_{take}_{performer}_{camera}"
    seq = author_sequence(spec["sequence"], seq_path, build, frames if take == "capoeira" else None)
    spec["sequence"] = seq.get_path_name().split(".")[0]
    spec["outfitMeshes"] = {r: fitted_jacket for r in roles}
    spec["frames"] = list(range(frames))
    return spec
