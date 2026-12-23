"""Publish stance loops on the same 65-joint skeleton as the technique player."""
import json
from pathlib import Path

import numpy as np

from gi_bends import cloth_rotations
from library_parts import publish
from library_style import add_eyes
from pack_armbar import Armbar, ROOT, FPS, VERTEX

NAMES = ("wrestling", "boxing", "karate", "muay_thai", "sambo", "greeting")
DISTANCE = 87
WARDROBE = ROOT / "Content/Playback/Wardrobe"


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
        cloth_rotations(rig, clip)
        if name in angles:
            cards[name] = card_view(v,clip[0],angles[name])
        files[name] = publish("stance-" + name, clip.tobytes())
    dest = ROOT.parents[1] / "src/unreal/stanceAssets.json"
    dest.write_text(json.dumps(dict(files=files, fps=FPS, spacing=DISTANCE, cards=cards),indent=2)
                    + "\n",encoding="utf8",newline="\n")


if __name__ == "__main__":
    main()
