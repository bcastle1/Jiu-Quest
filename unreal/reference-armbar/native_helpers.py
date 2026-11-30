"""Native helpers adapted from the existing successful PackB UE5.8 pipeline."""
import math,re
import unreal
from native_common import check

def vector(v): return [float(v.x), float(v.y), float(v.z)]


def quat(q): return [float(q.x), float(q.y), float(q.z), float(q.w)]


def transform(t): return {'positionCm': vector(t.translation), 'rotationQuaternion': quat(t.rotation), 'scale': vector(t.scale3d)}


def rotation_distance(a, b): return min(math.dist(a, b), math.dist(a, [-x for x in b]))


def load_exact(path, kind):
    asset = unreal.load_asset(path)
    check(isinstance(asset, kind), 'Missing/wrong native class: ' + path)
    check(asset.get_path_name() == path, 'Unexpected redirected asset: ' + path)
    return asset


def hierarchy(mesh):
    component = unreal.new_object(unreal.SkeletalMeshComponent)
    component.skeletal_mesh_asset = mesh
    names = [str(component.get_bone_name(i)) for i in range(component.get_num_bones())]
    check(len(names) == len(set(names)), 'Duplicate bone names')
    result = {name: str(component.get_parent_bone(name)) for name in names}
    component.skeletal_mesh_asset = None
    return result


def resolve(names, semantic):
    matches = [name for name in names if re.fullmatch(re.escape(semantic) + r'(?:_[0-9a-f]{32})?', name, flags=re.I)]
    check(len(matches) == 1, 'Missing/ambiguous semantic bone ' + semantic)
    return matches[0]


def timing(animation):
    model = animation.get_editor_property('DataModelInterface')
    check(model is not None and hasattr(model, 'get_frame_rate'), 'Missing native data-model frame rate')
    rate = model.get_frame_rate()
    duration = float(animation.get_play_length())
    keys = int(unreal.AnimationLibrary.get_num_keys(animation))
    check(keys == int(model.get_number_of_keys()), 'Animation/model key count differs')
    check(math.isfinite(duration) and duration > 0 and keys >= 2, 'Invalid native timing')
    return {'durationSeconds': duration, 'keys': keys, 'sampleRate': [int(rate.numerator), int(rate.denominator)],
            'dataModelFrames': int(model.get_number_of_frames())}


def pose_at(animation, mesh, time, kind=unreal.AnimDataEvalType.RAW, retarget=True):
    options = unreal.AnimPoseEvaluationOptions()
    for key, value in {'evaluation_type': kind, 'optional_skeletal_mesh': mesh,
                       'should_retarget': retarget, 'extract_root_motion': False,
                       'incorporate_root_motion_into_pose': True}.items():
        options.set_editor_property(key, value)
    pose = unreal.AnimPoseExtensions.get_anim_pose_at_time(animation, time, options)
    check(unreal.AnimPoseExtensions.is_valid(pose), 'Invalid native pose')
    return pose


def root_basis(animation, mesh, root_name):
    info = timing(animation)
    duration, keys = info['durationSeconds'], info['keys']
    pose = pose_at(animation, mesh, 0.)
    reference = unreal.AnimPoseExtensions.get_ref_bone_pose(pose, root_name, unreal.AnimPoseSpaces.LOCAL)
    first = unreal.AnimPoseExtensions.get_bone_pose(pose, root_name, unreal.AnimPoseSpaces.LOCAL)
    maximum = {'positionCm': 0., 'quaternionDistance': 0., 'scaleDistance': 0.}
    for i in range(2 * keys - 1):
        sample = pose_at(animation, mesh, duration * i / (2 * keys - 2))
        value = unreal.AnimPoseExtensions.get_bone_pose(sample, root_name, unreal.AnimPoseSpaces.LOCAL)
        maximum['positionCm'] = max(maximum['positionCm'], math.dist(vector(first.translation), vector(value.translation)))
        maximum['quaternionDistance'] = max(maximum['quaternionDistance'], rotation_distance(quat(first.rotation), quat(value.rotation)))
        maximum['scaleDistance'] = max(maximum['scaleDistance'], math.dist(vector(first.scale3d), vector(value.scale3d)))
    check(maximum['positionCm'] < 1e-6 and maximum['quaternionDistance'] < 1e-6 and maximum['scaleDistance'] < 1e-6,
          'Root is not constant; this basis-only author route must be revised')
    check(math.dist(vector(first.translation), [0., 0., 0.]) < 1e-5 and math.dist(vector(first.scale3d), [1., 1., 1.]) < 1e-5,
          'Nonzero animated root translation/scale needs explicit review')
    offset = reference.rotation.inversed() * first.rotation
    check(rotation_distance(quat(reference.rotation * offset), quat(first.rotation)) < 1e-6,
          'Root basis reconstruction failed')
    return {'referenceLocal': transform(reference), 'animatedLocal': transform(first),
            'computedRotationOffset': quat(offset), 'denseSamples': 2 * keys - 1,
            'maxRootDeviation': maximum}


