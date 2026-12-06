"""Rebuild the paired neutral portrait in the licensed Unreal render project."""

import hashlib
import json
import math
from pathlib import Path

import unreal


def _require(condition, message):
    if not condition:
        raise RuntimeError(message)


def _quaternion_delta(delta, value):
    x, y, z, w = delta
    a, b, c, d = value.x, value.y, value.z, value.w
    product = [
        w * a + x * d + y * c - z * b,
        w * b - x * c + y * d + z * a,
        w * c + x * b - y * a + z * d,
        w * d - x * a - y * b - z * c,
    ]
    length = math.sqrt(sum(channel * channel for channel in product))
    return unreal.Quat(*(channel / length for channel in product))


def _evaluation_options(mesh):
    options = unreal.AnimPoseEvaluationOptions()
    options.evaluation_type = unreal.AnimDataEvalType.RAW
    options.optional_skeletal_mesh = mesh
    options.should_retarget = False
    options.extract_root_motion = False
    options.incorporate_root_motion_into_pose = True
    return options


def _author_clip(source, path, settings, options):
    library = unreal.EditorAssetLibrary
    clip = library.duplicate_asset(source.get_path_name(), path)
    _require(clip, f'Cannot duplicate {source.get_path_name()}')
    count = unreal.AnimationLibrary.get_num_keys(source)
    _require(count == 55, 'The source standing loop must have 55 keys')

    rotations = settings['deltaLocalByBone']
    offsets = settings['offsetLocalCmByBone']
    keys = {name: [] for name in rotations}
    for frame in range(count):
        pose = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, frame, options)
        for name, values in keys.items():
            values.append(unreal.AnimPoseExtensions.get_bone_pose(pose, name, unreal.AnimPoseSpaces.LOCAL))

    controller = unreal.AnimSequencerController()
    controller.set_model(clip.get_editor_property('data_model_interface'))
    controller.open_bracket('Neutral portrait upper body and relaxed hands', False)
    try:
        for name, values in keys.items():
            offset = unreal.Vector(*offsets.get(name, [0, 0, 0]))
            success = controller.set_bone_track_keys(
                name,
                [value.translation + offset for value in values],
                [_quaternion_delta(rotations[name], value.rotation) for value in values],
                [value.scale3d for value in values],
                False,
            )
            _require(success, f'Failed to author {name} on {path}')
    finally:
        controller.close_bracket(False)
    _require(library.save_loaded_asset(clip, only_if_is_dirty=False), f'Cannot save {path}')
    return clip


def _bind_clips(sequence, clips):
    bound = set()
    for binding in sequence.get_bindings():
        for track in binding.get_tracks():
            if not isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                continue
            for section in track.get_sections():
                params = section.get_editor_property('params')
                source = params.animation
                if source is None:
                    continue
                role = next((name for name in clips if source.get_name() == 'AS_ReadyHands_' + name), None)
                if role:
                    params.animation = clips[role]
                    section.set_editor_property('params', params)
                    bound.add(role)
    _require(bound == set(clips), 'The source sequence did not contain both expected native motions')


def _skeletal_sections(sequence):
    sections = {}
    for binding in sequence.get_bindings():
        key = binding.get_id().export_text()
        entries = []
        for track in binding.get_tracks():
            if isinstance(track, unreal.MovieSceneSkeletalAnimationTrack):
                entries.extend(section.get_editor_property('params').animation for section in track.get_sections())
        if entries:
            sections[key] = entries
    return sections


def _verify_bindings(source, revised, clips):
    output = _skeletal_sections(revised)
    verified = set()
    for binding, originals in _skeletal_sections(source).items():
        for index, motion in enumerate(originals):
            if motion is None:
                continue
            role = next((name for name in clips if motion.get_name() == 'AS_ReadyHands_' + name), None)
            if role:
                motions = output.get(binding, [])
                actual = motions[index] if len(motions) > index else None
                _require(actual and actual.get_path_name() == clips[role].get_path_name(),
                         f'Incorrect portrait motion for {role}')
                verified.add(role)
    _require(verified == set(clips), 'The paired source is missing a standing motion')


