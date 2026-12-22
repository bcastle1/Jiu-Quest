"""Collect native motion, wardrobe and neutral registration receipts for the game.

The input config names a motion-report JSON and optional wardrobe-report JSON
per shot. A greeting carries native wardrobe receipts by key frame. Private
native packages and diagnostic images stay outside the shipped catalog.
"""
import argparse
import hashlib
import json
from pathlib import Path


def read(root,path):
    return json.loads((root/path).read_bytes())


def match_wardrobe_sources(shot, report, sources):
    """The garment, selected-head fitting and motion fields share each camera pose."""
    state = {c["frame"]:c["state"] for c in report["captures"] if c["camera"]==shot["camera"]}
    frames = {key["sourceFrame"] for key in shot.get("keys",[])} or {0}
    poses = {}
    for frame in sorted(frames):
        receipt = sources.get(str(frame),sources.get("neutral"))
        assert receipt, "Missing native wardrobe at frame "+str(frame)
        assert receipt["cameraRig"]==report["spec"]["cameras"][shot["camera"]]
        assert receipt["horizontalFov"]==report["spec"]["cameraFov"]
        assert receipt["outfits"]==report["spec"]["outfitMeshes"]
        for short,role in (("lead","Attacker"),("other","Defender")):
            actual = state[frame]["roles"][role]["allBonesSha256"]
            if actual!=receipt["rolePoseHashes"][short]:
                raise ValueError(f"{shot['moveId']}/{shot['camera']} frame {frame}: {role} movie and wardrobe poses differ")
        poses[str(frame)] = receipt["nativeResultSha256"]
    return poses


def motion_assets(shots, repo):
    """Collect the file set used by all native motion surfaces, including the two neutral body masks."""
    references = {}
    sizes = {}

    def collect(value, found):
        if isinstance(value, str) and value.startswith("/assets/stance-motion/"):
            found.add(value)
        elif isinstance(value, dict):
            for item in value.values():
                collect(item, found)
        elif isinstance(value, list):
            for item in value:
                collect(item, found)

    for shot in shots:
        name = shot["moveId"]+"/"+shot["performerSide"]+"-"+shot["camera"]
        found = set()
        collect(shot, found)
        if not shot.get("wardrobe") or any(key.get("wardrobe") is None for key in shot.get("keys", [])):
            for role in ("lead", "other"):
                found.add("/assets/stance-motion/room/"+shot["camera"]+"-"+role+"-body.webp")
        for url in found:
            references.setdefault(url, []).append(name)
        sizes[name] = {"files":len(found)}

    files = {}
    for url, shots_using in sorted(references.items()):
        path = (repo/"public"/url.lstrip("/")).resolve()
        assert path.is_relative_to((repo/"public/assets/stance-motion").resolve()) and path.suffix in {".png",".webp"}
        payload = path.read_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        if not url.startswith("/assets/stance-motion/room/"):
            assert path.stem.endswith("-"+digest[:12]), "Unfingerprinted motion file "+url
        files[url] = {"bytes":len(payload),"sha256":digest,"shots":sorted(shots_using)}
        for name in shots_using:
            sizes[name]["bytes"] = sizes[name].get("bytes",0)+len(payload)
    return {"files":files,"shots":dict(sorted(sizes.items())),"uniqueFiles":len(files),
            "uniqueBytes":sum(file["bytes"] for file in files.values())}


def runtime_wardrobe(value, public=None):
    # An indoor cutout composites directly over its own calibrated room.
    # Only an opaque tatami surface reads a body backdrop after fitting.
    if value.get("subjectMatte"):
        value.pop("bodyBackdrop",None)
    if public is not None:
        from pack_stance_garments import garment_atlas
        value["garmentAtlas"] = garment_atlas(public,value)
    return value


