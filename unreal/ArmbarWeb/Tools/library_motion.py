"""Bake paired RotoEdge animation onto JiuQuest gi athletes at 24 fps.

python Tools/library_motion.py --archives <path to zip> [<path to zip> ...]
Use the same Local/armbar.glb used for pack_armbar. The generated files go
in Local/motions, never in the public tree. The packer consumes one little
endian float32 array [frame, bone, 3, 4] per clip in Unreal coordinates.
"""
import argparse
import json
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile

import numpy as np

from library_motion_fbx import extract, proper_rotation
from pack_armbar import AXES, ROOT, Armbar

# Match the animation folder, not the FBX filename. The initial delivery
# used Straight_Armlock_from_Guard in both Rear Naked Choke filenames.
# Column two is the active athlete, always baked into the upper/white skin.
TAKES = {
    "Hip_Toss": ("hip-toss", 1),
    "Trap_and_Roll_Escape_Standard_Variation": ("trap-roll-escape", 2),
    "Trap_and_Roll_Escape_Punch_Block_Variation": ("trap-roll-punch-block", 1),
    "Rear_Takedown": ("rear-takedown", 2),
    "Americana_Armlock": ("americana-armlock", 1),
    "Double_Leg_Takedown": ("double-leg-takedown", 2),
    "Standing_Headlock_Escape": ("standing-headlock-defense", 2),
    "Double_Ankle_Sweep_from_Guard": ("double-ankle-sweep", 2),
    "Elevator_Sweep": ("elevator-sweep", 2),
    "Hook_Sweep_from_Guard": ("hook-sweep", 2),
    "Kimura_Armock": ("kimura-guard", 2),
    "Omoplata": ("purple-omoplata", 2),
    "Triangle_Choke": ("triangle-choke", 2),
    "Guilletine_Choke": ("guillotine-choke", 1),
    "Guillotine_Defense": ("guillotine-defense", 2),
    "Elbow_Escape_with_Leg_Hook_from_Guard": ("elbow-escape-fish-hook", 2),
    "Rear_Naked_Choke": ("rear-naked-choke", 1),
    "Straight_Armlock_from_Guard": ("straight-armlock-guard", 2),
    "Headlock_Escape_from_Ground": ("headlock-escape-2", 2),
}
DIGITS = ("thumb", "index", "middle", "ring", "pinky")
SIDES = "lr"
SCALE = .097  # RotoEdge body-mechanic rig to metres at JiuQuest's stature


def joint_map():
    table = {"pelvis": "Root_M", "spine_01": "Spine1_M", "spine_02": "Spine1_M",
             "spine_03": "Chest_M", "neck_01": "Neck_M", "Head": "Head_M"}
    for side in SIDES:
        for jq, maya in (("clavicle", "Scapula"), ("upperarm", "Shoulder"),
                         ("lowerarm", "Elbow"), ("hand", "Wrist"), ("thigh", "Hip"),
                         ("calf", "Knee"), ("foot", "Ankle"), ("ball", "Toes")):
            table[f"{jq}_{side}"] = f"{maya}_{side.upper()}"
        for digit in DIGITS:
            for segment in range(1, 4):
                table[f"{digit}_{segment:02}_{side}"] = f"{digit.title()}Finger{segment}_{side.upper()}"
    return table


JOINTS = joint_map()
REQUIRED = set(JOINTS.values()) | {"Neck1_M"}


