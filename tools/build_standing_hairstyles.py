"""Extract and fit grooms from a registered standing camera's native Unreal captures.

Pass the native out directory, its corresponding Standard/Dean heads.json and
the pinned face parser used by build_athlete_hair_sprites.py. The original
side sources use the measured guides in standing_hairstyle_pose.json. A pose
produced by standing_capture_geometry.py uses actual facial landmarks and
the native hair-identification material pass for its own camera. Both paths
use genuine hair-on/off and black/white-gi pairs. --review writes comparisons.
"""
import argparse
import hashlib
import json
import os
from functools import lru_cache
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from build_athlete_hair_sprites import MODEL_HASH, STYLES as FRONT_STYLES, alpha_matte, kernel, read_json
from standing_capture_geometry import ACTORS, CAMERA_POSITION, read_canvas, source_shot

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "public/assets/unreal-positions/standing/hairstyles"
DATA = ROOT / "src/unreal"
# (left, top) in the published 1620 x 1080 crop of the native 2560 x 1440 still.
ORIGINS = {"lead": (389, 45), "other": (880, 0)}
SIZE = 400
COLORS = read_json(ROOT / "tools/athlete_hair_tones.json")
STYLES = {style: (face.lower(), groom) for style, (face, groom) in FRONT_STYLES.items()}
STYLES.update({"skin-fade": ("original", None), "coily-fade": ("original", None)})
FITTED = set(read_json(DATA / "athleteHairFit.json")["styles"])


def crop(path, role, digest, pose=None):
    origins = pose["origins"] if pose else ORIGINS
    camera = pose.get("camera", "side") if pose else "side"
    return read_canvas(path, digest, camera, (*origins[role], SIZE, SIZE))


@lru_cache(maxsize=None)
def roster_run(native, prefix, face, sequence=None, view="side"):
    for folder in sorted(native.glob(f"{prefix}-{face}-*"), reverse=True):
        result_file = folder / "job-result.json"
        if not result_file.is_file():
            continue
        result = read_json(result_file)
        if not result["ok"]:
            continue
        report = read_json(folder / "report.json")
        spec = report["spec"]
        camera = spec["cameras"][view]
        if (result["job"] != "fc_pair" or report["status"] != "complete" or
                report["donors"][face]["nativePreset"].split("/")[-1].lower() != face):
            raise ValueError(f"Unexpected standing character: {folder}")
        if sequence and spec["sequence"] != sequence:
            raise ValueError(f"Unexpected standing pose: {folder}")
        if (view not in spec["views"] or spec["cameraFov"] != 45 or spec["frames"] != [0]
                or camera["position"] != CAMERA_POSITION[view] or camera["aim"] != [0, 24, 90]):
            raise ValueError(f"Different standing camera: {folder}")
        if sequence:
            captures = {shot["pass"]: shot["state"] for shot in report["captures"] if shot["camera"] == view}
            for role, actor in (("lead", "Attacker"), ("other", "Defender")):
                poses = []
                for groom in ("", "bald-"):
                    for gi in ("black", "white"):
                        state = captures[f"{face}__{role}-{groom}{gi}"]
                        hashes = state["roles"][actor]["allBonesSha256"]
                        poses.append((state["frame"], state["camera"], hashes["body"],
                                      hashes["face"], hashes["outfit"]))
                if len(set(poses)) != 1:
                    raise ValueError(f"Unregistered camera or skeleton across {role} shots: {folder}")
        return folder, result, report
    raise FileNotFoundError(f"Missing completed {prefix} run for {face}")


def load_roster(native, prefix, face, role, color, pose=None):
    bald = prefix == "standing-hairless"
    view = pose.get("camera", "side") if pose else "side"
    folder, result, report = roster_run(native, pose["runPrefix"] if pose else prefix, face,
                                        pose["sequence"] if pose else None, view)
    if bald:
        slots = report.get("underHairSkin", {}).get(face, {}).get("hairAttributeAfter", {})
        if not any("LOD0" in name and texture.endswith(".T_BakedGroomDefault")
                   for name, texture in slots.items()):
            raise ValueError(f"The bald render still carries a baked hairline: {folder}")
    stem = f"{face}__{role}-{'bald-' if pose and bald else ''}{color}"
    shot = next(p for p in report["spec"]["passes"] if p["pass"] == stem)
    actor = "Attacker" if role == "lead" else "Defender"
    settings = shot["heads"][actor]
    if settings["head"] != face or bool(settings["hair"]) == bald:
        raise ValueError(f"Unexpected groom switch in {folder} {stem}")
    if shot["gi"][actor] != ([1, 1, 1] if color == "white" else [0, 0, 0]):
        raise ValueError(f"Unexpected garment pass in {folder} {stem}")
    # Adjacent black and white shots share the previously applied head.
    earlier = report["spec"]["passes"][:report["spec"]["passes"].index(shot) + 1]
    applied = {row["pass"]: row for row in report["heads"] if row.get("camera", view) == view}
    readback = next(applied[row["pass"]] for row in reversed(earlier) if row["pass"] in applied)
    actual = readback["roles"][actor]
    if actual["head"] != face or actual["grooms"]["Hair"] != settings["hair"]:
        raise ValueError(f"Rendered head disagrees with its requested state: {folder} {stem}")
    file, digest, _ = source_shot(folder, result, report, view, stem)
    return crop(file, role, digest, pose)


def load_legacy(variants, face, role, hair, pose=None, color="black"):
    row = next((r for r in variants if r["face"] == face and r["hair"] == hair and
                r["hairColor"] == color and r["beard"] == "none"), None)
    if row is None:
        raise FileNotFoundError(f"Missing standing variant {face}/{hair}/{color}/none")
    return crop(Path(row["file"]), role, row["sha256"], pose)


def material_guide(native, face, role, pose):
    view = pose["camera"]
    directory, result, report = roster_run(native, pose["runPrefix"], face, pose["sequence"], view)
    stem = f"{face}__hair-guide"
    file, digest, state = source_shot(directory, result, report, view, stem)
    row = next(row for row in report["heads"] if row["pass"] == stem and row["camera"] == view)
    applied = row["roles"][ACTORS[role]]
    if (applied["head"] != face or not applied["grooms"]["Hair"]
            or not any(slot["written"].get("hairDye", [0,0])[1] > .99 for slot in applied["tint"]["Hair"])):
        raise ValueError(f"Native groom ID material missing in {file} {role}")
    _, _, natural = source_shot(directory, result, report, view, f"{face}__{role}-black")
    if state["roles"][ACTORS[role]]["allBonesSha256"] != natural["roles"][ACTORS[role]]["allBonesSha256"]:
        raise ValueError(f"Hair identification pass moved {file} {role}")
    return crop(file, role, digest, pose)


