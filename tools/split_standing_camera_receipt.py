"""Expose one camera from a verified multi-camera Unreal capture to the still builders."""
import argparse
import hashlib
import json
import os
from pathlib import Path


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value):
    path.write_text(json.dumps(value, separators=(",", ":")), encoding="utf-8")


def split(source, destination, camera):
    report_path = source / "report.json"
    report = read(report_path)
    job = read(source / "job-result.json")
    if not job["ok"] or report["status"] != "complete":
        raise ValueError(f"Incomplete Unreal capture {source}")
    expected = {row["pass"] for row in report["spec"]["passes"]}
    prefix = camera + "__"
    destination.mkdir(parents=True, exist_ok=True)
    rows = []
    for entry in job["outputs"]:
        if entry["camera"] != camera:
            continue
        name = entry["file"]
        if Path(name).name != name or not name.startswith(prefix):
            raise ValueError(f"Unexpected frame name {name}")
        raw = source / name
        if hashlib.sha256(raw.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError(f"Native pixels changed in {raw}")
        target = destination / name[len(prefix):]
        if not target.exists():
            os.link(raw, target)
        if not raw.samefile(target):
            raise ValueError(f"Conflicting output at {target}")
        rows.append({**entry, "file": target.name})
    for key in ("outputs", "captures"):
        records = []
        for entry in report[key]:
            if entry["camera"] != camera:
                continue
            if entry["stem"] != prefix + entry["pass"]:
                raise ValueError(f"Incorrect registration {entry['stem']}")
            row = {**entry, "stem": entry["pass"]}
            if key == "outputs":
                row["path"] = str(destination / (entry["pass"] + ".0000.png"))
            records.append(row)
        if {entry["pass"] for entry in records} != expected or len(records) != len(expected):
            raise ValueError(f"Missing {camera} {key} in {source}")
        report[key] = records
    if len(rows) != len(expected):
        raise ValueError(f"Missing {camera} frames in {source}")
    report["spec"]["camera"] = camera
    report["sourceCapture"] = {"directory": str(source), "camera": camera,
                               "reportSha256": hashlib.sha256(report_path.read_bytes()).hexdigest()}
    write(destination / "report.json", report)
    write(destination / "job-result.json", {**job, "outputs": rows, "stills": len(rows), "expectedStills": len(rows)})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("camera", choices=("side", "front"))
    args = parser.parse_args()
    split(args.source.resolve(), args.destination.resolve(), args.camera)
