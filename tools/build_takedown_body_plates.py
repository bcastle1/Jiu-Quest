"""Bake role-local, source-registered body fits for the two published takedown videos.

Requires OpenCV, NumPy, and Pillow with WebP support. Run from any directory.
The plates store only the pixels that change in the original video or poster.
"""

import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from takedown_body_observations import GARMENTS, HANDS

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
ASSETS = PUBLIC / "assets/clip-face-tracks"
TRACKS = ROOT / "src/unreal/clipFaceTracks"
SOURCES = {
    "double-leg": "assets/unreal-clips/double_leg/fighter-side",
    "leg-hook": "assets/training/leg-hook-takedown/fighter-side",
}
OBSERVATION_SCALE = 4


def interpolated_hand(rows, frame, slot):
    right = next((j for j, row in enumerate(rows) if row[0] >= frame), len(rows)-1)
    left = max(0, right-1)
    a, b = rows[left], rows[right]
    first, last = a[slot], b[slot]
    if first is None and last is None:
        return None
    t = (frame-a[0])/max(1, b[0]-a[0])
    # A covered hand fades at its last observed location, without traveling to
    # the next visible hand when the camera cannot see its path.
    visibility = (t if first is None else 1-t if last is None else 1)
    coords = (1-t)*np.array(first or last) + t*np.array(last or first)
    return (coords * OBSERVATION_SCALE, visibility) if visibility > 0 else None


def body_locations(slug, frame):
    rows = np.array(GARMENTS[slug], dtype=float)
    out = {}
    for role, col in (("white", 1), ("blue", 5)):
        coords = [np.interp(frame, rows[:, 0], rows[:, j])*OBSERVATION_SCALE for j in range(col, col+4)]
        hands = [interpolated_hand(HANDS[slug][role], frame, slot) for slot in (1, 2)]
        out[role] = (np.array(coords[:2]), np.array(coords[2:]), [hand for hand in hands if hand])
    return out


def smoothstep(x):
    t = np.clip(x, 0, 1)
    return t*t*(3-2*t)


def cloth_masks(rgb, slug, white_waist):
    r, g, b = rgb.astype(np.int16).transpose(2, 0, 1)
    if slug == "leg-hook":
        white = (r > 75) & (g-r < 6) & (b-r < 7) & (r-b < 22) & (r-g < 14)
        navy = (b-r > 8) & (b-g > 5) & (b < 152) & (b > 1.55*r)
        # Both belts are blue. Distinguish each belt by the actual fabric
        # surrounding it, including the white fighter's belt near the rival.
        belt = (b > 51) & (b > 2.1*r) & (b > 1.52*g) & (g > 21)
        white_distance = cv2.distanceTransform((~white).astype(np.uint8), cv2.DIST_L2, 5)
        navy_distance = cv2.distanceTransform((~(navy & ~belt)).astype(np.uint8), cv2.DIST_L2, 5)
        # A dark crease in the white fighter's blue belt can match the navy gi.
        # Protect its full projected band even where two belts touch. In that
        # shared strip the original source pixel is safer than assigning either
        # actor's neighbor to a different body.
        white_belt = belt & (white_distance < 15) & white_waist
        ambiguous = white_belt & (navy_distance <= 3)
        white |= white_belt
        navy &= ~white_belt
    else:
        white = (r > 75) & (abs(g-r) < 14) & (abs(b-r) < 20)
        navy = (b-r > 5) & (b-g > 3) & (b < 152)
        ambiguous = np.zeros(white.shape,bool)
    return {"white":white.astype(np.uint8), "blue":navy.astype(np.uint8)}, ambiguous