def baked_scalp(native, face, role, pose):
    directory, result, report = roster_run(native, pose["runPrefix"], face, pose["sequence"], pose["camera"])
    authored = report["underHairSkin"][face]["hairAttributeBefore"]
    if all(value.endswith(".T_BakedGroomDefault") for key,value in authored.items() if "LOD0" in key):
        return None
    if report["authoredScalp"][pose["camera"]][ACTORS[role]] != authored:
        raise ValueError(f"Baked LOD0 hairline did not match its donor for {face}/{role}")
    file,digest,_ = source_shot(directory,result,report,pose["camera"],f"{face}__native-scalp")
    return crop(file,role,digest,pose)


def calibrated_scalp(bald, role, face, pose):
    origin = np.asarray(pose["origins"][role])
    joints = {key: np.asarray(point)-origin for key, point in pose["landmarks"][role][face].items()}
    ears = (joints["FACIAL_L_Ear"] + joints["FACIAL_R_Ear"]) / 2
    nose = joints["FACIAL_C_NoseTip"]
    # The skin above the brow is isolated against the native hall in both
    # cameras. The ear bounds exclude the neighbor, upraised hands and collar.
    x0, x1 = max(0, round(ears[0]-103)), min(SIZE, round(ears[0]+113))
    y0, y1 = max(0, round(ears[1]-162)), min(SIZE, round(ears[1]-15))
    solid = bald[:, x0:x1].max(axis=2) > 13
    visible = np.flatnonzero(solid[y0:y1].sum(axis=1) >= 6)
    if not len(visible):
        raise ValueError(f"Missing {pose['camera']} bald skull for {face}/{role}")
    top = int(visible[0]+y0)
    height = float(nose[1]-top)
    if not 45 < height < 165:
        raise ValueError(f"Implausible crown-to-nose span {height} for {face}/{role}")
    left = np.argmax(solid, axis=1).astype(float)+x0
    right = x1 - np.argmax(solid[:, ::-1], axis=1).astype(float)
    span = slice(top + round(height*.39), top + round(height*.53))
    width = float(np.median((right-left)[span]))
    if not 57 < width < 176:
        raise ValueError(f"Implausible projected skull width {width} for {face}/{role}")
    return {"top": top, "height": height, "width": width, "center": float(np.median((left+right)[span])/2),
            "role": role, "left": left, "right": right, "camera": pose["camera"], "landmarks": joints}


def scalp(bald, role, pose=None, face=None):
    if pose and "landmarks" in pose:
        return calibrated_scalp(bald, role, face, pose)
    # On this registered lighting pass the profile is against black. Limit the
    # scan to the skull so hands, clothing and the second fighter are excluded.
    start, end = (137, 323) if role == "lead" else (23, 207)
    rgb = bald[:, start:end]
    mask = rgb.max(axis=2) > 13
    valid = np.flatnonzero(mask[:190].sum(axis=1) >= 6)
    if not len(valid):
        raise ValueError("Bald silhouette missing")
    top = int(valid[0])
    left = np.argmax(mask, axis=1).astype(float) + start
    right = end - np.argmax(mask[:, ::-1], axis=1).astype(float)
    front = right if role == "lead" else -left
    if pose:
        # With the more inclined head the brow can project farther than the
        # nose. Locate the actual tip between the eye socket and the upper lip.
        hint = pose["noseDepth"][role]
        rows = top + np.arange(hint - 15, hint + 16)
        profile = cv2.GaussianBlur(front.reshape(-1, 1), (1, 7), 1.5).ravel()
        prominence = profile[rows] - .58 * profile[rows-10] - .42 * profile[rows+10]
        nose = int(rows[np.argmax(prominence - .03 * np.abs(rows-top-hint))])
    else:
        rows = np.arange(top + 67, top + 108)
        nose = int(np.median(rows[front[rows] >= np.max(front[rows]) - 1]))
    height = nose - top
    if not 65 < height < 138:
        raise ValueError(f"Unexpected scalp-to-nose span {height} in {role}")
    # Sample dome width above the brow, clear of ears and the nose.
    span = slice(top + round(height * .44), top + round(height * .61))
    width = float(np.median((right-left)[span]))
    center = float(np.median(((left + right) / 2)[span]))
    if not 72 < width < 155:
        raise ValueError(f"Unexpected skull width {width} in {role}")
    return {"top": top, "height": height, "width": width, "center": center, "role": role,
            "left": left, "right": right}


def compact(alpha):
    solid = np.uint8(alpha > .09)
    count, ids, stats, _ = cv2.connectedComponentsWithStats(solid, 8)
    if count < 2:
        raise ValueError("Empty groom matte")
    components = 1 + np.flatnonzero(stats[1:, cv2.CC_STAT_AREA] > 11)
    return alpha * cv2.dilate(np.isin(ids, components).astype("uint8"), kernel(1))


# These actual groom assemblies color their roots separately from their ends.
# Maximum photographed width from the head center and depth below the crown
# use the selected view's measured bare scalp as their unit.
UNDYED_GROOM_EXTENTS = {
    "straight-bangs": (3.1, 3.6),   # Long locks extend over the shoulders.
    "braided-updo": (1.45, .91),    # The gathered braid sits above both ears.
    "layered-bob": (1.36, 1.89),    # Short ends fall behind the ears and nape.
    "swept-up": (1.32, 1.51),       # The light waves taper along the hairline.
    "fringe": (1.45, 2.04),         # The sides and nape have their own color.
    "brush-cut": (1.22, 1.43),      # Pale fibers above the scalp resist dye.
    "curly-fade": (1.30, 1.44),     # The full curls sit over a short taper.
}


def length_prior(session, light, style, pose=None, role=None):
    if style not in UNDYED_GROOM_EXTENTS: return None
    model=alpha_matte(session,cv2.resize(light,(512,512),interpolation=cv2.INTER_CUBIC))
    prior=cv2.resize(model,(SIZE,SIZE),interpolation=cv2.INTER_AREA)
    visibility=np.ones((SIZE,SIZE),np.float32)
    if style=="straight-bangs" and pose and role:
        # The far-side wisps are hidden behind this donor's cheek and collar.
        # Trace the actual foreground edge to remove their reflections from
        # the dark gi while leaving the long near-side sections visible.
        registration=read_json(ROOT/"tools/standing_ombre_occlusion.json")
        polygon=registration.get(pose["camera"],{}).get(role)
        if pose.get("sequence")==registration["sequence"] and polygon:
            points=np.rint(np.asarray(polygon)-pose["origins"][role]).astype("int32")
            cv2.fillPoly(visibility,[points],0)
            visibility=cv2.GaussianBlur(visibility,(5,5),.9)
    return prior,visibility,style


