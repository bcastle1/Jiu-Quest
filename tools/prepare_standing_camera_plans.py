"""Add a native hair-material identification pass to each paired roster source plan."""
import argparse
import copy
import json
from pathlib import Path


def write_plans(directory, output):
    root = Path(__file__).resolve().parents[1]
    faces = json.loads((root / "src/unreal/athletePresetStanding.json").read_text())
    output.mkdir(parents=True, exist_ok=True)
    for face in faces:
        plan = json.loads((directory / f"{face}.json").read_text(encoding="utf-8-sig"))
        plain = next(row for row in plan["shots"] if row["stem"] == f"{face}__lead-black")
        source = plain["lead"]
        if source["head"] != face or not source["hair"] or plan["camera"] != "side":
            raise ValueError(f"Unexpected donor pose plan for {face}")
        # Only the Hair groom receives this diagnostic dye. Skin, eyebrows,
        # eyelashes, facial hair, cloth and the illumination keep their materials.
        marked = {**copy.deepcopy(source), "tint": {"Hair": {
            "scalars": {"hairMelanin": 0.0, "hairRedness": 0.0},
            "vectors": {"hairDye": [0.001, 1.0, 0.001, 1.0]}}}}
        if face in {"vivian", "walter"}:
            # These presets also draw an authored bob hairline in the LOD0
            # facial material, independent of the strand groom itself.
            scalp = {**copy.deepcopy(source), "hair": False}
            plan["shots"].append({"stem": f"{face}__native-scalp", "pass": "base", "lead": scalp, "other": scalp})
        plan["shots"].append({"stem": f"{face}__hair-guide", "pass": "base", "lead": marked, "other": marked})
        (output / f"{face}.json").write_text(json.dumps(plan, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native_plans", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_plans(args.native_plans, args.output)
