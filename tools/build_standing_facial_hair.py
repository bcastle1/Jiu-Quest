"""Rebuild standing facial-hair patches from the registered Unreal camera captures.

Pass the ClaudeLook out directory. The standing-shave jobs capture each male
preset bald with and without its authored facial hair, in both roles and both
cameras of LS_StandingReference. Standard and Dean already have these plates.
The native style donors are the same ones used by build_unreal_facial_hair.py.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
UNREAL = ROOT / "src/unreal"
ART = PUBLIC / "assets/unreal-athlete/standing-beards"
STYLES = ("none", "stubble", "moustache", "goatee", "short-beard")
DONORS = {"stubble": "dean", "moustache": "victor", "goatee": "victor", "short-beard": "isaiah"}
CAMERAS = {"side": (510, 255, 2130, 1335), "front": (320, 120, 2240, 1400)}
LANDMARKS = ("leftEye", "rightEye", "leftEar", "rightEar", "leftCheek", "rightCheek", "nose", "lipUpper", "lipLower", "chin")


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def rect(box):
    x, y, w, h = box
    return (x, y, x+w, y+h)


def native_pair(captures, face, view, cameras):
    cam, role, box = (view["source"][key] for key in ("camera", "role", "box"))
    stage = PUBLIC / "assets/unreal-positions" / ("standing" if cam == "side" else "standing-front")
    if face in ("original", "dean"):
        base_path = stage / ("base.webp" if face == "original" else f"heads/{role}-base-dean.webp")
        base = Image.open(base_path).convert("RGB")

        def with_beard(beard):
            head = Image.open(stage / f"heads/{role}-{face}-shaved-black-{beard}.webp").convert("RGBA")
            image = base.copy()
            image.paste(head, tuple(cameras[cam]["headBoxes"][role][:2]), head)
            return np.asarray(image.crop(rect(box)), dtype=float)

        return with_beard("none"), with_beard("stubble")
    if face == "cameron":
        # Cameron's native preset has no beard or moustache groom.
        image = Image.open(stage / f"hair-bases/{face}/{role}-base.webp").convert("RGB")
        clean = np.asarray(image.crop(rect(box)), dtype=float)
        return clean, clean

    hits = sorted(captures.glob(f"standing-shave-*/{cam}__{face}__clean.0000.png"), reverse=True)
    for hit in hits:
        receipt = hit.parent / "job-result.json"
        if not receipt.is_file() or not read(receipt)["ok"]:
            continue
        records = {s["file"]: s for s in read(receipt)["outputs"]}
        report = read(hit.parent / "report.json")
        expected = "/Game/StandingPortrait_20261206_v4a/LS_StandingReference"
        if report["spec"]["sequence"] != expected:
            raise ValueError(f"Wrong native standing sequence for {face}")

        def registered_plate(style):
            path = hit.with_name(f"{cam}__{face}__{style}.0000.png")
            if hashlib.sha256(path.read_bytes()).hexdigest() != records[path.name]["sha256"]:
                raise ValueError(f"Changed standing capture {path}")
            image = Image.open(path).convert("RGB")
            if image.size != (2560,1440):
                raise ValueError(f"Unregistered camera size for {path}")
            return np.asarray(image.resize((1620,1080), Image.Resampling.LANCZOS, box=CAMERAS[cam]).crop(rect(box)), dtype=float)

        return registered_plate("clean"), registered_plate("authored")
    raise ValueError(f"No completed native standing shave for {face}")


def smoothstep(low, high, values):
    t = ((values-low)/(high-low)).clip(0,1)
    return t*t*(3-2*t)


def jaw_region(view, xx, yy):
    points = view['landmarks']
    eye = min(points['leftEye'][1], points['rightEye'][1])
    chin = points['chin'][1]
    span = chin-eye
    side = [points[k][0] for k in LANDMARKS]
    # Sideburns can start at ear height and native long beards reach below
    # the chin. Exclude shoulder corrections and stochastic room highlights.
    return (smoothstep(eye-.53*span, eye-.40*span, yy) * (1-smoothstep(chin+.70*span,chin+.83*span,yy))
            * smoothstep(min(side)-.64*span,min(side)-.53*span,xx)
            * (1-smoothstep(max(side)+.53*span,max(side)+.64*span,xx)))


def sample(image, coords):
    h,w = image.shape[:2]
    x,y = coords[:,:,0].clip(0,w-1),coords[:,:,1].clip(0,h-1)
    x0,y0 = x.astype(int), y.astype(int)
    x1,y1 = (x0+1).clip(max=w-1),(y0+1).clip(max=h-1)
    dx,dy = (x-x0)[:,:,None],(y-y0)[:,:,None]
    return (image[y0,x0]*(1-dx)+image[y0,x1]*dx)*(1-dy) + (image[y1,x0]*(1-dx)+image[y1,x1]*dx)*dy


def native_groom(clean, authored, view, style):
    # Recover the photographed antialiased strands with their native highlights.
    # Inverting the donor skin composite lets the new athlete keep their own skin.
    delta = authored-clean
    alpha = np.maximum(-delta/np.maximum(1,clean), delta/np.maximum(1,255-clean)).max(axis=2).clip(0,1)
    yy,xx = np.indices(clean.shape[:2])
    points = view["landmarks"]
    support = smoothstep(2,6,np.abs(delta).max(axis=2))
    support *= jaw_region(view, xx, yy)
    if style == "moustache":
        # Victor's native moustache and soul patch are separate grooms. The
        # moustache tapers near the corners of the mouth, above the lower lip.
        support *= 1-smoothstep(points["lipLower"][1]+.5, points["lipLower"][1]+3, yy)
        half_width = max(13,abs(points["leftCheek"][0]-points["rightCheek"][0])*.54)
        support *= 1-smoothstep(half_width, half_width+5, abs(xx-points["lipUpper"][0]))
    premult = (authored-clean*(1-alpha[:,:,None])).clip(0,255)
    return np.dstack((premult*support[:,:,None],alpha*support))


def map_face(donor, target, donor_clean, target_clean):
    # Both cuts already share camera, role and stance. Move the donor's
    # eyes, cheeks, ears, lips and chin onto the selected native face.
    a = np.array([target["landmarks"][n] for n in LANDMARKS])
    b = np.array([donor["landmarks"][n] for n in LANDMARKS])
    affine = np.linalg.lstsq(np.column_stack((a,np.ones(len(a)))),b,rcond=None)[0]
    yy,xx = np.indices(target_clean.shape[:2])
    coords = xx[:,:,None]*affine[0] + yy[:,:,None]*affine[1] + affine[2]
    residual = b-(a@affine[:2]+affine[2])
    weights = ((xx[:,:,None]-a[:,0])**2 + (yy[:,:,None]-a[:,1])**2 + 1)**-1.25
    coords += (weights@residual)/weights.sum(axis=2,keepdims=True)

    # Correct the profile lip contour from each actual clean photograph.
    # Do not wrap a frontal moustache around the back-facing camera.
    if 60 < abs(target["yaw"]) < 110:
        def skin(rgb):
            return (rgb[:,:,0]>20)&(rgb[:,:,0]>rgb[:,:,1]+3)&(rgb[:,:,0]>rgb[:,:,2]+5)
        source_skin, dest_skin = skin(donor_clean), skin(target_clean)
        front = -1 if target["yaw"] > 0 else 0
        top = max(0, int(target["landmarks"]["noseBridge"][1]))
        bottom = min(dest_skin.shape[0], int(target["landmarks"]["chin"][1])+3)
        for row in range(top,bottom):
            pixels = np.flatnonzero(dest_skin[row])
            if not len(pixels):
                continue
            edge = pixels[front]
            u,v = coords[row,edge]
            src = np.flatnonzero(source_skin[int(np.clip(round(v),0,len(source_skin)-1))])
            if len(src):
                offset = np.clip(src[front]-u,-10,10)
                coords[row,:,0] += offset*np.exp(-((xx[row]-edge)/34)**2)
    return coords


def write_patch(path, rgb, alpha, origin):
    data = np.dstack((rgb.clip(0,255),alpha.clip(0,1)*255)).round().astype("uint8")
    patch = Image.fromarray(data)
    bounds = patch.getchannel("A").getbbox()
    if not bounds:
        return None
    l,t,r,b = bounds
    patch.crop(bounds).save(path, lossless=True, method=6)
    return [origin[0]+l, origin[1]+t, r-l, b-t]


def build(captures, names):
    by_face = read(UNREAL/"athleteFaceAngles.json")["faces"]
    female = read(UNREAL/"feminineBodyFaces.json")
    cameras = read(UNREAL/"standingAnimationArt.json")
    manifest = UNREAL/"standingFacialHair.json"
    boxes = read(manifest) if manifest.is_file() else {}
    names = names or [name for name in by_face if name not in female]
    for name in names:
        boxes[name] = {style:{} for style in STYLES}
        boxes[name]["erase"] = {style:{} for style in STYLES}
        (ART/name).mkdir(parents=True,exist_ok=True)
    for cam in CAMERAS:
        for role in ("lead","other"):
            key = f"{cam}-{role}"
            def view(name):
                return next(v for v in by_face[name]["views"] if v["source"]["camera"] == cam and v["source"].get("role") == role)
            plates = {name:native_pair(captures,name,view(name),cameras) for name in set(names)|set(DONORS.values())}
            grooms = {style:native_groom(*plates[name],view(name),style) for style,name in DONORS.items()}
            for name in names:
                target = view(name)
                clean,authored = plates[name]
                natural = clean if name == "original" else authored
                clean_delta = np.abs(clean-natural).max(axis=2)
                yy,xx = np.indices(clean.shape[:2])
                lower = jaw_region(target, xx, yy)
                for style in STYLES:
                    if style == "none":
                        result = clean
                    elif style == "stubble" and name in ("original","dean"):
                        result = authored
                    else:
                        donor = DONORS[style]
                        coords = map_face(view(donor),target,plates[donor][0],clean)
                        strands = sample(grooms[style],coords)
                        result = clean*(1-strands[:,:,3:4])+strands[:,:,:3]
                    # The local patch restores native skin and removes any
                    # extended beard silhouette before laying in the new groom.
                    change = np.maximum(clean_delta,np.abs(clean-result).max(axis=2))
                    alpha = lower*smoothstep(2,6,change)
                    bounds = write_patch(ART/name/f"{style}-{key}.webp", result, alpha, target["source"]["box"])
                    if bounds:
                        boxes[name][style][key] = bounds
                    # Cleared background or dark collar must be transparent
                    # when this cutout plays on top of a moving clip.
                    erase = lower*smoothstep(1,6,clean_delta)*(1-smoothstep(3,15,clean.max(axis=2)))
                    erase *= 1-smoothstep(2,12,np.abs(result-clean).max(axis=2))
                    if np.count_nonzero(erase > .25) >= 4:
                        erased = write_patch(ART/name/f"erase-{style}-{key}.webp",np.zeros_like(clean),erase,target["source"]["box"])
                        boxes[name]["erase"][style][key] = erased
    manifest.write_text(json.dumps(boxes,sort_keys=True,indent=2)+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("captures",type=Path)
    parser.add_argument("--faces",nargs="+")
    args = parser.parse_args()
    build(args.captures,args.faces)