def hand_owners(rgb, locations):
    """Identify visible skin islands before either actor's hand pass is drawn."""
    hands = [(role,pose) for role in ("white","blue") for pose,_ in locations[role][2]]
    owners = np.zeros(rgb.shape[:2],np.uint8)
    if not hands:
        return owners
    centers = np.array([pose[:2] for _,pose in hands])
    margin = int(max(np.hypot(p[2],p[3]) for _,p in hands)*2.4)+12
    left,top = np.maximum(0,np.floor(centers.min(axis=0)-margin).astype(int))
    right,bottom = np.minimum([rgb.shape[1],rgb.shape[0]],np.ceil(centers.max(axis=0)+margin).astype(int))
    r,g,b = rgb[top:bottom,left:right].astype(np.int16).transpose(2,0,1)
    skin = (r-g>5)&(r-b>12)&(r>37)&(b<g*1.08)
    core = cv2.erode(skin.astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5)))!=0
    if not core.any():
        return owners
    # The nearest connected skin island owns both its matted edge and the
    # backing pixels it exposes. Two neighboring hands can be a pixel apart
    # while still having separate native silhouettes.
    dist,labels = cv2.distanceTransformWithLabels((~core).astype(np.uint8),cv2.DIST_L2,5,
                                                labelType=cv2.DIST_LABEL_CCOMP)
    yy,xx = np.indices(skin.shape,dtype=np.float32)
    scores = np.full((2,*skin.shape),999.,np.float32)
    for role,(cx,cy,vx,vy,width) in hands:
        i = 0 if role=="white" else 1
        length = np.hypot(vx,vy)
        dx,dy = xx+left-cx,yy+top-cy
        score = np.hypot((dx*vx+dy*vy)/(length*length*1.6),
                         (-dx*vy+dy*vx)/(length*width*1.7))
        scores[i] = np.minimum(scores[i],score)
    closest = np.full((2,int(labels.max())+1),999.,np.float32)
    for i in range(2):
        np.minimum.at(closest[i],labels[core],scores[i][core])
    best = np.argmin(closest,axis=0).astype(np.uint8)+1
    # For actual hand-to-hand contact, divide that shared island only where
    # its two observed palm centers both lie against it.
    touching = (closest[0]<.34)&(closest[1]<.34)
    assigned = np.where(touching[labels],np.argmin(scores,axis=0)+1,best[labels])
    owners[top:bottom,left:right] = np.where((dist<=15)&(np.min(closest,axis=0)[labels]<1.30),assigned,0)
    return owners