def _verify_clip(source, clip, settings, options):
    rotations = settings['deltaLocalByBone']
    offsets = settings['offsetLocalCmByBone']
    joints = set(rotations) | {'root', 'pelvis', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r'}
    count = unreal.AnimationLibrary.get_num_keys(source)
    _require(count == 55 and unreal.AnimationLibrary.get_num_keys(clip) == count, 'Standing loop timing changed')
    errors = {'rotation': 0.0, 'positionCm': 0.0, 'scale': 0.0}
    for frame in (0, 27, 54):
        original = unreal.AnimPoseExtensions.get_anim_pose_at_frame(source, frame, options)
        revised = unreal.AnimPoseExtensions.get_anim_pose_at_frame(clip, frame, options)
        for name in joints:
            before = unreal.AnimPoseExtensions.get_bone_pose(original, name, unreal.AnimPoseSpaces.LOCAL)
            after = unreal.AnimPoseExtensions.get_bone_pose(revised, name, unreal.AnimPoseSpaces.LOCAL)
            expected = _quaternion_delta(rotations.get(name, [0, 0, 0, 1]), before.rotation)
            positive = max(abs(getattr(after.rotation, c) - getattr(expected, c)) for c in 'xyzw')
            negative = max(abs(getattr(after.rotation, c) + getattr(expected, c)) for c in 'xyzw')
            errors['rotation'] = max(errors['rotation'], min(positive, negative))
            displacement = before.translation + unreal.Vector(*offsets.get(name, [0, 0, 0]))
            for key, a, b in [('positionCm', after.translation, displacement), ('scale', after.scale3d, before.scale3d)]:
                errors[key] = max(errors[key], *(abs(getattr(a, c) - getattr(b, c)) for c in 'xyz'))
    _require(max(errors.values()) < 0.0002, f'Native portrait motion readback differs: {errors}')
    return errors


def ensure_standing_portrait(recipe_path=None, receipt_path=None):
    """Return the approved LevelSequence path, authoring its isolated assets when absent."""
    recipe_path = Path(recipe_path or Path(__file__).with_suffix('.json'))
    recipe = json.loads(recipe_path.read_text(encoding='utf-8'))
    content = Path(unreal.Paths.project_content_dir())
    for relative, expected in recipe['sourcePackages'].items():
        _require(hashlib.sha256((content / relative).read_bytes()).hexdigest() == expected,
                 f'The licensed standing source changed: {relative}')

    library = unreal.EditorAssetLibrary
    output = recipe['package']
    sequence_path = output + '/LS_StandingReference'
    mesh = unreal.load_asset(recipe['bodyMesh'])
    _require(mesh, 'Missing source skeletal mesh')
    options = _evaluation_options(mesh)

    clips = {}
    readbacks = {}
    for role, settings in recipe['roles'].items():
        source = unreal.load_asset(recipe['sourceFolder'] + '/AS_ReadyHands_' + role)
        _require(source, f'Missing source motion for {role}')
        path = output + '/AS_StandingReference_' + role
        if library.does_asset_exist(path):
            clips[role] = unreal.load_asset(path)
        else:
            clips[role] = _author_clip(source, path, settings, options)
        readbacks[role] = _verify_clip(source, clips[role], settings, options)
    source_sequence = unreal.load_asset(recipe['sourceFolder'] + '/LS_WrestlingLoop_fighter_side')
    if not library.does_asset_exist(sequence_path):
        sequence = library.duplicate_asset(source_sequence.get_path_name(), sequence_path)
        _require(sequence, 'The paired portrait sequence could not be duplicated')
        _bind_clips(sequence, clips)
        _require(library.save_loaded_asset(sequence, only_if_is_dirty=False), 'Cannot save the paired portrait')
    _verify_bindings(source_sequence, unreal.load_asset(sequence_path), clips)
    if receipt_path:
        Path(receipt_path).write_text(json.dumps({
            'sequence': sequence_path,
            'recipeSha256': hashlib.sha256(recipe_path.read_bytes()).hexdigest(),
            'sourcePackages': recipe['sourcePackages'],
            'readbacks': readbacks,
        }, indent=2), encoding='utf-8')
    return sequence_path