def archive_pairs(paths):
    pairs = {}
    versions = {}
    for path in paths:
        with ZipFile(path) as archive:
            for entry in archive.namelist():
                member = PurePosixPath(entry)
                if member.suffix.lower() != ".fbx" or len(member.parts) < 3:
                    continue
                base = re.sub(r"_anim_v\d+$", "", member.parts[-3], flags=re.I)
                actor = re.search(r"char_([12])_", member.name, re.I)
                if base not in TAKES or actor is None:
                    continue
                slug, performer = TAKES[base]
                version = int(re.search(r"_anim_v(\d+)$", member.parts[-3], re.I)[1])
                if version < versions.get(slug, 0):
                    continue
                if version > versions.get(slug, 0):
                    versions[slug], pairs[slug] = version, {}
                pair = pairs[slug]
                role = 0 if int(actor[1]) == performer else 1
                if role in pair:
                    raise ValueError(f"Choose one export version for {slug}")
                pair[role] = (path, entry)
    for slug, pair in pairs.items():
        if len(pair) != 2:
            raise ValueError(f"Need both fighters in {slug}")
        yield slug, pair


def load_actor(path, entry):
    with ZipFile(path) as archive:
        return extract(archive.read(entry), REQUIRED)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def ease(a, span=4):
    w = np.hanning(2 * span + 1)
    y = np.pad(a, ((span, span),) + ((0, 0),) * (a.ndim - 1), mode="edge")
    return sum(t * y[i:i + len(a)] for i, t in enumerate(w / w.sum()) if t)


def mix(a, b, weight):
    return a + (b - a) * weight


def mv(matrix, vector):
    return (matrix @ vector[..., None])[..., 0]


def turn(a, b, max_degrees):
    """Limited swing from a to b, preserving the original roll."""
    a, b = unit(a), unit(b)
    angle = np.minimum(np.arccos(np.clip(np.sum(a * b, axis=-1), -1, 1)), np.deg2rad(max_degrees))
    v = unit(np.cross(a, b))
    s = np.zeros((len(a), 3, 3))
    s[:, 0, 1], s[:, 0, 2], s[:, 1, 2] = -v[:, 2], v[:, 1], -v[:, 0]
    s -= s.transpose(0, 2, 1).copy()
    return np.eye(3) + np.sin(angle)[:, None, None] * s + (1 - np.cos(angle))[:, None, None] * (s @ s)


def basis(direction, ref):
    along = unit(direction)
    across = unit(np.cross(along, ref))
    return np.column_stack([along, across, np.cross(along, across)])


def alignment(bone, bind, target):
    # Align bone directions, including the palm's transverse axis.
    group, side = bone.split("_")
    child = {"upperarm": "lowerarm", "lowerarm": "hand", "hand": "middle_01",
             "thigh": "calf", "calf": "foot", "foot": "ball"}[group] + "_" + side

    def frame(skeleton):
        def pos(n):
            return skeleton[n][:3, 3]
        ref = [0., 0., 1.]
        if group == "hand":
            ref = pos("index_01_" + side) - pos("pinky_01_" + side)
        if group == "foot":
            ref = [1., 0., 0.]
        return basis(pos(child) - pos(bone), ref)

    return frame(bind) @ frame(target).T


def orient_head(rotation, goal, slug, actor):
    """Bias the line of sight toward the partner when the pose permits it."""
    t = np.arange(len(rotation))
    facing = rotation[:, :, 2]
    alignment = (unit(goal) * facing).sum(-1)
    if slug == "hip-toss":
        release = smooth(63, 91, t)
        opening = 1 - smooth(3, 23, t)
        limit = 4 + (22 if actor else 11) * opening + (70 if actor else 21) * release
    elif slug == "trap-roll-escape":
        limit = 23 + 10 * (1 - smooth(57, 75, t)) + (15 if actor else 10) * smooth(85, 100, t)
    else:
        # Keep the chin tucked during tight holds and resist spinning across
        # the 180-degree singularity while the athletes face opposite ways.
        clearance = smooth(.19, .48, np.linalg.norm(goal, axis=-1))
        available = smooth(-.94, -.18, alignment)
        limit = (12 + 18 * clearance + 8 * smooth(.77, .96, t / len(t))) * available
        if slug in ("rear-naked-choke", "guillotine-choke", "guillotine-defense", "triangle-choke",
                    "headlock-escape-2", "standing-headlock-defense"):
            limit *= .64 + .36 * clearance
    swing = turn(facing, goal, limit)
    return proper_rotation(ease(swing, 4)) @ rotation


