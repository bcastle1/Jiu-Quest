"""Read-only installation/config preflight. Does not launch Unreal or ingest media."""

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", default="C:/Program Files/Epic Games/UE_5.8")
    parser.add_argument("--config", default=str(Path(__file__).with_name("first-test.config.json")))
    args = parser.parse_args()
    config = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    engine = Path(args.engine)
    build = json.loads((engine / "Engine/Build/Build.version").read_text(encoding="utf-8-sig"))
    findings = []
    for descriptor_path in (engine / "Engine/Plugins").rglob("*.uplugin"):
        raw_descriptor = descriptor_path.read_text(encoding="utf-8-sig")
        if "markerless" not in (raw_descriptor + descriptor_path.stem).lower():
            continue
        descriptor = json.loads(raw_descriptor)
        if "markerless" not in (descriptor.get("FriendlyName", "") + descriptor_path.stem).lower():
            continue
        binaries = sorted(str(path) for path in (descriptor_path.parent / "Binaries/Win64").glob("*.dll"))
        findings.append({
            "name": descriptor_path.stem,
            "descriptor_path": str(descriptor_path),
            "descriptor_sha256": sha256(descriptor_path),
            "descriptor": descriptor,
            "binaries": binaries,
        })
    source = Path(config["source_video"])
    actual_hash = sha256(source) if source.is_file() else None
    project = Path(config["expected_project_directory"])
    project_descriptors = sorted(project.glob("*.uproject")) if project.is_dir() else []
    project_entries = []
    for project_descriptor in project_descriptors:
        contents = json.loads(project_descriptor.read_text(encoding="utf-8-sig"))
        project_entries.append({"path": str(project_descriptor), "plugins": contents.get("Plugins", [])})
    required_plugins = ["MetaHuman", "CaptureManagerEditor", "PythonScriptPlugin", "EditorScriptingUtilities"]
    required_plugins += [plugin["name"] for plugin in findings]
    installed = bool(findings) and all(plugin["binaries"] for plugin in findings)
    result = {
        "engine_version": [build["MajorVersion"], build["MinorVersion"], build["PatchVersion"]],
        "markerless_installation_files_present": installed,
        "markerless_plugins": findings,
        "source_sha256": actual_hash,
        "source_hash_matches": actual_hash == config["source_sha256"],
        "project_descriptors": project_entries,
        "suggested_explicit_project_plugins": [{"Name": name, "Enabled": True} for name in required_plugins],
        "runtime_verified": False,
        "notes": [
            "Descriptor and binaries presence is only a disk check; wait for Launcher installation completion.",
            "Plugin dependencies come from the actual installed descriptor; no guessed Markerless technical plugin name is used.",
            "Run body solve only in expected_project_directory with a real D3D RHI, not -NullRHI.",
            "No solve, license action, engine launch, or project modification has occurred in this preflight.",
        ],
    }
    print(json.dumps(result, indent=2))
    return 0 if installed and result["source_hash_matches"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
