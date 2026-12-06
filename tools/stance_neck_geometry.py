"""Recover the visible nape from the original native facial skin and its current 875 bones."""

import json
from pathlib import Path

import cv2 as cv
import numpy as np
from scipy import ndimage

from stance_wardrobe_geometry import deform, mesh, project


def load_face(path):
    data = json.loads(Path(path).read_bytes())
    asset = mesh(path)
    vertices = asset[0][:,:3]
    # The external head-and-neck surface is the single connected material
    # group that spans both collarbones. Exclude eyelashes, teeth and eyes.
    groups = np.array([row["group"] for row in data["triangles"]])
    spans = {group:np.ptp(vertices[asset[1][groups==group],2]) for group in np.unique(groups)}
    surface = asset[1][groups==max(spans,key=spans.get)]
    return asset,surface,data["sourceMesh"]


def _visible_surface(face, world, camera, fov, crop, size):
    asset, triangles, _ = face
    posed = deform(asset,world)
    pixels,depth = project(posed,camera,fov,crop,size)
    lo = np.maximum(0,np.floor(pixels[triangles].min(axis=(0,1))-3).astype(int))
    hi = np.minimum(size,np.ceil(pixels[triangles].max(axis=(0,1))+3).astype(int))
    width,height = hi-lo
    # The cropped buffer stores the visible triangle's native rest location.
    # Sorting by depth also prevents a frontal jaw from becoming a visible neck.
    scale = 2
    screen = (pixels-lo+.5)*scale-.5
    z = depth[triangles]
    lower = np.maximum(0,np.ceil(screen[triangles].min(axis=1)).astype(int))
    upper = np.minimum([width*scale-1,height*scale-1],np.floor(screen[triangles].max(axis=1)).astype(int))
    sizes = upper-lower+1
    valid = np.flatnonzero(np.all(sizes>0,axis=1)&np.all(z>0,axis=1))
    count=width*height*scale*scale
    zbuf=np.full(count,np.inf,np.float64)
    hit=np.full(count,-1,np.int32)
    bary=np.zeros((count,3),np.float32)
    for group in np.array_split(valid,max(1,len(valid)//256)):
        ny,nx=sizes[group].max(axis=0)[::-1]
        yy,xx=np.mgrid[:ny,:nx]
        x=lower[group,0,None,None]+xx
        y=lower[group,1,None,None]+yy
        a,b,c=screen[triangles[group]].transpose(1,0,2)
        bx=(b[:,0]-a[:,0])[:,None,None];by=(b[:,1]-a[:,1])[:,None,None]
        cx=(c[:,0]-a[:,0])[:,None,None];cy=(c[:,1]-a[:,1])[:,None,None]
        px=x-a[:,0,None,None];py=y-a[:,1,None,None]
        area=bx*cy-by*cx; denom=np.where(abs(area)>1e-6,area,1)
        wb=(px*cy-py*cx)/denom;wc=(py*bx-px*by)/denom;wa=1-wb-wc
        ok=(xx<sizes[group,0,None,None])&(yy<sizes[group,1,None,None])&(abs(area)>1e-6)&(wa>=0)&(wb>=0)&(wc>=0)
        tri,iy,ix=np.where(ok)
        if not len(tri): continue
        index=(y[tri,iy,ix]*width*scale+x[tri,iy,ix]).astype(int)
        weights=np.stack([wa[tri,iy,ix],wb[tri,iy,ix],wc[tri,iy,ix]],axis=1)/z[group[tri]]
        dist=1/weights.sum(axis=1)
        # Several triangles in a batch can cover a pixel. Use its nearest
        # triangle and the same perspective-correct weights for rest UVs.
        np.minimum.at(zbuf,index,dist)
        keep=np.isclose(dist,zbuf[index],rtol=0,atol=3e-5)
        index=index[keep];hit[index]=group[tri[keep]];bary[index]=weights[keep]*dist[keep,None]
    visible=hit>=0
    valid_tri=triangles[np.maximum(0,hit)]
    rest=np.einsum("nij,ni->nj",asset[0][valid_tri,:3],bary)
    box = np.s_[lo[1]:hi[1],lo[0]:hi[0]]
    return box,rest,visible,zbuf.reshape(height,scale,width,scale)


def posterior_skin(face, world, camera, fov, crop, size):
    """Project the back of the neck, excluding the throat on profile views."""
    box,rest,visible,depth = _visible_surface(face,world,camera,fov,crop,size)
    height,scale,width,_ = depth.shape
    # In the native rest pose the ear roots are at Y=1 cm and the under-chin
    # bones at Y=7.5–9.8 cm. Fade through the lateral neck on either side of
    # the ear plane. The registered visible-skin plate supplies its vertical
    # extent at runtime, including the small area above the stock haircut.
    t = np.clip((4-rest[:,1])/6,0,1)
    values = (visible*t*t*(3-2*t)).reshape(height*scale,width*scale)
    return box,cv.resize(values,(width,height),interpolation=cv.INTER_AREA)


def surface(face, world, camera, fov, crop, size):
    box,rest,visible,depth = _visible_surface(face,world,camera,fov,crop,size)
    height,scale,width,_ = depth.shape
    # The actual throat lies below the chin, with progressively higher skin
    # visible behind the ears and into the occiput on a rear view.
    side=np.clip((8-rest[:,1])/14,0,1)
    top=155.5+10.2*side
    shade=np.clip((top-rest[:,2])/2.8,0,1)*visible
    allskin=visible.reshape(height*scale,width*scale).astype(np.float32)
    throat=shade.reshape(height*scale,width*scale).astype(np.float32)
    outer=visible*np.clip((9-rest[:,1])/10,0,1)*np.clip((168.0-rest[:,2])/2.4,0,1)
    outline=cv.resize(outer.reshape(height*scale,width*scale).astype(np.float32),(width,height),interpolation=cv.INTER_AREA)
    jaw_band=visible*np.clip((top+4.5-rest[:,2])/2.3,0,1)
    available=cv.resize(jaw_band.reshape(height*scale,width*scale).astype(np.float32),(width,height),interpolation=cv.INTER_AREA)
    geometry=cv.resize(allskin,(width,height),interpolation=cv.INTER_AREA)
    neck=cv.resize(throat,(width,height),interpolation=cv.INTER_AREA)
    nearest=depth.min(axis=(1,3))
    return box,geometry,neck,nearest,outline,available


def recover(face, world, camera, fov, crop, size, images, role, blockers):
    box, physical, neck, depth, outline, available = surface(face,world,camera,fov,crop,size)
    source=images["original"][box]
    headless=images["headless"][box]
    isolated=images[role+"-head"][box]
    room=images["room"][box]
    def delta(a,b):
        return np.abs(a.astype(np.float32)-b.astype(np.float32)).max(axis=2)
    # The original image establishes cloth and sleeve occlusion where the
    # photographed head is detectable. Sub-pixel black edges can be dark in
    # both passes, so the physical skin determines the antialiasing there.
    native_seen=np.minimum(delta(source,headless),delta(isolated,room))
    garment=delta(headless,room)
    occluded=np.clip((garment-3)/14,0,1)*np.clip((12-native_seen)/8,0,1)
    face_valid = np.isfinite(depth)
    nearer = np.zeros_like(physical)
    nearer[face_valid]=np.clip((blockers[box][face_valid]-depth[face_valid]+.06)/.28,0,1)
    # Differentiated white/black gi exposures detect true cloth even when
    # the dark jacket has the same RGB as the black background.
    cloth_response=np.maximum(delta(images["lead-gi"][box],headless),delta(images["other-gi"][box],headless))
    cloth_unchanged=np.clip((cloth_response-10)/35,0,1)*np.clip((15-native_seen)/9,0,1)
    visible=nearer*(1-np.maximum(occluded,cloth_unchanged))
    b,g,r=source.astype(np.float32).transpose(2,0,1)
    clean=(neck>.35)&(physical>.9)&(native_seen>14)&(r>64)&(r>g*1.16)&(g>b*1.04)
    if not clean.any():
        return None
    # Only clean, exposed neck flesh supplies lighting where the original
    # stock groom covered the skin. Exclude connected darker hair stubble.
    bright=np.percentile(r[clean],72)
    clean &= r>=max(68,bright*.72)
    seed=cv.erode(clean.astype(np.uint8),np.ones((3,3),np.uint8)).astype(np.float32)
    if not seed.any():
        return None
    distance,nearest=ndimage.distance_transform_edt(seed==0,return_indices=True)
    confidence=cv.GaussianBlur(seed,(0,0),5)
    filtered=cv.GaussianBlur(source.astype(np.float32)*seed[:,:,None],(0,0),5)/np.maximum(confidence[:,:,None],1e-5)
    fill=np.where((confidence>.018)[:,:,None],filtered,filtered[nearest[0],nearest[1]])
    natural=np.clip((r-bright*.60)/(bright*.24),0,1)*np.clip((r-g-5)/17,0,1)*np.clip((g-b-1)/12,0,1)*np.clip((native_seen-8)/14,0,1)
    natural*=np.clip((8-distance)/7,0,1)
    light=source*natural[:,:,None]+fill*(1-natural[:,:,None])
    coverage=physical*visible*np.clip(neck/.09,0,1)
    # The capped envelope trims only the neutral donor's lower neck in a
    # place where the original native head mesh leaves air. Its chosen skull,
    # chin and ears may still retain their own different external shape.
    distance_to_surface,closest=ndimage.distance_transform_edt(physical<.7,return_indices=True)
    edge_weight=np.maximum(neck,outline)[closest[0],closest[1]]
    outer=(1-physical)*np.minimum(1,edge_weight*3)*np.clip((28-distance_to_surface)/14,0,1)
    barrier=np.maximum(neck*visible,outer)
    # The browser samples the selected person's own photographed neck. This
    # plate preserves only the low-frequency lighting from uncovered native
    # skin, so a stock groom or stock complexion cannot mark a shaved nape.
    luminance=fill @ np.array([.114,.587,.299])
    level=np.median(luminance[seed>0])
    tone=np.uint8(np.clip(128*luminance/max(1,level),112,146)+.5)
    return (box,np.uint8(np.clip(light+.5,0,255)),np.uint8(coverage*255+.5),
            np.uint8(barrier*255+.5),tone,np.uint8(available*visible*255+.5))