def photographed_lengths(rgb, under, light, bare_light, guide, root, frame):
    """Recover undyed groom sections from independently matched photographic exposures."""
    prior,visibility,style=guide
    stroke=rgb-under
    minimum=np.maximum(-stroke/np.maximum(under,1),stroke/np.maximum(255-under,1)).max(axis=2).clip(0,1)
    white=bare_light.astype(np.float32)
    fabric=(white-under).mean(axis=2)
    visible=(light.astype(np.float32)-rgb).mean(axis=2)
    # The white gi can bounce several dozen levels of warm light onto bare
    # neck skin. A real white cloth surface is neutral in the actual photo.
    garment=(fabric>24)&(white.mean(axis=2)>58)&(np.ptp(white,axis=2)<.16*white.mean(axis=2)+4)
    on_gi=(1-visible/np.maximum(1,fabric)).clip(0,1)
    emitted=rgb-(1-on_gi[:,:,None])*under
    ink=emitted.max(axis=2)
    real_strand=np.maximum(((ink-1)/6).clip(0,1),((on_gi-.80)/.15).clip(0,1))
    fabric_alpha=on_gi*real_strand
    hall=under.max(axis=2)<8
    bright=rgb.max(axis=2)
    strength=np.max(np.abs(stroke),axis=2)
    strands=(bright/np.maximum(15,.84*cv2.dilate(bright,kernel(4)))).clip(0,1)
    interior=cv2.erode(np.uint8((bright>6)&(prior>.46)),kernel(2)).astype(np.float32)
    hall_alpha=np.maximum(interior,strands)*((strength-.8)/3).clip(0,1)
    # The parser locates the hair/cheek boundary, while the independent
    # hair-off exposure prevents native skin or its cast shadow entering the sprite.
    semantic=((prior-.07)/.79).clip(0,1)
    skin_alpha=np.maximum(minimum*.96,semantic)*((strength-3)/12).clip(0,1)*((prior-.31)/.40).clip(0,1)
    if style=="brush-cut":
        # The bleached top is densely cut, while the tapered sides expose
        # pores and native skin between individual pale fibers. The fibers
        # against the hall give their true color, independently of this skin.
        depth=(np.arange(SIZE)[:,None]-frame["top"])/frame["height"]
        crown=((.76-depth)/.43).clip(0,1)
        fine=minimum*((strength-2)/6).clip(0,1)
        weights=np.array([.2126,.7152,.0722],dtype=np.float32)
        measured_light=rgb@weights
        chroma=(rgb[:,:,0]-rgb[:,:,2])/np.maximum(measured_light,1)
        blonde=hall & (measured_light>26) & (prior>.45)
        fiber=np.median(chroma[blonde]) if np.count_nonzero(blonde)>20 else .22
        skin_color=under[:,:,0]-under[:,:,2]-fiber*(under@weights)
        mixed_color=rgb[:,:,0]-rgb[:,:,2]-fiber*measured_light
        pale=(1-mixed_color/np.maximum(skin_color,12)).clip(0,1)
        pale*=((skin_color-10)/15).clip(0,1)*((strength-2)/8).clip(0,1)
        skin_alpha=np.maximum.reduce((fine,pale,.31*crown*semantic))*scalp_support(frame,frame["role"])
    elif style=="curly-fade":
        depth=(np.arange(SIZE)[:,None]-frame["top"])/frame["height"]
        crown=((.49-depth)/.31).clip(0,1)
        measured_taper=minimum*((strength-2)/8).clip(0,1)*((prior-.08)/.43).clip(0,1)
        skin_alpha=np.maximum(measured_taper,.86*crown*semantic)*scalp_support(frame,frame["role"])
    measured=np.where(garment,fabric_alpha,np.where(hall,hall_alpha,skin_alpha))
    xs=np.arange(SIZE)[None,:];ys=np.arange(SIZE)[:,None]
    half_width,depth=UNDYED_GROOM_EXTENTS[style]
    area=((np.abs(xs-frame["center"])<half_width*frame["width"]) &
          (ys>frame["top"]-.85*frame["height"]) & (ys<frame["top"]+depth*frame["height"]))
    measured*=area
    joint=cv2.dilate(np.uint8((measured>.115)|(root>.18)),kernel(2))
    _,labels=cv2.connectedComponents(joint,8)
    seeds=np.unique(labels[root>.34]);connected=np.isin(labels,seeds[seeds!=0])
    extension=measured*connected*visibility
    if style in ("brush-cut","curly-fade"):
        return extension
    # The smooth crown and back have a continuous opaque hair mass. Matching
    # donor hair/skin colors can leave small holes surrounded by those strands.
    solid=np.uint8(np.maximum(extension,root)>.62)
    solid=cv2.morphologyEx(solid,cv2.MORPH_CLOSE,kernel(3))
    count,ids,stats,_=cv2.connectedComponentsWithStats(1-solid,8)
    opaque=(np.max(np.abs(light.astype(np.float32)-rgb),axis=2)<5)&(strength>12)&(rgb[:,:,0]-rgb[:,:,2]>8)
    for i in range(1,count):
        l,t,w,h,n=stats[i]
        if 6<=n<640 and l>0 and t>0 and l+w<SIZE and t+h<SIZE:
            hole=ids==i
            solid[hole]=1
    fill=(solid>0)&opaque
    extension[fill]=np.maximum(extension[fill],.99*visibility[fill])
    if style=="fringe":
        # The undyed black fringe falls below a raw RGB level of two in its
        # darkest folds against the black hall. Interior strand neighborhoods
        # enclosed by the photographed silhouette remain solid on a light gi.
        dark_folds=cv2.erode(solid,kernel(2)).astype(bool)&hall&(prior>.78)
        extension[dark_folds]=np.maximum(extension[dark_folds],.98*visibility[dark_folds])
    return extension


