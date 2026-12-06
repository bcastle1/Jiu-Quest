"""Extract the chosen face and neck for transfer from each native standing camera."""
import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

import build_standing_hairstyles as hair
from standing_capture_geometry import NATIVE_SIZE, SCENE_CROP, SITE_SIZE, read_canvas


def reference_canvas(entry, camera):
    file = Path(entry["file"])
    if hashlib.sha256(file.read_bytes()).hexdigest() != entry["sha256"]:
        raise ValueError(f"Changed native headless reference {file}")
    with Image.open(file) as image:
        if image.size == NATIVE_SIZE:
            return read_canvas(file, entry["sha256"], camera)
        if image.size == (1280,720):
            x,y,w,h = SCENE_CROP[camera]
            box = (x/2, y/2, (x+w)/2, (y+h)/2)
            return np.asarray(image.convert("RGB").resize(SITE_SIZE, Image.Resampling.LANCZOS, box=box))
        if image.size == SITE_SIZE and entry.get("sceneCrop") == list(SCENE_CROP[camera]):
            return np.asarray(image.convert("RGB"))
    raise ValueError(f"Unregistered native canvas {file}")


def standing_cloth_occlusion(rgb, headless_dark, garment_response, visible_white=None, nose_y=None,
                             reference_black=None, reference_white=None):
    """Cloth coverage [0,1] from registered native pixels in a common crop.

    garment_response is the nonnegative RGB (or grayscale) white-minus-black
    material response of the visible, headless gi. nose_y is crop-local.
    """
    seen=np.asarray(rgb,dtype=np.float32)
    dark=np.asarray(headless_dark,dtype=np.float32)
    change=np.asarray(garment_response,dtype=np.float32)
    response=change.mean(axis=2) if change.ndim==3 else change
    garment=((response-5)/12).clip(0,1)
    error=np.max(np.abs(seen-dark),axis=2)
    # Small lighting and sampling differences in genuinely unchanged black
    # cloth must survive a filled or feathered native face contour.
    confidence=((14-error)/8).clip(0,1)
    def white_cloth(rgb_white):
        # The white collar bounces some light onto the underside of a face.
        # That surface retains its native skin chroma in the white exposure.
        blue_ratio=(rgb_white[:,:,2]+4)/(rgb_white[:,:,0]+4)
        return ((blue_ratio-.42)/.18).clip(0,1)
    if reference_black is not None and reference_white is not None:
        # The original head casts a genuine shadow on its collar. Compare the
        # selected face to that lit scene where both original exposures
        # independently identify the same garment pixel beneath the shadow.
        dark_reference=np.asarray(reference_black,dtype=np.float32)
        light_reference=np.asarray(reference_white,dtype=np.float32)
        original_change=(light_reference-dark_reference).min(axis=2)
        same_pixel=np.max(np.abs(dark_reference-seen),axis=2)
        photographed=(((original_change-9)/19).clip(0,1)*((14-same_pixel)/8).clip(0,1)
                      *white_cloth(light_reference))
        confidence=np.maximum(confidence,photographed)
    if visible_white is not None:
        light=np.asarray(visible_white,dtype=np.float32)
        delta=light-seen
        ratio=(delta.mean(axis=2)/np.maximum(response,8)).clip(0,1)
        photographed=(((delta.min(axis=2)-17)/33).clip(0,1)*((ratio-.25)/.46).clip(0,1)
                      *white_cloth(light))
        confidence=np.maximum(confidence,photographed)
    if nose_y is not None:
        garment=garment*((np.arange(seen.shape[0])[:,None]-nose_y+24)/12).clip(0,1)
    return garment*confidence


