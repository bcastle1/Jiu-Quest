"""Publish stance loops on the same 65-joint skeleton as the technique player."""
import json
from pathlib import Path

import numpy as np

from gi_bends import ARMS, LEGS, cloth_rotations
from library_parts import publish
from library_style import add_eyes
from pack_armbar import Armbar, ROOT, FPS, VERTEX

NAMES = ("wrestling", "boxing", "karate", "muay_thai", "sambo", "greeting")
DISTANCE = 87
WARDROBE = ROOT / "Content/Playback/Wardrobe"

# Relative elbow and wrist targets in Unreal cm, followed by lateral
# shoulder travel. The rear fist needs room at the ribs in karate and
# ahead of the cheek in the two high guards, including the longest hair.
ARM_TARGETS = {
    "wrestling": (None, ((-3.5, 1, 0), (0, 0, 0), 0)),
    "boxing": (None, ((-5, 1.5, 0), (-1.5, 6, 0), 0)),
    "karate": (None, ((-4, 0, 0), (-10, 1, 0), 0)),
    "muay_thai": (((0, 0, 0), (0, 2.6, 0), 0), ((-4.5, 1, 0), (0, 7.5, 0), 1.7)),
    "sambo": (((5, 0, 0), (1, 5, 0), 1.6), ((-3.5, 0, 0), (0, 0, 0), 0)),
    "greeting": (((8, -1, 0), (2, 0, 0), 3.2), ((-5, 0, 0), (0, 2.5, 0), 2)),
}


def aim_guard(segment, change):
    """Turn a segment toward a nearby target without stretching it."""
    def unit(v):
        return v / np.linalg.norm(v, axis=1, keepdims=True)

    a, b = unit(segment), unit(segment + change)
    x, y, z = np.cross(a, b).T
    zero = np.zeros_like(x)
    skew = np.stack([zero, -z, y, z, zero, -x, -y, x, zero], axis=1).reshape(-1, 3, 3)
    return np.eye(3) + skew + skew @ skew / (1 + (a * b).sum(1))[:, None, None]


def fit_guard(name, clip):
    """Keep the sleeve clear of the trunk and the hand outside the guard."""
    controls = {slot for chain in ARMS + LEGS for slot in chain[1:-1]}
    for side, targets in enumerate(ARM_TARGETS[name]):
        if targets is None:
            continue
        sign = 1 - 2 * side
        upper, *_, fore = ARMS[side]
        elbow_shift, wrist_shift, lateral = targets
        if name == "greeting":
            # Match wrestling at both ends and keep the right fist fixed
            # during the bump in the centre of the greeting.
            frame = np.arange(len(clip))[:, None]
            t = np.clip((np.minimum(frame, frame[::-1]) - 3) / 12, 0, 1)
            weight = t*t*(3 - 2*t)
            neutral = ARM_TARGETS["wrestling"][side] or ((0, 0, 0), (0, 0, 0), 0)
            elbow_shift = neutral[0] + weight * (np.asarray(elbow_shift) - neutral[0])
            wrist_shift = neutral[1] + weight * (np.asarray(wrist_shift) - neutral[1])
            lateral *= weight
            if side == 1:
                t = np.clip((np.abs(frame - 35) - 9) / 8, 0, 1)
                free = t*t*(3 - 2*t)
                lateral *= free
                elbow_shift *= free
                wrist_shift *= free

        shoulder = clip[:, upper] @ [sign*21.2, -39.24, 142.55, 1]
        elbow = clip[:, fore] @ [sign*46.30115, -40, 142.54688, 1]
        wrist = clip[:, fore + 1] @ [sign*70.64873, -39.24, 142.54689, 1]
        arm_turn = aim_guard(elbow - shoulder, elbow_shift)
        target = shoulder + (arm_turn @ (elbow - shoulder)[:, :, None])[:, :, 0]
        tip_turn = aim_guard(wrist - elbow, wrist_shift - (target - elbow))
        # The forearm, palm and fingers turn together. The spare slots in
        # the hand tracks carry separate elbow and knee cloth controls.
        distal = [i for i in range(fore, fore + 22) if i not in controls]
        for ids, rotation, src, dst in (([upper], arm_turn, shoulder, shoulder),
                                       (distal, tip_turn, elbow, target)):
            bones = clip[:, ids].astype(float)
            bones[:, :, :, 3] -= src[:, None]
            bones = rotation[:, None] @ bones
            bones[:, :, :, 3] += dst[:, None]
            clip[:, ids] = bones
        shift = clip[:, 4, :, 0] * (lateral * sign)
        clip[:, :, :, 3][:, [upper - 1, upper, *distal]] += shift[:, None]


def get_vertices(name):
    part = WARDROBE / (name + ".part")
    return np.fromfile(part, VERTEX, offset=8, count=int(np.fromfile(part, "<u4", count=1)[0]))


def card_view(v, frame, yaw):
    """Fit the actual silhouette to the portrait at a uniform distance."""
    # Match poseGuard's head attachment when measuring the hair silhouette.
    frame = frame.copy()
    frame[0] = frame[54]
    points = np.column_stack((v["position"], np.ones(len(v))))
    xyz = np.einsum("nijk,nk,ni->nj", frame[v["joints"]], points, v["weights"])
    angle = np.radians(yaw)
    pitch = np.radians(8)
    co, si = np.cos(angle), np.sin(angle)
    side = np.array([si, -co, 0])
    eye = np.array([co*np.cos(pitch), si*np.cos(pitch), np.sin(pitch)])
    basis = np.stack([side, np.cross(side,eye), eye], axis=1)
    box = xyz @ basis
    target = (box.min(0) + box.max(0)) * .5
    q = box - target
    edge = np.maximum(np.abs(q[:,0])/.8, np.abs(q[:,1]))
    distance = max(263, np.max(edge / (.875 * np.tan(np.radians(18.5))) + q[:,2]))
    return [*np.round(basis @ target, 3).tolist(), round(float(distance),3), yaw, 8]


def main():
    rig = Armbar(ROOT / "Local/armbar.glb")
    v = np.concatenate([get_vertices(n) for n in (
        "body", "jacket", "pants", "belt", "hair-fringe", "face-original")])
    files = {}
    cards = {}
    angles = dict(wrestling=144, boxing=137, karate=158, muay_thai=130, sambo=153)
    for name in NAMES:
        pose = np.load(ROOT / "Local/stances" / (name + ".npy"), allow_pickle=False)
        if pose.shape[1:] != (65,3,4) or len(pose)<24 or not np.isfinite(pose).all():
            raise ValueError(name)
        # A common centre line leaves room to mix any pair of guards. Reverse
        # both facing and position for the opponent, preserving handedness.
        lead = pose.copy()
        lead[:,:,1,3] -= DISTANCE
        other = lead.copy()
        other[:,:,:2] *= -1
        pair = add_eyes(rig, np.concatenate([lead,other],axis=1), detailed=True)
        clip = np.ascontiguousarray(np.concatenate([pose,pair[:,130:132]],axis=1),dtype="<f4")
        clip[:,65:,1,3] += DISTANCE
        fit_guard(name, clip)
        cloth_rotations(rig, clip)
        if name in angles:
            cards[name] = card_view(v,clip[0],angles[name])
        files[name] = publish("stance-" + name, clip.tobytes())
    dest = ROOT.parents[1] / "src/unreal/stanceAssets.json"
    dest.write_text(json.dumps(dict(files=files, fps=FPS, spacing=DISTANCE, cards=cards),indent=2)
                    + "\n",encoding="utf8",newline="\n")


if __name__ == "__main__":
    main()