def extract_material_groom(dark, bare, guide, light, bare_light, frame, dyed=True, scalp_only=None, tight=False, lengths=None):
    """Recover a registered groom from its material change and native black/white garment pair."""
    rgb, under, marked = (value.astype(np.float32) for value in (dark, bare, guide))
    shift = marked - rgb
    signal = (shift[:, :, 1] - .5*(shift[:, :, 0]+shift[:, :, 2]) if dyed
              else np.max(np.abs(shift), axis=2))
    yy, xx = np.mgrid[:SIZE, :SIZE]
    neighborhood = ((np.abs(xx-frame["center"]) < frame["width"]*1.38)
                    & (yy > frame["top"]-frame["height"]*.90) & (yy < frame["top"]+frame["height"]*2.5))
    signal = np.maximum(0, signal)*neighborhood
    if dyed:
        # The marker exposes both actors together. In the front view the
        # opponent's skin and hand can change inside this actor's crop.
        # Recover only strands connected to the dyed crown of this head.
        green = marked[:, :, 1] - .5*(marked[:, :, 0]+marked[:, :, 2])
        material = (signal > 6) & (green > 5)
        near_material = cv2.dilate(np.uint8(material), kernel(4)).astype(bool)
        joined = cv2.dilate(np.uint8((signal > 1) & near_material), kernel(2))
        _, components = cv2.connectedComponents(joined, 8)
        crown = material & (np.abs(xx-frame["center"]) < frame["width"]*.64)
        crown &= (yy < frame["top"]+frame["height"]*.82)
        attached = np.unique(components[crown])
        signal *= near_material & np.isin(components, attached[attached != 0])
    if (signal > 12).sum() < 90:
        raise ValueError("Native hair material changed too few pixels to localize the groom")
    peak = cv2.dilate(signal, kernel(5))
    dense = ((signal-1.5)/np.maximum(10, .69*peak)).clip(0, 1)
    # Normalize strand opacity against the actual donor's bare skin.  This
    # keeps fine, partially transparent hair transferable between complexions.
    minimum = np.maximum((under-rgb)/np.maximum(1, under), (rgb-under)/np.maximum(1, 255-under)).max(axis=2).clip(0, 1)
    nearby = cv2.dilate(np.uint8(signal > 3), kernel(2)).astype(bool)
    coverage = np.maximum(dense, minimum * nearby)
    hall = under.max(axis=2) < 6
    silhouette = ((rgb.max(axis=2)-1)/7).clip(0, 1)
    coverage = np.where(hall & nearby, np.maximum(coverage, silhouette), coverage)
    if light is not None:
        # If clothing lies behind a strand, the native white/black light
        # difference yields its opacity directly, including subpixel locks.
        before = (bare_light.astype(np.float32) - under).mean(axis=2)
        after = (light.astype(np.float32) - rgb).mean(axis=2)
        cloth = before > 24
        coverage = np.where(cloth & nearby, (1 - after/np.maximum(before,1)).clip(0,1), coverage)
    coverage *= np.maximum((signal/.9).clip(0,1), (nearby & hall) * silhouette)
    if dyed and not tight:
        # Shading inside a continuous strand mass changes how brightly the
        # diagnostic green photographs. An uninterrupted dyed patch over
        # replaced scalp is opaque, even when an adjacent strand is brighter.
        inset=cv2.erode(np.uint8(signal>16),kernel(3)).astype(np.float32)
        changed=np.max(np.abs(rgb-under),axis=2)
        surface=((under.max(axis=2)-16)/11).clip(0,1)
        if light is not None:
            surface*=1-((bare_light.astype(np.float32)-under).mean(axis=2)-18).clip(0,20)/20
        coverage=np.maximum(coverage,.97*inset*surface*((changed-18)/26).clip(0,1))
    if tight or not dyed:
        # A very short native cut reveals the donor complexion between
        # follicles. Estimate opacity there from the material-independent
        # black hair / bare-skin measurement. Grey legacy material passes
        # also lighten eyebrows, which remain identical in the true hair pair.
        delta = np.max(np.abs(rgb-under), axis=2)
        scalp_zone = scalp_support(frame, frame["role"])
        skin = (under.max(axis=2) > 23) & ~hall
        wider = cv2.dilate(np.uint8(signal > 2.6), kernel(6)).astype(bool)
        translucent = minimum * ((delta-1.8)/5).clip(0,1)
        coverage = np.where(skin, np.minimum(coverage,translucent*1.14+.004), coverage)
        coverage = np.maximum(coverage, translucent*scalp_zone*wider)
        if not dyed:
            coverage *= np.maximum(scalp_zone, hall*nearby)
    if scalp_only is not None:
        # Authored LOD0 bob line measured with the strand component invisible.
        # Its dark painted roots can extend past the dyed groom's last strand.
        painted = scalp_only.astype(np.float32)
        darkening = (under-painted).mean(axis=2)
        roots = ((under-painted)/np.maximum(under,1)).max(axis=2).clip(0,1)
        roots *= ((darkening-2)/9).clip(0,1)*neighborhood*(yy < frame["top"]+1.3*frame["height"])
        coverage = 1-(1-coverage)*(1-roots)
    if lengths is not None:
        extension=photographed_lengths(rgb,under,light,bare_light,lengths,coverage,frame)
        coverage=np.maximum(coverage,extension)
    alpha = compact(coverage.astype(np.float32)).clip(0, 1)
    fg = (rgb-(1-alpha[:, :, None])*under) / np.maximum(.001, alpha[:, :, None])
    fg[alpha < .5/255] = 0
    return Image.fromarray(np.uint8(np.rint(np.dstack((fg.clip(0,255), alpha*255)))))


# Centerlines in the native Cameron profile captures. The parser labels the
# lower locks as face/ear on the lead and nearly the entire other groom as skin.
# Trace the actual strands so the donor's face stays out of their transferable matte.
BRAID_PATHS = {
    "lead": [
        (5, [(176,120),(172,139),(171,159),(168,181),(161,191)]),
        (5, [(184,116),(176,136),(175,157),(174,176),(168,193)]),
        (5, [(193,112),(181,134),(179,153),(180,172),(177,191),(172,196)]),
        (4, [(203,111),(191,124),(185,141),(185,160),(189,180),(186,197)]),
        (4, [(214,108),(203,121),(198,139),(196,159),(196,179),(197,196)]),
        (4, [(221,113),(222,129),(221,148),(220,169),(219,191),(215,209)]),
        (4, [(246,113),(243,133),(239,151),(236,170),(231,189),(223,214)]),
        (4, [(254,113),(257,127),(256,145),(252,165),(249,182),(243,202)]),
        (3.9, [(264,122),(268,139),(268,158),(267,174),(263,192),(260,208),(260,220)]),
    ],
    "other": [
        (4, [(88,114),(77,125),(76,140),(78,158),(80,176),(82,193),(87,212)]),
        (4, [(100,110),(88,122),(86,135),(90,153),(94,171),(97,185),(100,201)]),
        (4.5, [(110,112),(103,123),(105,141),(110,159),(114,177),(115,196),(116,211)]),
        (4.5, [(124,108),(130,119),(134,138),(138,157),(140,174),(140,190),(138,209)]),
        (4, [(139,119),(140,135),(144,152),(146,172),(146,185),(147,201)]),
        (4.3, [(150,114),(157,127),(158,144),(160,161),(158,179),(155,205)]),
        (5, [(155,119),(166,134),(167,153),(167,176),(167,191),(166,202)]),
        (5, [(158,124),(168,138),(171,156),(172,176),(173,197)]),
        (4, [(164,130),(171,146),(175,161),(175,177),(177,196)]),
    ],
}