class Athlete:
    def __init__(self, rig, source, partner, origin, slug, actor):
        bind, motion, delta = source
        self.rig = rig
        self.frames = len(motion["Root_M"])
        self.pos = {}
        self.rot = {}
        mapped_bind = {k: bind[v] for k, v in JOINTS.items()}

        def pos(k):
            return (motion[k] - origin) * SCALE

        def rest(k):
            return rig.rest[k][:3, 3]

        align = {group + "_" + side: alignment(group + "_" + side, mapped_bind, rig.rest)
                 for group in ("upperarm", "lowerarm", "thigh", "calf", "foot", "hand")
                 for side in SIDES}
        for name, joint in JOINTS.items():
            kind, side = name.split("_")[0], name.split("_")[-1]
            point, rotation = pos(joint), delta[joint]
            if name == "spine_01":
                point = mix(pos("Root_M"), pos("Spine1_M"), .87)
            elif name == "spine_02":
                point = mix(pos("Spine1_M"), pos("Chest_M"), .56)
                rotation = proper_rotation(mix(delta["Spine1_M"], delta["Chest_M"], .56))
            elif name == "spine_03":
                point = mix(point, pos("Neck_M"), .24)
            elif name == "neck_01":
                point = mix(point, pos("Neck1_M"), .19)
            elif name == "Head":
                goal = (partner[1]["Head_M"] - motion["Head_M"]) * SCALE
                rotation = orient_head(rotation, goal, slug, actor)
            elif kind == "clavicle":
                point = (mix(pos("Chest_M"), pos("Neck_M"), .89) +
                         .52 * mv(delta["Chest_M"], rest(name) - rest("neck_01")))
            elif kind == "ball":
                ankle = "Ankle_" + side.upper()
                foot = "foot_" + side
                rotation = delta[ankle] @ align[foot]
                point = pos(ankle) + mv(rotation, rest(name) - rest(foot))
            elif kind in DIGITS:
                wrist = pos("Wrist_" + side.upper())
                point = mix(wrist, point, .96)
                rotation = rotation @ align["hand_" + side]
            elif name in align:
                rotation = rotation @ align[name]
            self.pos[name] = point
            self.rot[name] = rotation

    def palm(self, side):
        return mix(self.pos["hand_" + side], self.pos["middle_01_" + side], .67)

    def shift_hand(self, side, delta):
        for name in self.pos:
            if name.endswith("_" + side) and name.split("_")[0] in ("hand", *DIGITS):
                self.pos[name] += delta
        self.pos["lowerarm_" + side] += .30 * delta

    def bend_hand(self, side, direction, limit):
        wrist = self.pos["hand_" + side].copy()
        swing = turn(self.pos["middle_01_" + side] - wrist,
                     np.broadcast_to(direction, wrist.shape), limit)
        for name in self.pos:
            if name.endswith("_" + side) and name.split("_")[0] in ("hand", *DIGITS):
                self.rot[name] = swing @ self.rot[name]
                self.pos[name] = wrist + mv(swing, self.pos[name] - wrist)

    def palette(self):
        # Our rotations are already world-space changes from bind. This
        # directly computes World * InverseBind without rebuilding glTF.
        result = np.zeros((self.frames, len(self.rig.names), 3, 4))
        for i, name in enumerate(self.rig.names):
            if name == "root":
                result[:, i] = self.rig.inverse[i, :3]
            elif name in self.pos:
                result[:, i, :, :3] = self.rot[name]
                result[:, i, :, 3] = self.pos[name] - mv(self.rot[name], self.rig.rest[name][:3, 3])
            else:
                result[:, i] = result[:, self.rig.parent[i]]
        return result

