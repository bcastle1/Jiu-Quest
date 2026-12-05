"""Write the lower athlete's head correction into a new copy of Rotoedge's Maya scene."""

import argparse
import hashlib
from pathlib import Path


SOURCE_SHA256 = "ae628dfc2e7c771ae4adc98a511929e28638e41bd39734a15f8b1d74625b0437"
RECIPIENT = "BodyMechanic_Rig1"

# Maya frame (1–321), head pitch, head turn, and neck pitch in degrees.
# This rig stabilizes the head in world space. Neck pitch lowers its pivot,
# while the two head channels turn the face toward the other athlete.
POSES = [
    (1, -32, -4, -4),
    (30, -34, -4, -4),
    (57, -29, -1, -3),
    (80, -39, 0, -5),
    (107, -37, 1, -5),
    (140, -35, 4, -5),
    (162, -31, 6, -4),
    (173, -26, 6, -3),
    (181, -15, 3, -2),
    (191, 0, 0, 0),
    (321, 0, 0, 0),
]
CHANNELS = [
    ("JQ_Recipient_HeadPitch", "FKExtraHead_M.rz", 1),
    ("JQ_Recipient_HeadTurn", "FKExtraHead_M.rx", 2),
    ("JQ_Recipient_NeckPitch", "FKExtraNeck_M.rz", 3),
]


def write_revision(source: Path, destination: Path) -> None:
    if destination.suffix.lower() != ".ma":
        raise ValueError("Choose a new .ma file for the revised Maya scene.")
    original = source.read_bytes()
    if hashlib.sha256(original).hexdigest() != SOURCE_SHA256:
        raise ValueError("Expected the original Shot_01_ANIM_v001/Maya/Shot_1_Maya_v001.ma.")

    curves = []
    for name, channel, column in CHANNELS:
        keys = " ".join(f"{pose[0]} {pose[column]}" for pose in POSES)
        curves.append(
            f'\ncreateNode animCurveTA -n "{name}";\n'
            '  setAttr ".tan" 18;\n  setAttr ".wgt" no;\n'
            f'  setAttr -s {len(POSES)} ".ktv[0:{len(POSES) - 1}]" {keys};\n'
            f'connectAttr "{name}.o" "{RECIPIENT}:{channel}";\n'
        )
    output = destination.open("xb")
    try:
        with output:
            output.write(original)
            output.write("".join(curves).encode("ascii"))
    except OSError:
        destination.unlink()
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="original Shot_1_Maya_v001.ma")
    parser.add_argument("destination", type=Path, help="new .ma file to write")
    args = parser.parse_args()
    try:
        write_revision(args.source, args.destination)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
