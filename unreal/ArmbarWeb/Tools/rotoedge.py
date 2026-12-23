"""Shared delivery metadata for the private FBX bake and the public study index."""
import json
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile

MOUNT = "straight-armlock-mount"  # Authored separately from the paired FBX deliveries.


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate key in rotoedge.json")
    return result


def load_registry(path):
    entries = json.loads(path.read_text(encoding="utf8"), object_pairs_hook=unique_keys)
    if not entries:
        raise ValueError("No paired takes registered in rotoedge.json")
    folders = set()
    for slug, entry in entries.items():
        if slug in (MOUNT, "constructor") or len(slug) > 64 or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug):
            raise ValueError(f"Invalid paired take ID: {slug}")
        folder = entry["folder"]
        if not isinstance(folder, str) or not folder.strip() or folder in folders:
            raise ValueError(f"Missing or duplicate delivery folder for {slug}")
        folders.add(folder)
        if type(entry["performer"]) is not int or entry["performer"] not in (1, 2):
            raise ValueError(f"Choose performer 1 or 2 for {slug}")
        # The staged viewer accepts these characters and Unreal reserves byte 64 for NUL.
        if not re.fullmatch(r"[A-Za-z0-9 -]{1,63}", entry["title"]) or not entry["title"].strip():
            raise ValueError(f"Invalid viewer title for {slug}")
        if "technique" in entry and not isinstance(entry["technique"], dict):
            raise ValueError(f"Expected a scored technique object for {slug}")
    return entries


REGISTRY = load_registry(Path(__file__).with_suffix(".json"))


def archive_pairs(paths, registry=REGISTRY):
    # The Rear Naked Choke delivery used Straight_Armlock_from_Guard filenames.
    # Match folders and put the registered performer in the upper/white skin.
    takes = {row["folder"]: (slug, row["performer"]) for slug, row in registry.items()}
    pairs = {}
    versions = {}
    unregistered = set()
    for path in paths:
        with ZipFile(path) as archive:
            for entry in archive.namelist():
                member = PurePosixPath(entry)
                if member.suffix.lower() != ".fbx" or len(member.parts) < 3:
                    continue
                folder = re.fullmatch(r"(.+)_anim_v(\d+)", member.parts[-3], re.I)
                actor = re.search(r"char_([12])_", member.name, re.I)
                if not folder or actor is None:
                    continue
                if folder[1] not in takes:
                    unregistered.add(folder[1])
                    continue
                slug, performer = takes[folder[1]]
                version = int(folder[2])
                if version < versions.get(slug, -1):
                    continue
                if version > versions.get(slug, -1):
                    versions[slug], pairs[slug] = version, {}
                pair = pairs[slug]
                role = 0 if int(actor[1]) == performer else 1
                if role in pair:
                    raise ValueError(f"Choose one export version for {slug}")
                pair[role] = (path, entry)
    # Some older ZIPs include the separately authored mounted arm lock.
    for folder in sorted(unregistered):
        print(f"Skipped animation folder outside rotoedge.json: {folder}")
    for slug, pair in pairs.items():
        if len(pair) != 2:
            raise ValueError(f"Need both fighters in {slug}")
        yield slug, pair


def merge_takes(previous, revisions):
    """Replace only the takes in a revision ZIP, retaining the rest of the private index."""
    merged = {}
    for batch in (previous, revisions):
        rows = {row["slug"]: row for row in batch}
        if len(rows) != len(batch):
            raise ValueError("Duplicate slug in motion index")
        merged.update(rows)
    return [merged[key] for key in sorted(merged)]


def study_index(takes, fps, registry=REGISTRY):
    slugs = {take["slug"] for take in takes}
    if len(slugs) != len(takes) or slugs != registry.keys():
        raise ValueError("Expected one baked motion per registered technique. "
                         f"Missing: {sorted(registry.keys() - slugs)}. Unknown: {sorted(slugs - registry.keys())}.")
    studies = []
    for take in sorted(takes, key=lambda row: row["slug"]):
        slug = take["slug"]
        entry = registry[slug]
        study = dict(slug=slug, title=entry["title"], frames=take["frames"], fps=fps,
                     width=1280, height=720, poster=True, styled=True)
        if "technique" in entry:
            study["technique"] = entry["technique"]
        studies.append(study)
    return studies
