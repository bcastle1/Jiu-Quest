"""Bake the 321-frame armbar onto the two JiuQuest athletes with Maya's mayapy.

Pass Shot_1_RecipientHead_v002.ma, prepared with tools/revise_straight_arm_lock_head.py.
No source rig or source geometry is written into the GLB.
"""

import argparse
import hashlib
from pathlib import Path
import sys

import numpy as np
from render_storage import prepare_output

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools"))
import export_arm_lock_opening as opening


SCENE_SHA256 = "80c926b994624210b5a913557bae54f466463dcd95f75bcabed4e08f7f8aca0b"
MODEL_SHA256 = "02277c7db7a31b7d7b3710021100060f614caa3e095cc5baccc7c94e9efd6439"
FRAMES = 321


class Tracks:
    """Collect both retargets before deciding which translations to bake."""

    def __init__(self):
        self.values = {}

    def channel(self, node, path, values):
        self.values[node, path] = values


class Armbar(opening.OpeningAsset):
    def animate(self, role, bind, tracks, rest, parent, nodes, upper):
        args = bind, tracks, rest, parent, nodes, upper
        if role != "Lower":
            super().animate(role, *args)
            return
        # The opening exporter nudges the lower hands outward along the
        # other actor's chest normal. Fade this out as the upper actor turns
        # away, or the lower hands can float 8 cm away from the original grip.
        contact, free = Tracks(), Tracks()
        opening.OpeningAsset.animate(contact, "Lower", *args)
        opening.OpeningAsset.animate(free, "Free", *args)
        t = np.clip((np.arange(FRAMES)[:, None] - 79) / 20, 0, 1)
        release = t * t * (3 - 2 * t)
        for (node, path), values in contact.values.items():
            if path == "translation":
                values = values + release * (free.values[node, path] - values)
            self.channel(node, path, values)

    def channel(self, node, path, values):
        if len(values) != FRAMES or not np.isfinite(values).all():
            raise ValueError(f"Bad {path} track for node {node}")
        super().channel(node, path, values)

    def single_hairstyles(self):
        # The site's viewer toggles hair variants at runtime. For a generic
        # importer remove the alternate mesh nodes, including their geometry
        # references, without renumbering the skeleton or animated nodes.
        roots = self.doc["scenes"][0]["nodes"]
        meshes = []
        for index, node in enumerate(self.doc["nodes"]):
            if "mesh" not in node:
                continue
            if node["name"] in ("UpperSlick", "LowerCrew"):
                roots.remove(index)
                node.pop("mesh")
                node.pop("skin")
            else:
                meshes.append(self.doc["meshes"][node["mesh"]])
                node["mesh"] = len(meshes) - 1
        self.doc["meshes"] = meshes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path)
    parser.add_argument("--athletes", type=Path, default=ROOT / "public/animations/bjj/standing_stance.glb")
    args = parser.parse_args()
    for path, expected in ((args.scene, SCENE_SHA256), (args.athletes, MODEL_SHA256)):
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            parser.error(f"Expected the corrected Maya scene and the verified athlete model. Check {path}")
    output = Path(__file__).resolve().parents[1] / "Local/armbar.glb"
    prepare_output(output.parent, dedicated=True)
    opening.FRAMES = FRAMES
    opening.standalone.initialize(name="python")
    try:
        opening.cmds.file(str(args.scene.resolve()), open=True, force=True,
                          ignoreVersion=True, executeScriptNodes=False)
        opening.cmds.evaluationManager(mode="off")
        asset = Armbar(args.athletes)
        asset.doc["asset"]["generator"] = "JiuQuest Maya armbar retarget"
        asset.doc["scenes"][0]["name"] = "Straight Arm Lock"
        asset.animation["name"] = "Armbar"
        upper = opening.source_motion("BodyMechanic_Rig2")
        asset.athlete("Upper", upper, upper)
        asset.athlete("Lower", opening.source_motion("BodyMechanic_Rig1"), upper)
        asset.single_hairstyles()
        opening.write_glb(output, asset.doc, asset.binary)
        print(f"Wrote {output} ({output.stat().st_size:,} bytes, {FRAMES} frames at {opening.FPS} fps)")
    finally:
        opening.standalone.uninitialize()


if __name__ == "__main__":
    main()