def changed_pixels(rgb, slug, role, locations, cover=None, owners=None):
    shoulder, hip, hands = locations[role]
    axis = hip-shoulder
    height = np.linalg.norm(axis)
    axis /= height
    side = np.array([-axis[1], axis[0]])
    points = [shoulder, hip + axis * height * .46]
    points.extend(hand[:2] for hand, _visibility in hands)
    border = int(height*.75 + 45)
    left, top = np.maximum(0, np.floor(np.min(points, axis=0)-border).astype(int))
    right, bottom = np.minimum([rgb.shape[1], rgb.shape[0]], np.ceil(np.max(points, axis=0)+border).astype(int))
    art = rgb[top:bottom, left:right]
    yy, xx = np.indices(art.shape[:2], dtype=np.float32)
    dx, dy = xx + left - shoulder[0], yy + top - shoulder[1]
    along = (dx*axis[0]+dy*axis[1])/height
    across = dx*side[0]+dy*side[1]
    # Fit across the projected spine; shoulders, belt, skirt and upper trousers
    # vary continuously along it even when the fighter rotates onto the mat.
    profile = np.interp(along,
                        [-.30, -.06, .16, .38, .66, .80, 1.00, 1.24, 1.55],
                        [0, .028, .041, .047, .125, .125, .060, .035, 0],
                        left=0., right=0.)
    side_gate = 1 - smoothstep((abs(across)/height-.42)/.30)
    white_shoulder, white_hip, _ = locations["white"]
    white_axis = white_hip-white_shoulder
    white_length = np.linalg.norm(white_axis)
    white_axis /= white_length
    wx,wy = xx+left-white_shoulder[0],yy+top-white_shoulder[1]
    axial = (wx*white_axis[0]+wy*white_axis[1])/white_length
    transverse = (wy*white_axis[0]-wx*white_axis[1])/white_length
    white_waist = (abs(axial-.78)<.34) & (abs(transverse)<.62)
    masks, ambiguous = cloth_masks(art, slug, white_waist)
    cloth = masks[role]
    other = masks["blue" if role == "white" else "white"]
    # Bridge the shaded lapel, drawn belt and dark fabric folds inside the gi.
    # Preserve any exposed contrasting gi at a crossing or occluding limb.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19,19))
    joined = cv2.morphologyEx(cloth, cv2.MORPH_CLOSE, kernel)
    joined = np.maximum(cloth, joined * (1-other))
    # Include the matted source edge. Leaving its dark or pale antialias pixels
    # behind would draw a second silhouette just outside the slimmer jacket.
    edge = cv2.dilate(joined,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
    cloth_weight = cv2.GaussianBlur(edge.astype(np.float32),(0,0),.70)
    other_distance = cv2.distanceTransform(1-other,cv2.DIST_L2,5)
    cloth_weight *= smoothstep((other_distance-1)/5)
    factor = (profile * side_gate / np.maximum(1-profile, .5)).astype(np.float32)
    r,g,b = art.astype(np.int16).transpose(2,0,1)
    skin = ((r-g>5)&(r-b>12)&(r>37)&(b<g*1.08)).astype(np.uint8)
    contact_distance = cv2.distanceTransform(1-np.maximum(other,skin),cv2.DIST_L2,5)
    # A pulled-in jacket can expose mat, but a hidden section of the other
    # athlete has no source pixels. Ease the actual displacement to zero at
    # that contact, before sampling, to preserve the existing overlap.
    factor *= smoothstep((contact_distance-2)/(8+abs(across*factor)))
    move_x = np.float32(across * factor * side[0])
    move_y = np.float32(across * factor * side[1])
    warp = cv2.remap(art, xx+move_x, yy+move_y, cv2.INTER_LINEAR,
                     borderMode=cv2.BORDER_REPLICATE)
    fitted = art.astype(np.float32) + cloth_weight[...,None]*(warp.astype(np.float32)-art)
    if cover is not None:
        original_cover = cover["source"][top:bottom,left:right].astype(np.float32)
        warped_cover = cv2.remap(original_cover, xx+move_x, yy+move_y, cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_REPLICATE)
        fitted_cover = original_cover + cloth_weight*(warped_cover-original_cover)
    # Move the original antialiased hand and its local backing together. A
    # mask of the old skin color would leave a detached rim at every fingertip.
    hand_support = cv2.dilate(skin,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
    newly_covered = np.zeros(skin.shape,bool)
    hand_region = np.zeros(skin.shape,bool)
    rival_guard = None
    if owners is not None and hands:
        foreign = owners[top:bottom,left:right] == (2 if role=="white" else 1)
        rival_guard = cv2.distanceTransform((~foreign).astype(np.uint8),cv2.DIST_L2,5)
    for (cx,cy,vx,vy,half_width), visibility in hands:
        length = np.hypot(vx,vy)
        tx,ty = vx/length, vy/length
        hx,hy = xx+left-cx, yy+top-cy
        longitudinal = hx*tx + hy*ty
        lateral = -hx*ty + hy*tx
        # Anchor the wrist as the palm and glove-free fingers contract. Feather
        # the recessed edge so the newly visible backdrop meets the old cuff.
        reach = np.sqrt((longitudinal/(length*1.70))**2+(lateral/(half_width*1.80))**2)
        local = .095*smoothstep((longitudinal/length+1.3)/.80)
        local *= (1-smoothstep((reach-.82)/.38))*visibility
        if rival_guard is not None:
            local *= smoothstep((rival_guard-5)/12)
        # Color cannot distinguish the two grapplers' fingers at contact. Ease
        # this hand's displacement out around the rival's observed palm.
        for rival_pose, rival_visibility in locations["blue" if role=="white" else "white"][2]:
            rx,ry,rvx,rvy,rwidth = rival_pose
            rlength = np.hypot(rvx,rvy)
            rdx,rdy = xx+left-rx,yy+top-ry
            rlong = (rdx*rvx+rdy*rvy)/rlength
            rside = (-rdx*rvy+rdy*rvx)/rlength
            rival_reach = np.hypot(rlong/(rlength*1.25),rside/(rwidth*1.5))
            local *= 1-rival_visibility*(1-smoothstep((rival_reach-.78)/.53))
        hdx = (hx + .75*vx)*local
        hdy = (hy + .75*vy)*local
        map_x,map_y=xx+hdx.astype(np.float32),yy+hdy.astype(np.float32)
        hand = cv2.remap(art,map_x,map_y,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
        warped_support = cv2.remap(hand_support,map_x,map_y,cv2.INTER_NEAREST)
        moved = (local > .0001) & ((hand_support != 0) | (warped_support != 0))
        if owners is not None:
            moved &= owners[top:bottom,left:right] == (1 if role=="white" else 2)
        fitted[moved] = hand[moved]
        hand_region |= moved
        newly_covered |= moved & (cv2.remap(skin,map_x,map_y,cv2.INTER_LINEAR) != 0)
        if cover is not None:
            hand_cover = cv2.remap(original_cover,map_x,map_y,cv2.INTER_LINEAR,
                                   borderMode=cv2.BORDER_REPLICATE)
            fitted_cover[moved] = hand_cover[moved]
    fitted = np.rint(np.clip(fitted,0,255)).astype(np.uint8)
    # Preserve the uniform floor and sky in the original. Antialiased outlines
    # still belong to the athlete; protect uninterrupted backdrop interiors.
    if slug == "leg-hook":
        background = ((g-r >= 5) & (g-b >= 12) & (r > 65)) | ((r > 110) & (g-r > 6) & (b-g > 3))
    else:
        background = (r == g) & (g == b) & (r < 57)
    empty = cv2.erode(background.astype(np.uint8), np.ones((7,7),np.uint8)).astype(bool)
    fitted[empty & ~newly_covered] = art[empty & ~newly_covered]
    fitted[ambiguous] = art[ambiguous]
    if hand_region.any():
        # A nearly touching hand can split a couple of old fingertip pixels
        # from their original island. Replace just those disconnected remnants
        # with the closest clear backing (the same photographed mat or gi).
        def warm(image):
            rr,gg,bb = image.astype(np.int16).transpose(2,0,1)
            return ((rr-gg>3)&(rr-bb>7)&(rr>19)&(bb<gg*1.12)).astype(np.uint8)
        old_skin,new_skin = warm(art),warm(fitted)
        _,old_labels,old_stats,_ = cv2.connectedComponentsWithStats(old_skin,8)
        _,new_labels,new_stats,_ = cv2.connectedComponentsWithStats(new_skin,8)
        old_size = old_stats[:,cv2.CC_STAT_AREA][old_labels]
        new_size = new_stats[:,cv2.CC_STAT_AREA][new_labels]
        stray = hand_region & (new_skin!=0) & (old_skin!=0) & (old_size>120) & (new_size<40)
        if stray.any():
            restore = cv2.dilate(stray.astype(np.uint8),np.ones((3,3),np.uint8)).astype(bool)
            restore &= (new_skin==0)|(new_size<40)
            backing = cv2.dilate(new_skin | old_skin,np.ones((3,3),np.uint8))
            _,nearest = cv2.distanceTransformWithLabels(backing,cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
            available = backing==0
            colors = np.zeros((int(nearest.max())+1,3),np.uint8)
            colors[nearest[available]] = art[available]
            fitted[restore] = colors[nearest[restore]]
            if cover is not None:
                depth = np.zeros(len(colors),np.uint8)
                depth[nearest[available]] = original_cover[available].astype(np.uint8)
                fitted_cover[restore] = depth[nearest[restore]]
        # The sampler also sees fabric between and beside the fingers. Its
        # folds stay still where neither the original nor fitted hand covers
        # them, even when they belong to the partner.
        fixed_fabric = cv2.erode(other & (1-skin), np.ones((5,5),np.uint8)).astype(bool)
        fixed_fabric &= ~newly_covered
        fitted[fixed_fabric] = art[fixed_fabric]
        if cover is not None:
            fitted_cover[fixed_fabric] = original_cover[fixed_fabric]
    delta = np.max(np.abs(fitted.astype(np.int16)-art),axis=2)
    alpha = (delta>=3).astype(np.uint8)*255
    ys,xs = np.where(alpha)
    if not len(xs):
        return None
    x1,x2 = xs.min(),xs.max()+1
    y1,y2 = ys.min(),ys.max()+1
    color = fitted[y1:y2,x1:x2].copy()
    opacity = alpha[y1:y2,x1:x2]
    color[opacity==0] = 0
    tile = Image.fromarray(np.dstack([color,opacity]))
    if cover is not None:
        cover[role] = np.rint(np.clip(fitted_cover[y1:y2,x1:x2],0,255)).astype(np.uint8)
    return (int(left+x1),int(top+y1),tile)


def paired_patches(rgb, slug, poses, cover=None):
    roles = ("white","blue")
    owners = hand_owners(rgb,poses)
    patches = {role:changed_pixels(rgb,slug,role,poses,cover,owners) for role in roles}
    if any(p is None for p in patches.values()):
        return patches
    # Touching skin, specular highlights, and antialiased fabric edges can
    # have ambiguous ownership. Keep those exact source pixels for both roles.
    masks = []
    for left,top,patch in patches.values():
        matte = Image.new("L",(rgb.shape[1],rgb.shape[0]))
        matte.paste(patch.getchannel("A"),(left,top))
        masks.append(np.asarray(matte))
    common = (masks[0] != 0) & (masks[1] != 0)
    if common.any():
        for role,(left,top,patch) in patches.items():
            rgba = np.array(patch)
            unresolved = common & (owners != (1 if role=="white" else 2))
            rgba[unresolved[top:top+patch.height,left:left+patch.width]] = 0
            patches[role] = (left,top,Image.fromarray(rgba))
    return patches


def foreground_patch(body, alpha):
    if body is None:
        return None
    x,y,patch = body
    rgba = np.array(patch)
    rgba[...,3] = np.minimum(alpha,rgba[...,3])
    rgba[rgba[...,3] == 0] = 0
    result = Image.fromarray(rgba)
    bounds = result.getbbox()
    return (x+bounds[0],y+bounds[1],result.crop(bounds)) if bounds else None


def original_cover(track, atlas, frame):
    plane = np.zeros((track["height"],track["width"]),np.uint8)
    spec = track["occlusion"]
    origin = spec["origins"][frame]
    if origin:
        x,y = origin
        w,h = spec["tileWidth"],spec["tileHeight"]
        sx,sy = frame%spec["columns"]*w,frame//spec["columns"]*h
        plane[y:y+h,x:x+w] = atlas[sy:sy+h,sx:sx+w]
    return {"source":plane}


def save_atlas(slug, role, first, tiles):
    maximum = 2048
    x = y = row_height = extent = 0
    cells = []
    placements = []
    for tile in tiles:
        if tile is None:
            cells.append([0,0,0,0,0,0])
            continue
        left, top, img = tile
        w,h = img.size
        if x+w>maximum:
            x=0
            y+=row_height
            row_height=0
        cells.append([x,y,w,h,left,top])
        placements.append((img,(x,y)))
        extent=max(extent,x+w)
        row_height=max(row_height,h)
        x+=w
    sheet = Image.new("RGBA",(max(1,extent),max(1,y+row_height)))
    assert max(sheet.size)<=4096, sheet.size
    for image, origin in placements:
        sheet.paste(image, origin)
    name = f"body-{slug}-{role}-{first:03}.webp"
    sheet.save(ASSETS/name, lossless=True,method=4)
    return {"src":f"/assets/clip-face-tracks/{name}","width":sheet.width,"height":sheet.height,
            "firstFrame":first,"cells":cells}


def build(slug, stem):
    prefix = PUBLIC/stem
    video = next(prefix.parent.glob(prefix.name + "*.mp4"))
    poster = next(prefix.parent.glob(prefix.name + "*.webp"))
    track = json.loads((TRACKS/f"{slug}.json").read_text())
    sha = hashlib.sha256(video.read_bytes()).hexdigest()
    assert sha==track["sha256"]
    manifest = {field:track[field] for field in ("sha256","width","height","fps","frames","posterFrame")}
    roles = ("white","blue")
    stream = cv2.VideoCapture(str(video))
    stacks = {role:[] for role in roles}
    fronts = {role:[] for role in roles}
    cover_atlas = np.array(Image.open(PUBLIC/track["occlusion"]["src"].lstrip("/")).convert("RGBA"))[...,3]
    for role in roles:
        manifest[role]={"sheets":[],"occlusion":{"sheets":[]}}
    for frame in range(track["frames"]):
        ok,bgr=stream.read()
        assert ok
        rgb=cv2.cvtColor(bgr,cv2.COLOR_BGR2RGB)
        poses=body_locations(slug,frame)
        cover = original_cover(track,cover_atlas,frame)
        patches = paired_patches(rgb,slug,poses,cover)
        for role in roles:
            stacks[role].append(patches[role])
            fronts[role].append(foreground_patch(patches[role],cover.get(role)))
        if (frame+1)%12==0 or frame+1==track["frames"]:
            for role in roles:
                stack=stacks[role]
                manifest[role]["sheets"].append(save_atlas(slug,role,frame+1-len(stack),stack))
                front = fronts[role]
                manifest[role]["occlusion"]["sheets"].append(
                    save_atlas(slug,role+"-foreground",frame+1-len(front),front))
                front.clear()
                stack.clear()
    assert not stream.read()[0]
    stream.release()
    rgb=np.array(Image.open(poster).convert("RGB").resize((track["width"],track["height"]),Image.Resampling.LANCZOS))
    manifest["poster"]={}
    cover = original_cover(track,cover_atlas,track["posterFrame"])
    posters = paired_patches(rgb,slug,body_locations(slug,track["posterFrame"]),cover)
    for role in roles:
        patch=posters[role]
        if patch is None:
            continue
        x,y,img=patch
        name=f"body-{slug}-{role}-poster.webp"
        img.save(ASSETS/name,lossless=True,method=4)
        manifest["poster"][role]={"src":f"/assets/clip-face-tracks/{name}",
                                 "cell":[0,0,img.width,img.height,x,y]}
        front = foreground_patch(patch,cover.get(role))
        if front:
            x,y,img = front
            name = f"body-{slug}-{role}-foreground-poster.webp"
            img.save(ASSETS/name,lossless=True,method=4)
            manifest["poster"][role]["occlusion"] = {"src":f"/assets/clip-face-tracks/{name}",
                                                      "cell":[0,0,img.width,img.height,x,y]}
    (TRACKS/f"body-{slug}.json").write_text(json.dumps(manifest, separators=(",",":"))+"\n")
    print(slug,track["frames"],"frames, both roles",flush=True)


if __name__=="__main__":
    for name,source in SOURCES.items():
        build(name,source)