BRAID_CAPS = {
    "lead": [(158,151),(165,116),(191,102),(210,95),(235,95),(259,104),
             (269,118),(272,130),(252,118),(239,117),(222,114),
             (212,117),(195,119),(180,135),(174,153),(167,174),(157,177)],
    "other": [(59,137),(66,119),(85,105),(104,97),(129,95),(151,102),
              (165,114),(174,129),(180,156),(180,175),(165,167),
              (158,146),(152,128),(138,120),(124,116),(105,116),(93,117),(79,124),(72,136)],
}


def braid_mattes(role, guide=None):
    cap = np.zeros((SIZE, SIZE), np.uint8)
    cap_shape = guide["cap"] if guide else BRAID_CAPS[role]
    cv2.fillPoly(cap, [np.rint(cap_shape).astype(np.int32)], 255)
    cap = cv2.GaussianBlur(cap.astype('float32') / 255, (5,5), 1.2)
    yy, xx = np.mgrid[:SIZE, :SIZE].astype('float32')
    cover, core = np.zeros_like(xx), np.zeros_like(xx)
    for radius, points in guide["strands"] if guide else BRAID_PATHS[role]:
        px, py = np.asarray(points).T
        span = np.clip((yy-py[0]) / (py[-1]-py[0]), 0, 1)
        center = np.interp(yy, py, px)
        width = radius * np.interp(span, [0,.18,.65,.88,1], [.76,1,1,.8,.42])
        distance = np.abs(xx-center)
        ends = np.clip((yy-py[0]+2)/3,0,1) * np.clip((py[-1]-yy+1.5)/2.5,0,1)
        cover = np.maximum(cover, np.clip((width + 2.4-distance)/2.8,0,1) * ends)
        core = np.maximum(core, np.clip((width*.75-distance)/1.6,0,1) * ends)
    return cap, cover, core


def registered_guide(mask, pose, role, style):
    if pose is None:
        return mask
    transform = pose.get("styleGuides", {}).get(role, {}).get(style, pose["guides"][role])
    return cv2.warpAffine(mask.astype("float32"), np.asarray(transform, dtype=float),
                          (SIZE, SIZE), flags=cv2.INTER_LINEAR)


GROOM_EDGES = {
    "layered-bob": {
        "feather": 7,
        "lead": [(146,199),(160,206),(171,206),(180,201),(188,199),(196,193),
                 (203,187),(209,187),(214,180),(221,177),(230,173),(240,170),
                 (249,168),(258,168),(266,167),(274,156)],
        "other": [(48,128),(60,123),(72,130),(84,146),(95,157),(101,164),
                  (104,180),(111,189),(118,190),(124,186),(129,184),
                  (134,196),(137,206),(150,210),(167,214),(182,208)],
    },
    "short-casual": {
        "feather": 6,
        "lead": [(148,207),(166,203),(178,195),(189,184),(196,160),(202,151),
                 (210,147),(218,150),(223,157),(228,161),(237,149),(248,139),
                 (259,132),(273,132)],
        "other": [(49,127),(63,126),(77,133),(89,142),(99,151),(108,160),
                  (114,158),(120,153),(126,151),(134,154),(140,162),
                  (145,184),(156,198),(175,205)],
    },
    "updo-buns": {
        "feather": 13,
        "lead": [(120,207),(162,199),(174,193),(185,187),(195,176),(201,164),
                 (207,156),(214,155),(221,158),(228,162),(234,169),
                 (242,158),(251,150),(260,144),(268,132),(278,128)],
        "other": [(52,130),(62,128),(74,131),(84,140),(94,151),(102,164),
                  (112,171),(118,163),(124,157),(131,158),(137,168),
                  (145,179),(156,189),(169,198),(198,207)],
    },
}


def scalp_support(frame, role):
    # Some nearly shaved profiles are classified as bare skin. The matching
    # hair-off shot disambiguates their short strands. Follow the dome from
    # nape to brow, stopping above the eye and leaving the beard clear.
    yy, xx = np.mgrid[:SIZE, :SIZE]
    forward = (xx - frame["center"]) / frame["width"]
    if role == "other":
        forward *= -1
    depth = (yy - frame["top"]) / frame["height"]
    if frame.get("camera") == "front":
        if role == "lead":
            rim = np.interp(forward,[-.67,-.4,0,.42,.67],[.79,1.00,1.05,.84,.54])
        else:
            rim = np.interp(np.abs(forward),[0,.25,.40,.56,.68],[.50,.53,.64,.88,.93])
        fade = ((rim+.09-depth)/.22).clip(0,1) * ((.70-np.abs(forward))/.09).clip(0,1)
        return fade*fade*(3-2*fade)*(depth>-.16)
    rim = np.interp(forward, [-.65, -.46, -.27, 0, .23, .42, .65],
                    [1.05, 1.05, .76, .69, .63, .55, .43])
    fade = ((rim + .14 - depth) / .32).clip(0, 1)
    fade *= ((.73 - np.abs(forward)) / .09).clip(0, 1)
    return fade * fade * (3 - 2 * fade) * (depth > -.16)


