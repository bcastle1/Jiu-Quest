"""Paired mounted straight-armbar study from the owner's 1 Armbar.mp4.

This is manually authored skeletal choreography, not recovered motion capture.
The edit/dissolve in the reference obscures part of the pivot and sit-down;
those frames are interpolated from the visible poses. Contact and cloth still
require rendered review. No instruction, owner or coach acceptance is asserted.

Coordinates: metres, Z up. The bottom athlete's head is +Y and anatomical
left is +X. The mounted athlete attacks that LEFT arm throughout, passes
their right leg over the head, sits beside that shoulder and reclines towards
+X. The free right arm never becomes the captured arm. The root/mesh/material
contract belongs to generate_paired_bjj_glbs and is left intact.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector


MOVE_ID = "straight_armlock_mount"
DURATION_SECONDS = 9.0
CAPTURED_SIDE = "l"
PHASES = (
    (0.0, "Mounted control"),
    (0.17, "Post and isolate the left arm"),
    (0.31, "Rise beside the shoulder"),
    (0.45, "Pivot and pass the head-side leg"),
    (0.65, "Sit close to the shoulder"),
    (0.83, "Recline with wrist control"),
    (1.0, "Hold the controlled finish"),
)


def _smooth(value):
    value = max(0.0, min(1.0, value))
    return value * value * (3.0 - 2.0 * value)


def _track(progress, keys):
    """C1 piecewise interpolation; no frame-rate dependent accumulated state."""
    if progress <= keys[0][0]:
        return Vector(keys[0][1])
    for (start, a), (end, b) in zip(keys, keys[1:]):
        if progress <= end:
            return Vector(a).lerp(Vector(b), _smooth((progress - start) / (end - start)))
    return Vector(keys[-1][1])


def _curl_hand(fighter, side, amount):
    """Close fingers about each anatomical palm; preserve joint translations."""
    rig = fighter["armature"]
    for digit, stagger in (("thumb", .8), ("index", .88), ("middle", 1.0),
                           ("ring", 1.04), ("pinky", 1.08)):
        degrees = (17, 28, 20) if digit == "thumb" else (39, 62, 40)
        for segment, angle in enumerate(degrees, 1):
            name = f"{digit}_{segment:02d}_{side}"
            rest = rig.data.bones.get(name)
            if rest is None:
                continue
            direction = (rest.tail_local - rest.head_local).normalized()
            axis = direction.cross(Vector((0, 0, -1)))
            if axis.length < 1e-6:
                continue
            local = rest.matrix_local.to_3x3().inverted() @ axis.normalized()
            rig.pose.bones[name].rotation_quaternion = Quaternion(
                local.normalized(), math.radians(angle) * stagger * amount)


def pose_mounted_armbar(g, attacker, defender, progress):
    """Pose both actors from one clock; recompute limb contacts every frame."""
    p = max(0.0, min(1.0, progress))
    # The reference partner stays supine with bent knees and uncrossed feet.
    g.place_hips(defender, (0, 0, .205), Quaternion((1, 0, 0), -math.pi / 2))
    for side, sign in (("l", 1), ("r", -1)):
        ankle = (sign * .25, -.48, .085)
        g.contact_leg(defender, side, ankle, (sign * .29, -.13, .62),
                      (sign * .25, -.31, .035))

    hips = _track(p, [
        (0, (0, .04, .43)), (.17, (.015, .075, .46)),
        (.31, (.19, .18, .54)), (.45, (.32, .34, .51)),
        (.56, (.40, .45, .39)), (.67, (.37, .49, .29)),
        (.86, (.35, .49, .225)), (1, (.35, .49, .225)),
    ])
    angles = _track(p, [
        (0, (-math.pi, .85, 0)), (.17, (-math.pi, .92, 0)),
        (.31, (-2.90, 1.10, 0)), (.45, (-1.95, 1.0, 0)),
        (.56, (-math.pi / 2, .85, 0)), (.67, (-math.pi / 2, -.13, 0)),
        (.86, (-math.pi / 2, -1.38, 0)), (1, (-math.pi / 2, -1.38, 0)),
    ])
    g.place_hips(attacker, hips,
                 Quaternion((0, 0, 1), angles.x) @ Quaternion((1, 0, 0), angles.y))

    # Anatomical right foot posts outside the captured shoulder, then
    # follows a visible arc above and beyond the partner's head before
    # settling on the far side. It never teleports through the skull.
    right_ankle = _track(p, [
        (0, (.31, -.38, .085)), (.17, (.31, -.38, .085)),
        (.32, (.51, .37, .085)), (.41, (.48, .75, .59)),
        (.49, (.05, .97, .62)), (.58, (-.15, .81, .24)),
        (.70, (-.30, .67, .105)), (.86, (-.42, .64, .105)),
    ])
    right_knee = _track(p, [
        (0, (.37, .23, .12)), (.17, (.37, .23, .12)),
        (.32, (.59, .08, .54)), (.41, (.52, .55, .80)),
        (.49, (.25, .80, .72)), (.58, (.13, .70, .51)),
        (.70, (.07, .61, .45)), (.86, (.07, .60, .45)),
    ])
    left_ankle = _track(p, [
        (0, (-.31, -.38, .085)), (.17, (-.31, -.38, .085)),
        (.31, (-.31, -.31, .10)), (.41, (-.33, .08, .085)),
        (.49, (-.33, .30, .11)), (.58, (-.25, .28, .105)),
        (.70, (-.30, .27, .105)), (.86, (-.42, .26, .105)),
    ])
    left_knee = _track(p, [
        (0, (-.37, .23, .12)), (.17, (-.37, .23, .12)),
        (.31, (-.28, .24, .15)), (.41, (-.06, .25, .31)),
        (.49, (.06, .25, .37)), (.58, (.07, .30, .44)),
        (.70, (.07, .33, .44)), (.86, (.07, .33, .44)),
    ])
    for side, ankle, knee in (("l", left_ankle, left_knee), ("r", right_ankle, right_knee)):
        if side == 'l':
            # A world-position pole crossed the hip-to-ankle line during the
            # pivot and flipped this knee. Rotate a nonzero bend direction
            # continuously from the mounted forward fold to the seated lift.
            rise = math.pi * .5 * _smooth((p - .22) / .30)
            knee = g.bone_world_point(attacker, 'thigh_l') + Vector((0, math.cos(rise), math.sin(rise)))
        else:
            rise = math.pi * .5 * _smooth((p - .18) / .24)
            outward = .45 * (1 - _smooth((p - .18) / .24))
            knee = g.bone_world_point(attacker, 'thigh_r') + Vector((outward, math.cos(rise), math.sin(rise)))
        heel_direction = _track(p, [(0, (0, -.15, -.035)), (.50, (-.13, -.02, -.035)), (.75, (-.11, .0, -.045))])
        g.contact_leg(attacker, side, ankle, knee, ankle + heel_direction)

    # Move the captured wrist from the raised collar-control position towards
    # the attacker's sternum, maintaining the same shoulder/elbow/wrist chain.
    shoulder = g.bone_world_point(defender, "upperarm_l")
    chest = g.bone_world_point(attacker, "spine_03")
    opening_wrist = shoulder + Vector((.015, -.035, .475))
    finishing_wrist = shoulder + Vector((.41, -.025, .26))
    pull = _smooth((p - .45) / .41)
    target_wrist = opening_wrist.lerp(finishing_wrist, pull)
    # During the rise, bring the arm with the rotating torso, then settle its
    # extension over the hip line. Wrist distance is bounded by actual bones.
    carried = chest + Vector((-.12, .04, -.12))
    carry = _smooth((p - .22) / .18) * (1 - _smooth((p - .50) / .23))
    target_wrist = target_wrist.lerp(carried, .30 * carry)
    elbow_pole = shoulder + Vector((.34, -.14, .38)).lerp(Vector((.30, .015, .10)), pull)
    g.contact_arm(defender, "l", target_wrist, elbow_pole,
                  target_wrist + Vector((.02 + .09 * pull, -.015, .085 * (1 - pull))))
    wrist = g.bone_world_point(defender, "hand_l")
    forearm = g.bone_world_point(defender, "lowerarm_l")

    # Both palms post on the chest in the visible mounted setup. The raised
    # arm is carried against the rotating torso, and wrist control is taken
    # as the attacker sits. Do not invent an early two-handed wrist grip.
    bottom_chest = g.bone_world_point(defender, "spine_03")
    right_post = bottom_chest + Vector((.10, .04, .15))
    right_join = _smooth((p - .48) / .16)
    grip = right_post.lerp(wrist + Vector((.035, .085, .035)), right_join)
    g.contact_arm(attacker, "r", grip, chest + Vector((.11, .25, -.13)),
                  (right_post + Vector((0, .10, -.025))).lerp(wrist + Vector((-.045, -.025, .005)), right_join))
    post = bottom_chest + Vector((-.025, .035, .14))
    join = _smooth((p - .56) / .12)
    left_grip = post.lerp(wrist + Vector((.015, -.085, .035)), join)
    g.contact_arm(attacker, "l", left_grip,
                  chest + Vector((.11, -.25, -.13)),
                  (post + Vector((0, .10, -.025))).lerp(wrist + Vector((-.045, .025, .005)), join))

    # The partner's free hand settles across their abdomen as in the visible
    # finish. No tap or release is invented beyond the supplied reference.
    free_shoulder = g.bone_world_point(defender, "upperarm_r")
    free_start = free_shoulder + Vector((-.015, -.035, .52))
    free_end = Vector((-.14, .23, .39))
    settle = _smooth((p - .34) / .35)
    free_hand = free_start.lerp(free_end, settle)
    g.contact_arm(defender, "r", free_hand, (-.35, .20, .28), free_hand + Vector((.04, -.04, -.045)))
    _curl_hand(attacker, "r", .12 + .68 * right_join)
    _curl_hand(attacker, "l", .12 + .68 * join)
    _curl_hand(defender, "l", .16)
    _curl_hand(defender, "r", .12)
    bpy.context.view_layer.update()


def review_export(asset_path, output_dir):
    """CPU-render sampled frames of the exported asset and record bone paths.

    This is a diagnostic, not an acceptance switch. Calling it never changes
    the generated asset, release metadata or website routing.
    """
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.context.scene.render.fps = 30
    bpy.ops.import_scene.gltf(filepath=str(asset_path))
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 12
    scene.render.resolution_x = 800
    scene.render.resolution_y = 700
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.fps = 30
    scene.world.use_nodes = True
    scene.world.node_tree.nodes['Background'].inputs['Color'].default_value = (.13, .15, .18, 1)
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value = .45
    for material in bpy.data.materials:
        name = material.name
        if not name.startswith('JQ_'):
            continue
        attacker = 'JQ_Attacker' in name
        if 'GiTop' in name or 'GiPants' in name:
            color = (.035, .045, .055, 1) if attacker else (.025, .12, .48, 1)
        elif 'Hair' in name or 'Brows' in name:
            color = (.025, .018, .013, 1)
        elif 'Skin' in name:
            color = (.58, .34, .21, 1) if attacker else (.48, .29, .19, 1)
        elif 'Belt' in name:
            color = (.01, .01, .015, 1)
        else:
            continue
        material.use_nodes = True
        shader = material.node_tree.nodes.get('Principled BSDF')
        if shader:
            for link in list(shader.inputs['Base Color'].links):
                material.node_tree.links.remove(link)
            shader.inputs['Base Color'].default_value = color
            shader.inputs['Roughness'].default_value = .75
    for obj in scene.objects:
        ancestor = obj
        while ancestor:
            if '_Hair' in ancestor.name and 'HairCrew' not in ancestor.name:
                obj.hide_render = True
            ancestor = ancestor.parent
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, 0))
    mat = bpy.data.materials.new("Review mat")
    mat.diffuse_color = (.12, .15, .19, 1)
    mat.use_nodes = True
    mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.12, .15, .19, 1)
    bpy.context.object.data.materials.append(mat)
    for location, energy, size in [((0, -2, 6), 1000, 5), ((3, 2, 4), 700, 4)]:
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = energy
        light.data.shape = "DISK"
        light.data.size = size
        light.rotation_euler = (Vector((.3, .2, .4)) - light.location).to_track_quat("-Z", "Y").to_euler()
    bpy.ops.object.camera_add(location=(3.3, 4.1, 3.7))
    camera = bpy.context.object
    camera.rotation_euler = (Vector((.35, .1, .35)) - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 2.9
    scene.camera = camera
    records = []
    for frame in (1, 46, 85, 122, 151, 181, 223, 269):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        scene.render.filepath = str(output / f"frame-{frame:03d}.png")
        bpy.ops.render.render(write_still=True)
        rows = {}
        for obj in scene.objects:
            if obj.type == "ARMATURE":
                rows[obj.name] = {b.name: list(obj.matrix_world @ b.head) for b in obj.pose.bones}
        records.append({"frame": frame, "bones": rows})
    (output / "sampled-poses.json").write_text(json.dumps(records, indent=2), encoding="utf8")
    # The opposite side exposes the arm line, which the near thigh can hide
    # from the reference camera. The top view independently shows knee sides.
    for name, location in (("finish-opposite", (-2.8, -3.4, 3.1)),
                            ("finish-top", (.3, .1, 5))):
        camera.location = location
        camera.rotation_euler = (Vector((.35, .1, .30)) - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(output / f"{name}.png")
        bpy.ops.render.render(write_still=True)

    rigs = {role: bpy.data.objects.get(f'JQ_{role}_Rig') for role in ('Attacker', 'Defender')}
    if any(rig is None for rig in rigs.values()):
        raise RuntimeError('Exported paired rig identities missing')
    def point(role, name):
        rig = rigs[role]
        return rig.matrix_world @ rig.pose.bones[name].head
    samples = []
    last = None
    for frame in range(1, 271):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        p = (frame - 1) / 269
        wrist = point('Defender', 'hand_l')
        right_join = _smooth((p - .48) / .16)
        right_target = (point('Defender', 'spine_03') + Vector((.10, .04, .15))).lerp(
            wrist + Vector((.035, .085, .035)), right_join)
        right_error = (point('Attacker', 'hand_r') - right_target).length
        left_error = None
        if p >= .68:
            left_error = (point('Attacker', 'hand_l') - wrist - Vector((.015, -.085, .035))).length
        post_error = None
        if .17 <= p <= .56:
            target = point('Defender', 'spine_03') + Vector((-.025, .035, .14))
            post_error = (point('Attacker', 'hand_l') - target).length
        joints = {(role, bone.name): rig.matrix_world @ bone.head for role, rig in rigs.items() for bone in rig.pose.bones}
        jump = max((value - last[key]).length for key, value in joints.items()) if last else 0
        last = joints
        samples.append({'frame': frame, 'rightGripTargetResidualM': right_error,
                        'leftGripTargetResidualM': left_error, 'chestPostTargetResidualM': post_error,
                        'largestJointStepM': jump})
    report = {'status': 'diagnostic_only_not_accepted', 'source': str(asset_path),
              'capturedArm': 'defender_left', 'frames': len(samples),
              'maxRightGripTargetResidualM': max(s['rightGripTargetResidualM'] for s in samples),
              'maxLeftGripTargetResidualM': max(s['leftGripTargetResidualM'] or 0 for s in samples),
              'maxChestPostTargetResidualM': max(s['chestPostTargetResidualM'] or 0 for s in samples),
              'maxJointStepM': max(s['largestJointStepM'] for s in samples), 'samples': samples,
              'limitations': ['Bone targets do not establish mesh/cloth clearance or actual finger wrapping.',
                              'Reference edits obscure part of the pivot; motion in those intervals is inferred.',
                              'No owner or qualified coach review is recorded.']}
    (output / 'contact-diagnostics.json').write_text(json.dumps(report, indent=2), encoding='utf8')
