"""Register genuine gi fabric where a neutral shoulder intersects the original neck mesh."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from standing_capture_geometry import read_canvas, source_shot, validate_camera


def read(file):
    return json.loads(file.read_text(encoding="utf-8-sig"))


def register(common, cloth, layout, output, preset=None, dean_white=None, standard=None):
    camera, sequence = layout["camera"], layout["sequence"]
    records = []
    folders=[common,cloth]
    if dean_white:folders.append(dean_white)
    if standard:folders.append(standard)
    for folder in folders:
        report,result = read(folder/"report.json"),read(folder/"job-result.json")
        validate_camera(report,camera,sequence)
        if report["status"]!="complete" or not result["ok"]:raise ValueError(f"Incomplete captures: {folder}")
        records.append((folder,result,report))
    fixed_bones=None
    def pixels(record,name,box):
        nonlocal fixed_bones
        path,digest,state = source_shot(*record,camera,name)
        bones=tuple(state["roles"][role]["allBonesSha256"][part]
                    for role in ("Attacker","Defender") for part in ("body","outfit"))
        if fixed_bones is not None and bones!=fixed_bones:
            raise ValueError(f"Standing body or garment changed during the collar capture: {path}")
        fixed_bones=bones
        return read_canvas(path,digest,camera,box).astype(np.float32),digest
    out={}
    output.mkdir(parents=True,exist_ok=True)
    registrations=layout["deanCollars"] if dean_white else layout["collars"]
    for role,registration in registrations.items():
        box=registration["region"]
        if dean_white:
            pair0,p0=pixels(records[0],f"mixed__{role}-dean",box)
            pair1,p1=pixels(records[2],f"mixedwhite__{role}-dean",box)
        else:
            pair0,p0=pixels(records[0],f"{preset}__{role}-bald-black" if preset else "ref__base",box)
            pair1,p1=pixels(records[0],f"{preset}__{role}-bald-white" if preset else f"ref__{role}-gi-white",box)
        fabric0,f0=pixels(records[1],"no-bodies",box)
        fabric1,f1=pixels(records[1],f"{role}-cloth",box)
        normal=(pair1-pair0).mean(axis=2)
        unobstructed=(fabric1-fabric0).mean(axis=2)
        eligible=np.ones_like(unobstructed)
        extra={}
        if dean_white or standard:
            reference=records[0] if dean_white else records[-1]
            standard0,s0=pixels(reference,"ref__base",box)
            standard1,s1=pixels(reference,f"ref__{role}-gi-white",box)
            observed=(standard1-standard0).mean(axis=2)
            # Keep the actual opening of the live model's lapels, even where
            # the clothing-only shot reveals a sleeve behind the bare neck.
            eligible=np.clip((observed-5)/np.maximum(unobstructed-8,35),0,1)
            extra={"referenceBase":s0,"referenceWhite":s1}
            if dean_white:
                # The near cheek shadows the returned front collar. Its
                # registered dark/white pair measures that fabric and its
                # real illumination; warm reflected light on exposed neck
                # skin has a different black-frame chroma.
                warmth=standard0[:,:,0]-standard0[:,:,2]
                cloth_chroma=np.clip((32-warmth)/19,0,1)
                response=(standard1-standard0).min(axis=2)
                eligible=np.clip((response-9)/27,0,1)*cloth_chroma
        # A genuine collar opening also reveals the actor's skin. Only restore
        # missing cloth inside the measured shoulder break, on photographed
        # garment pixels. Dark holes need actual skin in the native RGB pair.
        exposed=(pair0[:,:,0]-pair0[:,:,2]>4) & (pair1[:,:,0]-pair1[:,:,2]>5)
        candidate=(unobstructed>70) & (normal<55) & (unobstructed-normal>68) & exposed & (eligible>.30)
        n,labels,stats,_=cv2.connectedComponentsWithStats(np.uint8(candidate),8)
        largest=np.flatnonzero(stats[1:,cv2.CC_STAT_AREA]>=5)+1
        core=np.uint8(np.isin(labels,largest))
        # Pores and the cloth's fine weave can detach a few pixels at the
        # neckline. Keep those measured pixels near a confirmed intersection.
        near=cv2.dilate(core,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(19,19)))
        core|=np.uint8(candidate)&near
        # Taper the perimeter across native subpixel coverage.
        alpha=cv2.GaussianBlur(cv2.dilate(core,np.ones((5,5),np.uint8)).astype(np.float32),(5,5),.56)
        alpha*=np.clip((unobstructed-24)/46,0,1)*eligible
        matte=np.uint8(np.rint(255*alpha))
        evidence={"sources":{"base":p0,"white":p1,"clothBase":f0,"clothWhite":f1,**extra},"pixels":int(np.rint(alpha.sum()))}
        node={"box":box,**evidence}
        if matte.any():
            base,white=(standard0,standard1) if dean_white else (fabric0,fabric1)
            light=np.maximum(0,white-base)
            for name, rgb in (("base",base),("jacket",light)):
                filename=output/f"{camera}-{role}-{name}.png"
                rgba=np.uint8(np.dstack((rgb.clip(0,255),matte)))
                Image.fromarray(rgba).save(filename)
                node[name]={"file":str(filename.resolve()),"sha256":hashlib.sha256(filename.read_bytes()).hexdigest()}
        out[role]=node
    return out


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("common","cloth","layout","output"):parser.add_argument(name,type=Path)
    parser.add_argument("--preset",help="verify a single preset's bald shoulder against the same photographed fabric")
    parser.add_argument("--dean-white",type=Path,help="additional paired native mixed white exposures of Dean")
    parser.add_argument("--standard",type=Path,help="original full dark and white garment references for a preset")
    args=parser.parse_args()
    patches=register(args.common,args.cloth,read(args.layout),args.output,args.preset,args.dean_white,args.standard)
    (args.output/"collar-cloth.json").write_text(json.dumps(patches,indent=2)+"\n",encoding="utf-8")
    print({role:row["pixels"] for role,row in patches.items()})