def extract(session, light, bare_light, dark, bare_dark, style, role, frame, pose=None):
    rgb, under = light.astype("float32"), bare_light.astype("float32")
    predicted = alpha_matte(session, cv2.resize(light, (512, 512), interpolation=cv2.INTER_CUBIC))
    predicted = cv2.resize(predicted, (SIZE, SIZE), interpolation=cv2.INTER_AREA)
    near = cv2.dilate(np.uint8(predicted > .075), kernel(9)).astype("float32")
    delta = np.linalg.norm(rgb - under, axis=2)
    support = ((delta - 4) / 13).clip(0, 1)
    strong = ((delta - 12) / 28).clip(0, 1)
    alpha = near * np.maximum(strong, predicted * support)
    tight = style in FITTED or style == "afro-fade"
    if tight:
        # Retain low-contrast fade texture all the way to its natural hairline.
        # The skin-unmixing step below determines its actual opacity.
        support_scalp = scalp_support(frame, role)
        alpha = np.maximum(alpha, support_scalp * ((delta - 2.5) / 12).clip(0, 1))
    # The hall is unlit behind each head. Dark strands need their own silhouette
    # there even where both black pixels differ by only a few code values.
    on_hall = under.max(axis=2) < 6
    strands = ((rgb.max(axis=2)-1)/6).clip(0, 1)
    interior = cv2.erode(np.uint8(predicted > .8), kernel(3))
    matte = np.minimum(predicted, np.maximum.reduce((strands, interior, cv2.morphologyEx(strands, cv2.MORPH_CLOSE, kernel(2)))))
    alpha[on_hall] = np.maximum(alpha[on_hall], matte[on_hall])
    alpha = np.maximum(alpha, predicted * cv2.morphologyEx(alpha, cv2.MORPH_CLOSE, kernel(2)))
    # Unmix skin from translucent strands, including the shaved sides of fades.
    min_alpha = np.maximum((under - rgb)/np.maximum(under, 1),
                           (rgb - under)/np.maximum(255-under, 1)).max(axis=2).clip(0, 1)
    alpha = np.where(alpha > .05, np.maximum(alpha, min_alpha), alpha)
    on_skin = under.max(axis=2) > 28
    if tight:
        alpha = np.where(on_skin & ((under.mean(axis=2) - rgb.mean(axis=2)) > 1),
                         np.minimum(alpha, min_alpha * 1.09 + .013), alpha)
    edge = ((.985 - predicted) / .55).clip(0, 1)
    alpha = np.where(on_skin, np.minimum(alpha, alpha*(1-edge) + (min_alpha*1.18+.003)*edge), alpha)
    if tight:
        alpha *= np.maximum(predicted, support_scalp)
        if style != "brush-cut":
            # Light bouncing from a dark fade can brighten bare skin by a few
            # code values between native passes. Treat that as lighting so a
            # transferred fade leaves no pale patches on a darker complexion.
            difference = rgb - under
            brightness = difference @ np.array([.2126, .7152, .0722], dtype=np.float32)
            weak = ((22 - np.max(np.abs(difference), axis=2)) / 12).clip(0, 1)
            reflected = ((brightness + 1.75) / 3).clip(0, 1)
            alpha *= 1 - on_skin * weak * reflected
        if style in ("afro-fade", "curly-fade", "brush-cut"):
            # The dense top can match the donor scalp's brightness while the
            # tapered sides reveal more skin. Preserve that change in coverage.
            depth = (np.arange(SIZE)[:, None] - frame["top"]) / frame["height"]
            end = .70 if style == "brush-cut" else .58
            crown = ((end - depth) / .41).clip(0, 1)
            strands = ((predicted - .18) / .66).clip(0, 1)
            alpha = np.maximum(alpha, on_skin * crown * strands)
    else:
        # Vivian's bob, for example, shadows her cheek. Favor the segmented
        # strands at that boundary to preserve the recipient's own skin.
        skin_hair = ((predicted + .025) / .43).clip(0, 1)
        alpha *= np.where(on_skin, skin_hair, 1)
        if style == "swept-up":
            # Orlando's dense light-brown crown has patches of the same
            # luminance as his scalp. Preserve that coverage between strands.
            depth = (np.arange(SIZE)[:, None] - frame["top"]) / frame["height"]
            crown = ((.69 - depth) / .20).clip(0, 1)
            dense = ((predicted - .16) / .31).clip(0, 1)
            x = np.arange(SIZE)[None, :]
            rear = (frame["center"] - x) / frame["width"]
            if role == "other":
                rear *= -1
            inside = np.minimum(x - frame["left"][:, None], frame["right"][:, None] - x)
            rear_strands = ((rear - .1) / .16).clip(0, 1) * ((inside+1)/5).clip(0, 1)
            dense = np.maximum(dense, rear_strands * (depth > .06))
            alpha = np.maximum(alpha, on_skin * crown * dense)
    if style == "twisted-braids":
        guide = pose.get("braids", {}).get(role) if pose else None
        cap, locks, core = braid_mattes(role, guide)
        if pose and not guide:
            cap, locks, core = [registered_guide(mask, pose, role, style) for mask in (cap, locks, core)]
        groom = np.maximum(cap, locks)
        # Matched scalp color resolves the gaps between braids. Follow the
        # opaque strand through its highlights even where it resembles the skin.
        skin_alpha = min_alpha * 1.18 + (1 - min_alpha) * core
        skin_alpha = np.maximum(skin_alpha, np.minimum(.8, predicted) * cap)
        backdrop_alpha = np.maximum(predicted, ((rgb.max(axis=2)-1)/6).clip(0, 1))
        alpha = groom * np.where(on_hall, backdrop_alpha, np.minimum(1, skin_alpha))
    if dark is not None:
        low, bare_low = dark.astype("float32"), bare_dark.astype("float32")
        before = (under - bare_low).mean(axis=2)
        after = (rgb - low).mean(axis=2)
        on_gi = before > 24
        cloth_alpha = (1 - after/np.maximum(before, 1)).clip(0, 1)
        if style == "straight-bangs":
            # Celeste's shadows darken the light gi without adding a brown
            # strand to the matching dark gi. Keep those shadows out of a tint.
            brown = ((low[:, :, 0] - low[:, :, 2] - 1) / 8).clip(0, 1)
            dense = ((cloth_alpha - .45) / .25).clip(0, 1)
            cloth_alpha *= np.maximum(brown, dense)
        if style in ("curly-bob", "messy-bob", "fringe"):
            # These dark cuts cast a broad shadow down the shoulder.
            # A shadow attenuates both shirt colors. Real strands also add
            # their own light, or obscure even the white shirt almost entirely.
            emitted = (low - (1-cloth_alpha[:, :, None]) * bare_low).max(axis=2)
            strand_light = ((emitted - .7) / 7).clip(0, 1)
            black_strand = ((50 - rgb.max(axis=2)) / 36).clip(0, 1)
            opacity = ((cloth_alpha - .73) / .19).clip(0, 1)
            cloth_alpha *= np.maximum(strand_light, black_strand * opacity)
        # The two gi colors directly resolve locks crossing a white collar.
        alpha[on_gi] = np.minimum(near, cloth_alpha)[on_gi]
        if style in ("straight-bangs", "curly-bob", "messy-bob", "fringe", "twisted-braids"):
            # A white gi reveals long tapered strands that the face parser can
            # miss entirely. Follow physical strand coverage from the groom
            # onto the collar, excluding lighting changes on empty cloth.
            yy, xx = np.mgrid[:SIZE, :SIZE]
            envelope = ((yy < frame["top"] + 3 * frame["height"]) &
                        (np.abs(xx-frame["center"]) < 1.9 * frame["width"]))
            colored = np.linalg.norm(low - bare_low, axis=2) > 4
            strand = on_gi & envelope & (cloth_alpha > .09) & (colored | (cloth_alpha > .78))
            seed = cv2.dilate(np.uint8(alpha > .3), kernel(2)).astype(bool)
            _, labels = cv2.connectedComponents(np.uint8(strand | seed), 8)
            attached = np.isin(labels, np.unique(labels[seed])) & strand
            alpha[attached] = cloth_alpha[attached]
        rgb = np.where(on_gi[:, :, None], low, rgb)
        under = np.where(on_gi[:, :, None], bare_low, under)
    jaw_edge = pose.get("foregroundJawEdges", {}).get(style, {}).get(role) if pose else None
    if jaw_edge:
        # The far-side ends appear in the gap behind the donor's chin.
        # The near lock follows the front edge measured from each native view.
        # Keep just that lock in front of another fighter's jaw and collar.
        yy, xx = np.mgrid[:SIZE, :SIZE]
        rows, edge_x = np.asarray(jaw_edge).T
        edge = np.interp(yy, rows, edge_x) - xx
        if role == "other":
            edge *= -1
        alpha *= np.where(yy < rows[0], 1, ((edge + 4) / 7).clip(0, 1))
    registered = pose.get("groomEdges", {}).get(style, {}).get(role) if pose else None
    if registered or style in GROOM_EDGES:
        # The longer cuts shadow Aoi's and Bruce's beards and Vivian's cheek.
        # Tuya's loose ends also overlap the shadow they cast on the collar.
        # Guide the feathered strand edge past the visible ear and nape.
        feather = GROOM_EDGES.get(style, {}).get("feather", 7)
        line = registered or GROOM_EDGES[style][role]
        ys, xs = np.mgrid[:SIZE, :SIZE]
        points = np.asarray(line)
        rim = np.interp(xs, points[:, 0], points[:, 1])
        edge_mask = ((rim - ys + .74 * feather) / feather).clip(0, 1)
        alpha *= edge_mask if registered else registered_guide(edge_mask, pose, role, style)
    alpha = compact(alpha).clip(0, 1)
    fg = (rgb - (1 - alpha[:, :, None]) * under) / np.maximum(.001, alpha[:, :, None])
    fg[alpha < .5 / 255] = 0
    return Image.fromarray(np.uint8(np.rint(np.dstack((fg.clip(0, 255), alpha * 255)))))