def parent_metadata(sequence):
    rate = sequence.get_tick_resolution()
    parents = []
    for role in ('Attacker', 'Defender'):
        bindings = [b for b in sequence.get_bindings() if str(b.get_name()) == 'JQ_' + role]
        check(len(bindings) == 1, 'Missing/ambiguous original parent binding')
        tracks = [t for t in bindings[0].get_tracks() if isinstance(t, unreal.MovieScene3DTransformTrack)]
        check(len(tracks) == 1 and len(tracks[0].get_sections()) == 1, 'Unexpected parent transform layout')
        section = tracks[0].get_sections()[0]
        # Import-v3 proved this native UPROPERTY is protected from Python.
        # Channel presence does not prove mask activation. Keep it unknown;
        # actual scene evaluation must establish parent/world placement later.
        mask = None
        blend = section.get_blend_type()
        blend_valid = bool(blend.get_editor_property('bIsValid'))
        blend_type = blend.get_editor_property('BlendType')
        quaternion_interpolation = bool(section.get_editor_property('bUseQuaternionInterpolation'))
        check(section.is_active() and blend_valid and blend_type == unreal.MovieSceneBlendType.ABSOLUTE,
              'Parent section must evaluate as one active absolute transform')
        check(not quaternion_interpolation, 'Quaternion parent interpolation needs a matching native diagnostic')
        row = {'role': role, 'bindingName': str(bindings[0].get_name()),
               'transformMask': mask, 'weightEnabled': None,
               'transformMaskVerified': False, 'mathematicalParentEvaluationVerified': False,
               'unreadableNativeFields': {'TransformMask': 'Protected UPROPERTY; import-v3 native report preserves exact read rejection'},
               'active': True, 'blendType': str(blend_type), 'quaternionInterpolation': quaternion_interpolation,
               'hasStartFrame': section.has_start_frame(), 'hasEndFrame': section.has_end_frame(),
               'sectionStartSeconds': section.get_start_frame_seconds() if section.has_start_frame() else None,
               'sectionEndSeconds': section.get_end_frame_seconds() if section.has_end_frame() else None,
               'channels': []}
        for channel in section.get_all_channels():
            name = str(channel.channel_name)
            check(isinstance(channel, unreal.MovieSceneScriptingDoubleChannel)
                  or name == 'Weight' and isinstance(channel, unreal.MovieSceneScriptingFloatChannel), 'Unexpected parent channel type')
            data = {'name': name, 'class': channel.get_class().get_name(),
                    'default': float(channel.get_default()) if channel.has_default() else None,
                    'preInfinityExtrapolation': str(channel.get_pre_infinity_extrapolation()),
                    'postInfinityExtrapolation': str(channel.get_post_infinity_extrapolation()), 'keys': []}
            for key in channel.get_keys():
                frame = key.get_time(unreal.MovieSceneTimeUnit.TICK_RESOLUTION)
                data['keys'].append({'tick': int(frame.frame_number.value), 'subFrame': float(frame.sub_frame),
                    'value': float(key.get_value()), 'interpolation': str(key.get_interpolation_mode()),
                    'tangentMode': str(key.get_tangent_mode()), 'arriveTangent': float(key.get_arrive_tangent()),
                    'leaveTangent': float(key.get_leave_tangent()), 'tangentWeightMode': str(key.get_tangent_weight_mode()),
                    'arriveWeight': float(key.get_arrive_tangent_weight()), 'leaveWeight': float(key.get_leave_tangent_weight())})
            if name != 'Weight':
                check(data['keys'] or data['default'] is not None, 'Active parent channel has no value')
                check('CONSTANT' in data['preInfinityExtrapolation'] and 'CONSTANT' in data['postInfinityExtrapolation'],
                      'Nonconstant parent extrapolation needs a matching native diagnostic')
                check(all('LINEAR' in key['interpolation'] or 'CONSTANT' in key['interpolation'] for key in data['keys']),
                      'Parent cubic interpolation needs native scene evaluation, not this linear diagnostic')
            row['channels'].append(data)
        expected = {prefix + axis for prefix in ('Location.', 'Rotation.', 'Scale.') for axis in 'XYZ'}
        observed = {c['name'] for c in row['channels']}
        check(expected <= observed <= expected | {'Weight'}, 'Parent nine transform channels changed')
        # Optional weight contents are retained above; no activation/unit-blend
        # claim is made while the mask remains unreadable.
        parents.append(row)
    return {'asset': sequence.get_path_name(), 'tickRate': [int(rate.numerator), int(rate.denominator)],
            'playbackStartSeconds': float(sequence.get_playback_start_seconds()),
            'playbackEndSeconds': float(sequence.get_playback_end_seconds()), 'sourceParents': parents}


def validate_parent_window(metadata, duration):
    for row in metadata['sourceParents']:
        check(not row['hasStartFrame'] or row['sectionStartSeconds'] <= 1e-6,
              'Parent section does not cover the authored start')
        check(not row['hasEndFrame'] or row['sectionEndSeconds'] >= duration - 1e-6,
              'Parent section does not cover the authored duration')


def rig_data(rig):
    c = unreal.IKRigController.get_controller(rig)
    return {'path': rig.get_path_name(), 'mesh': c.get_skeletal_mesh().get_path_name(),
            'pelvis': str(c.get_retarget_root()), 'rootMotionBone': str(c.get_root_motion_bone()),
            'chains': [{'name': str(row.chain_name), 'start': str(c.get_retarget_chain_start_bone(row.chain_name)),
                        'end': str(c.get_retarget_chain_end_bone(row.chain_name)),
                        'goal': str(c.get_retarget_chain_goal(row.chain_name))} for row in c.get_retarget_chains()]}