def main(config,repo):
    inputs=json.loads(config.read_bytes());root=config.parent
    archived=read(repo,"tools/retired_stance.json")["shot"]
    catalog=[];pins={}
    for source in inputs:
        raw=read(root,source["motion"])
        if raw["moveId"] in (archived["moveId"], "stance_sumo"):
            continue
        proof=raw.pop("verification")
        url=raw["motion"]["atlas"]
        local=repo/"public"/url.lstrip("/")
        if raw["moveId"] == "match_greeting" and not local.is_file():
            local = repo/"tools"/"assets"/"standing-reference"/local.name
        assert hashlib.sha256(local.read_bytes()).hexdigest()==proof["atlasSha256"]
        key='/'.join([raw["moveId"],raw["performerSide"]+'-'+raw["camera"]])
        assert key not in pins
        if source.get("wardrobe"):
            raw.update(read(root,source["wardrobe"]))
            runtime_wardrobe(raw["wardrobe"])
        if source.get("bodyFits"):
            raw["bodyFits"]=read(root,source["bodyFits"])
        if raw["moveId"] in ("standing_stance","match_greeting"):
            slot = "-opponent" if raw["performerSide"]=="opponent" else ""
            raw["background"]='/assets/stance-motion/room/'+raw["camera"]+slot+'-dojo.webp'
        assert raw.get("background"),"Missing genuine set "+key
        corrections = raw.pop("surfaceCorrections", {})
        if "0" in corrections and raw.get("wardrobe"):
            raw["wardrobe"]["presentation"]=corrections["0"]
        backgrounds = read(root,source["keyBackgrounds"]) if source.get("keyBackgrounds") else {}
        if raw["moveId"]=="match_greeting":
            assert set(backgrounds)=={str(key["sourceFrame"]) for key in raw["keys"]},"Missing greeting contact-shadow frames"
        for entry in raw.get("keys",[]):
            frame = str(entry["sourceFrame"])
            if backgrounds:
                url=backgrounds[frame]
                assert url.startswith("/assets/stance-motion/room/") and (repo/"public"/url.lstrip("/")).is_file()
                entry["background"]=url
            wardrobe=source["keyWardrobes"][frame]
            if wardrobe:
                entry["wardrobe"]=runtime_wardrobe(read(root,wardrobe)["wardrobe"],repo/"public" if len(raw["keys"])>1 else None)
                correction=corrections.get(str(entry["sourceFrame"]))
                if correction:entry["wardrobe"]["presentation"]=correction
            else:
                assert raw["moveId"] == "match_greeting" and entry["sourceFrame"] in (0,raw["frames"]-1)
                entry["wardrobe"]=None
                entry["sourceCrop"]=[510,255,1620,1080]
                if raw.get("bodyFits"):entry["bodyFits"]=raw["bodyFits"]
        if raw["moveId"] == "match_greeting":
            from build_standing_reference_neck import fit_greeting_motion
            fit_greeting_motion(raw, proof, repo/"public", local)
        proof["wardrobeSources"] = {frame:read(root,receipt) for frame,receipt in source["wardrobeSources"].items()}
        movie = read(root,source["nativeReport"])
        proof["matchedWardrobeFrames"] = match_wardrobe_sources(raw,movie,proof["wardrobeSources"])
        catalog.append(raw)
        pins[key]=proof
    required={"standing_stance":4,"match_greeting":1,"stance_boxing":2,"stance_muay_thai":2,
              "stance_sambo":3,"stance_karate":1}
    assert len(pins)==sum(required.values())
    for move,count in required.items():
        assert sum(s["moveId"]==move for s in catalog)==count,move
    ordered=sorted(catalog,key=lambda s:(s["moveId"],s["performerSide"],s["camera"]))
    body="// Written by tools/build_stance_motion_manifest.py from verified native captures.\n"
    body+="export const standingMotionShots = Object.freeze([\n"
    for row in ordered:body+="  "+json.dumps(row,separators=(",",":"))+",\n"
    (repo/"src/unreal/standingMotion.data.js").write_text(body+"]);\n",encoding="utf-8")
    recipe=(repo/"tools/unreal_standing_portrait.json").read_bytes().replace(b"\r\n",b"\n")
    evidence={"schema":1,"neutralPose":{"package":json.loads(recipe)["package"],"recipeSha256":hashlib.sha256(recipe.replace(b"\n",b"\r\n")).hexdigest(),"portableRecipeSha256":hashlib.sha256(recipe).hexdigest()},"shots":pins}
    # Keep the archived take authenticated without loading it into the game.
    old_key=archived["moveId"]+"/"+archived["performerSide"]+"-"+archived["camera"]
    evidence["shots"][old_key]=read(repo,"tools/standing_motion_receipts.json")["shots"][old_key]
    inventory=motion_assets([*ordered,archived],repo)
    inventory_file=root/"stance-motion-asset-inventory.json"
    inventory_file.write_text(json.dumps(inventory,indent=2,sort_keys=True)+"\n",encoding="utf-8")
    # The review copy also records shot membership. Preserve the full content
    # digest of each runtime file in the source receipts used by release QA.
    evidence["assets"]={url:{"bytes":file["bytes"],"sha256":file["sha256"]} for url,file in inventory["files"].items()}
    evidence["assetTotals"]={"files":inventory["uniqueFiles"],"bytes":inventory["uniqueBytes"]}
    (repo/"tools/standing_motion_receipts.json").write_text(json.dumps(evidence,indent=2,sort_keys=True)+"\n",encoding="utf-8")


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("config",type=Path)
    p.add_argument("repo",type=Path)
    a=p.parse_args()
    main(a.config,a.repo)
