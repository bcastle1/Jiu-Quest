"""Register the 321 Rotoedge Maya poses to the published 1280 x 720 film.

Run with Maya's mayapy, passing the supplied scene and the output .npz path.
The corrected receiving-player scene has the same torso and finger animation.
"""

import argparse
from pathlib import Path

import maya.standalone
import numpy as np

# Projective camera calibrated on both photographed heads, native wrist seams
# and visible fingertips in the two synchronized colorway films.
CAMERA = np.array(
    [
        [36.14593187727044, -6.269216321559297, 7.9065553300652125, 441.706963800935],
        [-6.017909465751991, -39.01662171229376, 4.220980300022429, 408.0925153390839],
        [0.00419878642681552, -0.012121766039334495, -0.019486643055356984, 1.0],
    ]
)
BODY = ["Head_M", "Neck_M", "Chest_M", "Spine1_M", "Root_M"]
SIDED = [
    "Shoulder",
    "Elbow",
    "Hip",
    "Knee",
    "Ankle",
    "Wrist",
    "ThumbFinger1",
    "ThumbFinger3",
    "IndexFinger1",
    "IndexFinger3",
    "MiddleFinger1",
    "MiddleFinger3",
    "RingFinger3",
    "PinkyFinger1",
    "PinkyFinger3",
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    maya.standalone.initialize(name="python")
    from maya import cmds
    from maya.api import OpenMaya as om
    from maya.api import OpenMayaAnim as oma

    cmds.file(str(args.scene), open=True, force=True, ignoreVersion=True, executeScriptNodes=False)
    cmds.evaluationManager(mode="off")
    names = BODY + [part + "_" + side for side in ("L", "R") for part in SIDED]
    landmarks = {"names": np.array(names)}
    paths = {}
    for role, index in [("lower", 1), ("upper", 2)]:
        mesh = f"BodyMechanic_Rig{index}:model:BodyMechModelShape"
        node = cmds.ls(cmds.listHistory(mesh), type="skinCluster")[0]
        skin = oma.MFnSkinCluster(om.MSelectionList().add(node).getDependNode(0))
        joints = {joint.partialPathName().split(":")[-1]: joint for joint in skin.influenceObjects()}
        paths[role] = [joints[name] for name in names]
        landmarks[role] = np.empty((321, len(names), 2), dtype="<i2")
    for frame in range(321):
        cmds.currentTime(frame + 1)
        for role, joints in paths.items():
            world = np.array([list(om.MPoint(0, 0, 0) * joint.inclusiveMatrix()) for joint in joints])
            projected = world @ CAMERA.T
            landmarks[role][frame] = np.rint(4 * projected[:, :2] / projected[:, 2:3])
    np.savez_compressed(args.output, **landmarks)


if __name__ == "__main__":
    main()