class Rig:
    """Shared JiuQuest bind pose and a compact set of mat contact probes."""

    def __init__(self, asset):
        skin, other = asset.doc["skins"]
        self.inverse = asset.array(skin["inverseBindMatrices"]).astype(float).reshape(-1, 4, 4).transpose(0, 2, 1)
        np.testing.assert_allclose(self.inverse,
                                   asset.array(other["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1))
        nodes = asset.doc["nodes"]
        self.names = [nodes[i]["name"].removeprefix("Upper_") for i in skin["joints"]]
        self.rest = dict(zip(self.names, np.linalg.inv(self.inverse)))
        self.parent = {skin["joints"].index(child): i for i, index in enumerate(skin["joints"])
                       for child in nodes[index].get("children", []) if child in skin["joints"]}
        vertices, _ = asset.geometry()
        dominant = vertices["joints"][np.arange(len(vertices)), vertices["weights"].argmax(axis=1)]
        vertices = vertices[dominant < len(self.names)]
        dominant = dominant[dominant < len(self.names)]
        coordinates = vertices["position"][:, AXES] / 100
        # Sample the extremes in many directions so elbows, fingers, jacket
        # hems and the sole stay above the mat even as they turn over.
        phi = np.arange(64) * (np.pi * (3 - np.sqrt(5)))
        h = np.linspace(-1, 1, len(phi))
        r = np.sqrt(1 - h*h)
        directions = np.vstack((np.cos(phi) * r, h, np.sin(phi) * r))
        probes = []
        self.labels = []
        self.starts = []
        for i, name in enumerate(self.names):
            ids = np.flatnonzero(dominant == i)
            if not len(ids) or name == "root":
                continue
            self.labels.append(name)
            self.starts.append(len(probes))
            probes.extend(ids[np.unique((coordinates[ids] @ directions).argmax(axis=0))])
        self.points = np.column_stack([coordinates[probes], np.ones(len(probes))])
        self.weights = vertices["weights"][probes]
        self.joints = vertices["joints"][probes]

    def fit_mat(self, actor):
        palette = actor.palette()[:, :, 1]
        y = np.zeros((actor.frames, len(self.points)))
        for slot in range(4):
            y += np.einsum("fvi,vi->fv", palette[:, self.joints[:, slot]],
                           self.points * self.weights[:, slot, None])
        lowest = np.minimum.reduceat(y, self.starts, axis=1)
        lift = {}
        for i, name in enumerate(self.labels):
            group, side = name.split("_")[0], name[-1]
            if group in DIGITS:
                name = "hand_" + side
            if "_leaf_" in name:
                name = name.replace("_leaf_", "_")
            value = .001 - lowest[:, i]
            if group in ("foot", "ball"):
                # Close only small sole gaps. A kick or leg swing stays free.
                value = np.maximum(value, 0) + np.minimum(value, 0) * (1 - smooth(.006, .022, -value))
            else:
                value = np.maximum(value, 0)
            lift[name] = np.maximum(lift[name], value) if name in lift else value
        for group in (("pelvis", "spine_01", "thigh_l", "thigh_r"),
                      ("spine_02", "spine_03", "clavicle_l", "clavicle_r", "upperarm_l", "upperarm_r"),
                      ("neck_01", "Head")):
            shared = np.maximum.reduce([lift[k] for k in group])
            for key in group:
                lift[key] = np.maximum(lift[key], .55 * shared)
        for name, value in lift.items():
            if name not in actor.pos:
                continue
            dy = np.maximum(ease(value, 3), value * .88).clip(-.014, .09)
            if name.startswith("hand"):
                actor.shift_hand(name[-1], np.column_stack([0*dy, dy, 0*dy]))
            else:
                actor.pos[name][:, 1] += dy


def closest(point, start, end):
    segment = end - start
    ratio = np.sum((point - start) * segment, axis=-1) / np.maximum((segment * segment).sum(-1), 1e-9)
    return start + segment * ratio.clip(0, 1)[..., None]


def hand_contact(actor, partner):
    """Keep existing grips on the padded sleeve, pant leg or jacket surface."""
    p = partner.pos
    surfaces = [(p["pelvis"], p["spine_03"], .165), (p["spine_03"], p["neck_01"], .141),
                (p["neck_01"], p["Head"], .083)]
    for side in SIDES:
        for start, end, radius in (("upperarm", "lowerarm", .081), ("lowerarm", "hand", .066),
                                   ("thigh", "calf", .097), ("calf", "foot", .079)):
            surfaces.append((p[start + "_" + side], p[end + "_" + side], radius))
    a, b, radii = zip(*surfaces)
    for side in SIDES:
        palm = actor.palm(side)[:, None, :]
        offset = palm - closest(palm, np.stack(a, 1), np.stack(b, 1))
        gap = np.linalg.norm(offset, axis=-1) - np.array(radii) - .024
        # Soft selection keeps a sleeve-to-wrist transition continuous.
        weights = np.exp(-gap / .014)
        weights /= weights.sum(axis=1, keepdims=True)
        effort = -gap.clip(-.048, .018) * (1 - smooth(.02, .055, gap))
        push = (unit(offset) * (weights * effort)[..., None]).sum(axis=1)
        actor.shift_hand(side, ease(push, 4))


def jacket_contact(a, b):
    """Separate the jackets along the shortest path between the two torsos."""
    points = ("pelvis", "spine_02", "spine_03")
    force = {}
    for actor, partner in ((a, b), (b, a)):
        p, q = actor.pos, partner.pos
        shifts = []
        for point in points:
            v = p[point] - closest(p[point], q["pelvis"], q["spine_03"])
            d = np.linalg.norm(v, axis=-1)
            # A grounded partner yields less than the moving partner above.
            mobility = .25 + .52 * smooth(.11, .34, p[point][:, 1])
            move = np.clip(.293 - d, 0, .066) * mobility
            shifts.append(unit(v) * move[:, None])
        force[actor] = ease(sum(shifts) / len(shifts), 4)
    for actor, offset in force.items():
        for name in actor.pos:
            part = name.split("_")[0]
            strength = {"spine": 1., "pelvis": 1., "neck": .74, "Head": .56, "thigh": .86,
                        "calf": .22, "clavicle": .92, "upperarm": .83, "lowerarm": .38}.get(part, 0)
            actor.pos[name] += strength * offset


def hip_toss(a, b):
    """Slide the left grip with the sleeve, release the waist during rotation."""
    p = b.pos
    t = np.arange(a.frames)
    for side, start, end, radius in (("l", "lowerarm_r", "hand_r", .098),
                                     ("r", "pelvis", "neck_01", .202)):
        segment = unit(p[end] - p[start])
        off = a.palm(side) - p[start]
        off -= (off * segment).sum(axis=1, keepdims=True) * segment
        normal = unit(ease(off, 5))
        amount = (radius - (off * normal).sum(axis=1)).clip(-.014, .078)
        if side == "r":
            amount *= 1 - smooth(60, 72, t)
        a.shift_hand(side, ease(normal * amount[:, None], 4))


def trap_roll(a, b):
    """Hold the sleeve clear of the face through the initial bridge."""
    t = np.arange(a.frames)
    gather, release = (1 - smooth(65, 85, t))[:, None], smooth(92, 109, t)[:, None]
    a.shift_hand("l", gather * [.001, .002, -.014] + release * [.041, -.006, .002])
    a.shift_hand("r", gather * [.009, .019, -.012] + release * [-.012, .012, -.02])
    a.pos["lowerarm_l"] += release * [.037, 0., .018]
    a.pos["Head"] += release * [-.02, .008, -.009]
    a.pos["calf_l"] += release * [.054, 0, -.01]
    for side in SIDES:
        b.shift_hand(side, gather * ([.02, .047, -.017] if side == "l" else [-.018, .047, -.017]))
        b.bend_hand(side, [0., -.54, -.84], 36 * gather[:, 0])
    b.shift_hand("l", release * [-.026, 0, -.006])
    b.shift_hand("r", release * [-.018, .01, .032])
    b.pos["calf_r"] += release * [.04, 0, -.003]


def fish_hook(a, b):
    """Keep the wrapping arm behind the partner's head during guard recovery."""
    t = np.arange(a.frames)
    left = smooth(133, 146, t) * (1 - smooth(231, 254, t))
    right = smooth(263, 284, t)
    # The gi and hair occupy more space than the source rig. As the near
    # arm circles the neck, allow the posted partner to extend the neck.
    head = b.pos["Head"].copy()
    shift = np.maximum(left, right)[:, None] * [.006, -.016, .044]
    b.pos["Head"] += shift
    b.pos["neck_01"] += .36 * shift

    def wrap(side, amount, elbow_target, hand_target):
        upper, lower, hand = [part + "_" + side for part in ("upperarm", "lowerarm", "hand")]
        shoulder = a.pos[upper]
        elbow = a.pos[lower].copy()
        wrist = a.pos[hand].copy()
        # Swing both links about their own pivots without stretching them.
        def reach(start, original, target, length):
            direction = mix(original, target, amount[:, None]) - start
            return start + unit(direction) * np.linalg.norm(length, axis=1, keepdims=True)

        bend = reach(shoulder, elbow, elbow_target, elbow - shoulder)
        grip = reach(bend, wrist, hand_target, wrist - elbow)
        a.rot[upper] = turn(elbow - shoulder, bend - shoulder, 100) @ a.rot[upper]
        a.shift_hand(side, grip - wrist)
        a.pos[lower] = bend

    settle = smooth(139, 151, t)[:, None]
    # Sweep outside the head, then settle the forearm across the nape.
    wrap("l", left, head + mix(np.array([-.26, .04, -.09]), [-.14, .15, -.135], settle),
         head + mix(np.array([-.26, .27, -.06]), [.095, .135, -.145], settle))
    wrap("r", right, head + [.255, .015, .015], head + [.075, .14, -.095])


def bake(rig, slug, pair):
    data = [load_actor(*pair[i]) for i in range(2)]
    if len(data[0][1]["Root_M"]) != len(data[1][1]["Root_M"]):
        raise ValueError(f"{slug} is missing paired frames")
    positions = np.concatenate([values for _, pos, _ in data for values in pos.values()])
    origin = (positions.min(axis=0) + positions.max(axis=0)) * [.5, 0., .5]
    a, b = [Athlete(rig, data[i], data[1 - i], origin, slug, i) for i in range(2)]
    for actor in (a, b):
        rig.fit_mat(actor)
    jacket_contact(a, b)
    if slug == "hip-toss":
        hip_toss(a, b)
        hand_contact(b, a)
    elif slug == "trap-roll-escape":
        trap_roll(a, b)
    else:
        hand_contact(a, b)
        hand_contact(b, a)
        if slug == "elbow-escape-fish-hook":
            fish_hook(a, b)
    for actor in (a, b):
        rig.fit_mat(actor)
    out = np.concatenate([a.palette(), b.palette()], axis=1)[:, :, AXES, :][..., [0, 2, 1, 3]]
    out[..., 3] *= 100
    if not np.isfinite(out).all():
        raise ValueError(f"Non-finite transform in {slug}")
    return np.ascontiguousarray(out, dtype="<f4")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", required=True, type=Path, nargs="+")
    parser.add_argument("--asset", type=Path, default=ROOT / "Local/armbar.glb")
    parser.add_argument("--output", type=Path, default=ROOT / "Local/motions")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    rig = Rig(Armbar(args.asset))
    index = []
    for slug, pair in sorted(archive_pairs(args.archives)):
        matrix = bake(rig, slug, pair)
        np.save(args.output / (slug + ".npy"), matrix, allow_pickle=False)
        index.append({"slug": slug, "frames": len(matrix), "performer": "white"})
        print(f"{slug}: {len(matrix)} frames", flush=True)
    if not index:
        parser.error("No paired takes found")
    (args.output / "index.json").write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