def measured_tint_lighting(sprite, dark, bare, marker):
    """Record fiber lighting for pale tints from the two actual lit materials."""
    rgba=np.asarray(sprite,dtype=np.float32)
    alpha=rgba[:,:,3]/255
    visible=alpha>.6
    if np.count_nonzero(visible)<20:
        raise ValueError("Insufficient native strands to measure tint lighting")
    lum=rgba[:,:,:3]@np.array([.2126,.7152,.0722])
    peak=max(30,np.percentile(lum[visible],97))
    native=(lum/peak).clip(0,1.18)**.55
    # A naturally light or ombre groom retains strand detail in its original
    # photo. A dyed, near-black groom also supplies a second lit exposure in
    # which the actor's dark fibers can be seen individually.
    shift=marker.astype(np.float32)-dark.astype(np.float32)
    response=shift[:,:,1]-.5*(shift[:,:,0]+shift[:,:,2])
    dyed_fraction=np.mean(response[visible]>12)
    use_dye=np.clip((dyed_fraction-.65)/.22,0,1)
    green=((marker[:,:,1]-(1-alpha)*bare[:,:,1])/np.maximum(alpha,.01)).clip(0,255)/255
    illumination=(1-use_dye)*(.14+.78*native)+use_dye*(.77*green**1.5+.23*native)
    light=np.uint8(np.rint(255*illumination.clip(0,1)))
    return Image.fromarray(np.dstack((light,light,light,rgba[:,:,3].astype(np.uint8))))


def colors(im, lighting=None):
    data = np.asarray(im)
    alpha = data[:, :, 3]
    lum = data[:, :, :3] @ np.array([.2126, .7152, .0722])
    sample = lum[alpha > 150]
    if sample.size < 20:
        raise ValueError("Insufficient visible hair to sample color")
    knots = np.quantile(sample, [.03, .5, .97])
    segment = (lum > knots[1]).astype(int)
    # A few subpixel highlights at this distance can be much brighter than the
    # strands. Retain their glint without turning a dark swatch white.
    t = ((lum - knots[segment]) / np.maximum(1, knots[segment+1] - knots[segment])).clip(-.25, 1.2)
    yield "groom", im
    for name, ramp in COLORS.items():
        ramp = np.array(ramp)
        if lighting is not None and name in ("blond","grey"):
            # Bright fiber pigments reveal genuine lighting that a black
            # material can crush into the same 8-bit pixel value.
            level=np.asarray(lighting)[:,:,0].astype(np.float32)*(2/255)
            branch=np.int32(level>1)
            weight=(level-branch)[:,:,None]
        else:
            branch,weight=segment,t[:,:,None]
        tinted = ramp[branch] + weight * (ramp[branch+1] - ramp[branch])
        yield name, Image.fromarray(np.uint8(np.rint(np.dstack((tinted.clip(0, 255), alpha)))))


def transverse(outline, levels):
    # The frontal outline becomes an eye socket and nose below the brow. The
    # rear outline remains scalp all the way to the nape of a short haircut.
    front = outline["top"] + outline["height"] * levels.clip(.045, .61)
    back = outline["top"] + outline["height"] * levels.clip(.045, .98)
    yl, yr = (back, front) if outline["role"] == "lead" else (front, back)
    if outline.get("camera") == "front":
        # Fighter-front sees the lead from behind and the rival near face-on.
        # Stop above ears on the rival and below them over the rear-facing nape.
        extent = .98 if outline["role"] == "lead" else .72
        yl = yr = outline["top"] + outline["height"] * levels.clip(.045, extent)
    rows = np.arange(SIZE)
    return np.interp(yl, rows, outline["left"]), np.interp(yr, rows, outline["right"])