def skin_silhouette(rgb, blank, lights, points, origin, garment_response=None, reference_black=None,
                    reference_white=None):
    """Keep the native skin and facial hair visible above and inside the gi."""
    rgb, blank = rgb.astype(np.float32), blank.astype(np.float32)
    yy, xx = np.mgrid[:hair.SIZE, :hair.SIZE]
    joints = {k: np.asarray(v)-origin for k,v in points.items()}
    ears = (joints["FACIAL_L_Ear"] + joints["FACIAL_R_Ear"])/2
    lip = joints["FACIAL_C_LipLower"]
    nose = joints["FACIAL_C_NoseTip"]
    neck = joints["neck_01"]
    center = np.mean([ears, nose], axis=0)
    extent = max(70, np.linalg.norm(lip-ears)*1.12)
    region = ((np.abs(xx-center[0]) < extent*1.65) & (yy > ears[1]-extent*1.86)
              & (yy < max(neck[1],lip[1])+extent*.60))
    delta = np.max(np.abs(rgb-blank), axis=2)
    changed = ((delta-3)/15).clip(0,1)*region
    # A low-resolution headless reference may differ slightly along high-
    # contrast folds. The independently colored native cloth identifies these.
    if lights is not None:
        changed *= 1 - ((lights.astype(np.float32)-rgb).min(axis=2)/36).clip(0,1)
    core = np.uint8(changed > .24)
    n, labels, _, _ = cv2.connectedComponentsWithStats(cv2.morphologyEx(core, cv2.MORPH_CLOSE, hair.kernel(2)))
    if n < 2:
        raise ValueError("Missing head against its headless reference")
    seeds = np.zeros_like(core)
    for name in ("FACIAL_L_Eye", "FACIAL_R_Eye", "FACIAL_C_NoseTip", "FACIAL_C_Forehead", "FACIAL_C_LipLower", "head"):
        if name in joints:
            cv2.circle(seeds, tuple(np.rint(joints[name]).astype(int)), 5, 1, -1)
    totals = np.bincount(labels[seeds.astype(bool)], minlength=n)
    totals[0] = 0
    component = np.argmax(totals)
    if not totals[component]:
        raise ValueError("Facial landmarks miss visible head pixels")
    selected = np.uint8(labels == component)*255
    contours,_ = cv2.findContours(selected, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(selected)
    cv2.drawContours(filled, contours, -1, 255, cv2.FILLED)
    interior = cv2.erode(filled, hair.kernel(2)).astype(np.float32)/255
    fringe = cv2.dilate(filled,hair.kernel(1)).astype(np.float32)/255
    alpha = np.maximum(interior, fringe*changed)
    if garment_response is not None:
        alpha*=1-standing_cloth_occlusion(rgb,blank,garment_response,lights,nose[1],
                                         reference_black,reference_white)
        # Cloth removal can disconnect a dark jacket fold that shared one
        # contour with the jaw. Keep only the area attached to the real face.
        pieces,ids,_,_=cv2.connectedComponentsWithStats(np.uint8(alpha>.055))
        if pieces>2:
            hits=np.bincount(ids[seeds.astype(bool)],minlength=pieces)
            hits[0]=0
            if hits.max():
                connected=cv2.dilate(np.uint8(ids==hits.argmax()),hair.kernel(1))
                alpha*=connected
    if alpha.sum() < 1500 or alpha.sum() > 43000:
        raise ValueError(f"Unexpected visible head area {alpha.sum():.0f} pixels")
    return np.uint8(np.rint(alpha*255))


def save_mask(alpha, origin, output, role, key):
    image = Image.fromarray(alpha)
    bounds = image.getbbox()
    if bounds is None or min(bounds[:2]) == 0 or max(bounds[2:]) == hair.SIZE:
        raise ValueError(f"Missing or clipped native head mask: {role}/{key}")
    left,top,right,bottom = bounds
    mask = Image.new("RGBA", (right-left,bottom-top), "white")
    mask.putalpha(image.crop(bounds))
    directory = output / "head-masks" / role
    directory.mkdir(parents=True, exist_ok=True)
    buffer = BytesIO()
    mask.save(buffer, format="WEBP", lossless=True, method=6)
    hair.publish(directory / (key+".webp"), buffer.getvalue())
    return [left+origin[0],top+origin[1],right-left,bottom-top]


def remove_collar(alpha, origin, measured, folder):
    patch_file = folder / measured["file"]
    if hashlib.sha256(patch_file.read_bytes()).hexdigest() != measured["sha256"]:
        raise ValueError(f"Changed native collar registration: {patch_file}")
    x,y = origin
    a,b,w,h = measured["box"]
    canvas = Image.new("L", (hair.SIZE,hair.SIZE))
    with Image.open(patch_file) as patch:
        if patch.size != (w,h): raise ValueError("Changed collar mask dimensions")
        canvas.paste(patch.convert("L"),(a-x,b-y))
    return np.uint8(np.rint(alpha.astype(float)*(1-np.asarray(canvas)/255)))


def build(native, pose, headless, pack, mattes, output, available, collar_fits=None, legacy_collars=None, wardrobe=None):
    camera, faces = pose["camera"], hair.read_json(hair.DATA / "athletePresetStanding.json")
    blank = reference_canvas(headless, camera)
    if pack["standingRender"]["sequence"] != pose["sequence"] or pack["standingRender"]["camera"] != camera:
        raise ValueError("Legacy head geometry is from a different camera or sequence")
    entries = pack["standing"]["variants"]
    legacy_fits = hair.read_json(legacy_collars) if legacy_collars else {}
    boxes = {}
    for role in pose["origins"]:
        x,y = origin = pose["origins"][role]
        steady = blank[y:y+hair.SIZE,x:x+hair.SIZE]
        response=None
        reference_black=reference_white=None
        if wardrobe:
            white=reference_canvas(wardrobe[role+"-gi"],camera)[y:y+hair.SIZE,x:x+hair.SIZE].astype(np.float32)
            cloth_white=reference_canvas(wardrobe[role+"-cloth"],camera)[y:y+hair.SIZE,x:x+hair.SIZE].astype(np.float32)
            cloth_dark=reference_canvas(wardrobe["no-bodies"],camera)[y:y+hair.SIZE,x:x+hair.SIZE].astype(np.float32)
            # Both passes must show this role's material. A warm bounce on
            # exposed body skin or a garment hidden by it contributes no face mask.
            response=np.minimum(white-steady,cloth_white-cloth_dark).clip(0,255)
            if "reference-black" in wardrobe and role+"-reference-white" in wardrobe:
                reference_black=reference_canvas(wardrobe["reference-black"],camera)[y:y+hair.SIZE,x:x+hair.SIZE]
                reference_white=reference_canvas(wardrobe[role+"-reference-white"],camera)[y:y+hair.SIZE,x:x+hair.SIZE]
        result = boxes[role] = {}
        for face in faces:
            if face not in pose["landmarks"][role] and available:
                continue
            bare = hair.load_roster(native,"standing-hairless",face,role,"black",pose)
            light = hair.load_roster(native,"standing-hairless",face,role,"white",pose)
            alpha = skin_silhouette(bare,steady,light,pose["landmarks"][role][face],origin,response,
                                    reference_black,reference_white)
            if collar_fits:
                measured = hair.read_json(collar_fits/f"{face}.json")["roles"][role]["collar"]["correction"]
                alpha = remove_collar(alpha, origin, measured, collar_fits)
            result[face+"-shaved"] = save_mask(alpha,origin,output,role,face+"-shaved")
            with Image.open(mattes/f"{face}-{role}.png") as groom:
                if groom.size != SITE_SIZE: raise ValueError("Unregistered native groom")
                strands = np.asarray(groom.convert("L").crop((x,y,x+hair.SIZE,y+hair.SIZE)))
            result[face+"-groom"] = save_mask(strands,origin,output,role,face+"-groom")
            combined = np.uint8(np.rint(255-(255-alpha.astype(float))*(255-strands)/255))
            result[face+"-natural"] = save_mask(combined,origin,output,role,face+"-natural")
        rendered_heads={}
        rendered_grooms={}
        for entry in entries:
            if entry["hairColor"] != "black":
                continue
            face,haircut,beard = (entry[k] for k in ("face","hair","beard"))
            key = "-".join([face,haircut,beard])
            rgb = hair.crop(Path(entry["file"]),role,entry["sha256"],pose)
            alpha = skin_silhouette(rgb,steady,None,pose["landmarks"][role][face],origin,response,
                                    reference_black,reference_white)
            correction = legacy_fits.get(role,{}).get(face)
            if correction: alpha = remove_collar(alpha, origin, correction, legacy_collars.parent)
            rendered_heads[(face,haircut,beard)]=alpha
        for face in ("original","dean"):
            for haircut in ("fringe","skin-fade","coily-fade","coil-buzz"):
                try:
                    shaved=hair.load_legacy(entries,face,role,"shaved",pose)
                    dark=hair.load_legacy(entries,face,role,haircut,pose)
                    grey=hair.load_legacy(entries,face,role,haircut,pose,"grey")
                except FileNotFoundError:
                    if available:continue
                    raise
                frame=hair.calibrated_scalp(shaved,role,face,pose)
                native_groom=hair.extract_material_groom(dark,shaved,grey,None,None,frame,dyed=False,
                                                         tight=haircut in hair.FITTED)
                name=face+"-"+haircut+"-groom"
                strands=np.asarray(native_groom.getchannel("A"))
                rendered_grooms[(face,haircut)]=strands
                result[name]=save_mask(strands,origin,output,role,name)
        for (face,haircut,beard),alpha in rendered_heads.items():
            strands=rendered_grooms.get((face,haircut))
            if strands is not None:
                # A dark strand can match dark cloth. Its independently
                # measured material response puts it back in front of the gi.
                alpha=np.uint8(np.rint(255-(255-alpha.astype(float))*(255-strands)/255))
            key="-".join((face,haircut,beard))
            result[key]=save_mask(alpha,origin,output,role,key)
    return boxes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("native","pose","headless","pack","mattes","output","metadata"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--available",action="store_true")
    parser.add_argument("--collar-fits", type=Path, help="registered bald gi collar corrections from the wardrobe builder")
    parser.add_argument("--legacy-collars", type=Path, help="Standard and Dean native collar registrations")
    parser.add_argument("--wardrobe", type=Path, help="per-view native headless and garment-only black/white exposures")
    args = parser.parse_args()
    boxes = build(args.native,hair.read_json(args.pose),hair.read_json(args.headless),hair.read_json(args.pack),
                  args.mattes,args.output,args.available,args.collar_fits,args.legacy_collars,
                  hair.read_json(args.wardrobe) if args.wardrobe else None)
    args.metadata.write_text(json.dumps(boxes, indent=2)+"\n",encoding="utf-8")