def fit(im, source, target):
    if source is target:
        return im
    y, x = np.mgrid[:SIZE, :SIZE].astype("float32")
    levels = (np.arange(SIZE) - target["top"]) / target["height"]
    sy = source["top"] + levels * source["height"]
    l0, r0 = transverse(source, levels)
    l1, r1 = transverse(target, levels)
    scale = ((r0 - l0) / np.maximum(1, r1 - l1))[:, None]
    sx = l0[:, None] + (x - l1[:, None]) * scale
    # Premultiply before interpolation to keep skin and black fringes out of
    # fine pale strands. The published WebP expects straight alpha.
    rgba = np.asarray(im).astype("float32") / 255
    rgba[:, :, :3] *= rgba[:, :, 3:4]
    out = cv2.remap(rgba, sx.astype("float32"), np.broadcast_to(sy[:, None], x.shape).astype("float32"),
                    cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    out[:, :, :3] /= np.maximum(.001, out[:, :, 3:4])
    return Image.fromarray(np.uint8(np.rint(out.clip(0, 1) * 255)))


def publish(path, contents):
    if path.exists() and path.read_bytes() == contents:
        return
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_bytes(contents)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def save_colors(im, folder, style, lighting=None):
    bounds = im.getchannel("A").getbbox()
    if not bounds or min(bounds[:2]) == 0 or max(bounds[2:]) == SIZE:
        raise ValueError(f"Empty or clipped groom {folder} {style}: {bounds}")
    folder.mkdir(parents=True, exist_ok=True)
    source_light=lighting.crop(bounds) if lighting is not None else None
    for color, pic in colors(im.crop(bounds),source_light):
        buffer = BytesIO()
        pic.save(buffer, format="WEBP", quality=94, alpha_quality=100, method=5)
        publish(folder / f"{style}-{color}.webp", buffer.getvalue())
    return bounds


def target_box(bounds, role, donor, target, pose=None):
    x, y = (pose["origins"] if pose else ORIGINS)[role]
    left, top, right, bottom = bounds
    sx = target["width"] / donor["width"]
    sy = target["height"] / donor["height"]
    box = [x + target["center"] + (left-donor["center"])*sx,
           y + target["top"] + (top-donor["top"])*sy,
           (right-left)*sx, (bottom-top)*sy]
    return [round(value, 2) for value in box]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path)
    parser.add_argument("pack", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--pose", type=Path, default=ROOT / "tools/standing_hairstyle_pose.json",
                        help="registered layout of the paired native pose")
    parser.add_argument("--stage", type=Path, default=ROOT, help="checkout or staging directory for generated files")
    parser.add_argument("--available", action="store_true", help="process completed native runs during rendering")
    args = parser.parse_args()
    pose = read_json(args.pose) if args.pose else None
    view = pose.get("camera", "side") if pose else "side"
    registered = bool(pose and "landmarks" in pose)
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Unexpected parser model digest")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    session = ort.InferenceSession(str(args.model), opts, providers=["CPUExecutionProvider"])
    pack = read_json(args.pack)
    if pose:
        camera = pack.get("standingRender", {})
        if camera.get("sequence") != pose["sequence"] or camera.get("camera") != view or camera.get("frame") != 0:
            raise ValueError("The Standard/Dean head pack belongs to a different standing pose")
    variants = pack["standing"]["variants"]
    ids = ["original", "dean", *read_json(DATA / "athletePresetStanding.json")]
    result = {"fitted": sorted(FITTED), "boxes": {}}
    for role in ORIGINS:
        frames, bare, bare_light = {}, {}, {}
        for face in ids:
            if registered and args.available and face not in pose["landmarks"][role]:
                continue
            try:
                if face in ("original", "dean"):
                    black = light = load_legacy(variants, face, role, "shaved", pose)
                else:
                    black = load_roster(args.native, "standing-hairless", face, role, "black", pose)
                    light = load_roster(args.native, "standing-hairless", face, role, "white", pose)
            except FileNotFoundError:
                if args.available:
                    continue
                raise
            frames[face] = scalp(black, role, pose, face)
            bare[face], bare_light[face] = black, light
        boxes = result["boxes"][role] = {face: {} for face in frames}
        for style, (donor, groom) in STYLES.items():
            if donor not in frames:
                continue
            if groom is None:
                try:
                    light = load_legacy(variants, donor, role, style, pose)
                    if registered:
                        guide = load_legacy(variants, donor, role, style, pose, "grey")
                except FileNotFoundError:
                    if args.available:
                        continue
                    raise
                dark = None
            else:
                folder, _, report = roster_run(args.native, pose["runPrefix"] if pose else "roster-standing",
                                              donor, pose["sequence"] if pose else None, view)
                if report["donors"][donor]["grooms"]["Hair"]["groom"].split(".")[-1] != groom:
                    raise ValueError(f"Different donor groom in {folder}")
                light = load_roster(args.native, "roster-standing", donor, role, "white", pose)
                dark = load_roster(args.native, "roster-standing", donor, role, "black", pose)
                if registered:
                    guide = material_guide(args.native, donor, role, pose)
            if registered:
                sprite = extract_material_groom(dark if dark is not None else light, bare[donor], guide,
                                                light if dark is not None else None, bare_light[donor],
                                                frames[donor], dyed=groom is not None,
                                                scalp_only=baked_scalp(args.native,donor,role,pose) if groom else None,
                                                tight=style in FITTED or style == "afro-fade",
                                                lengths=length_prior(session,light,style,pose,role))
            else:
                sprite = extract(session, light, bare_light[donor], dark, bare[donor], style, role, frames[donor], pose)
            lighting=measured_tint_lighting(sprite,dark,bare[donor],guide) if registered and groom is not None else None
            directory = "standing-front" if view == "front" else "standing"
            out = args.stage / "public/assets/unreal-positions" / directory / "hairstyles" / role
            if style not in FITTED:
                bounds = save_colors(sprite, out, style, lighting)
            for face, frame in frames.items():
                if style in FITTED:
                    warped = fit(sprite, frames[donor], frame)
                    warped_light=fit(lighting,frames[donor],frame) if lighting is not None else None
                    bounds = save_colors(warped, out / "fitted" / face, style, warped_light)
                    boxes[face][style] = target_box(bounds, role, frame, frame, pose)
                else:
                    boxes[face][style] = target_box(bounds, role, frames[donor], frame, pose)
            if args.review:
                args.review.mkdir(parents=True, exist_ok=True)
                board = Image.new("RGB", (SIZE * 3, SIZE), (50, 120, 148))
                board.paste(Image.fromarray(light), (0, 0))
                board.paste(sprite, (SIZE, 0), sprite)
                board.paste(Image.fromarray(bare_light[donor]), (SIZE * 2, 0))
                board.paste(sprite, (SIZE * 2, 0), sprite)
                board.thumbnail((850, 300))
                board.save(args.review / f"{role}-{style}.jpg", quality=94)
            print(role, style, flush=True)
    # Keep each measured rectangle on one line for reviewing changes.
    rows = ['{', '  "fitted": ' + json.dumps(result["fitted"]) + ',', '  "boxes": {']
    roles = []
    for role, faces in result["boxes"].items():
        fighters = []
        for face, styles in faces.items():
            entries = [f'        "{style}": {json.dumps(box)}' for style, box in styles.items()]
            fighters.append(f'      "{face}": {{\n' + ",\n".join(entries) + '\n      }')
        roles.append(f'    "{role}": {{\n' + ",\n".join(fighters) + '\n    }')
    rows.append(",\n".join(roles))
    metadata = args.stage / "src/unreal" / ("standingFrontHairstyles.json" if view == "front" else "standingHairstyles.json")
    metadata.parent.mkdir(parents=True, exist_ok=True)
    publish(metadata, ("\n".join([*rows, '  }', '}', ''])).encode("utf-8"))


if __name__ == "__main__":
    main()

