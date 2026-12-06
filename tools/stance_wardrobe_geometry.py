"""Project the actual weighted Unreal garment triangles for a frozen native camera."""
import json
import math
from pathlib import Path

import cv2 as cv
import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation


def transform(translation, quaternion, scale):
    m = np.eye(4)
    m[:3,:3] = Rotation.from_quat(quaternion).as_matrix() @ np.diag(scale)
    m[:3,3] = translation
    return m


def mesh(source, patch=None):
    data = json.loads(Path(source).read_bytes())
    fit = json.loads(Path(patch).read_bytes()) if patch else None
    if fit is not None:
        assert data["sourceMesh"] == fit["sourceMesh"] and data["meshHash"] == fit["expectedMeshHash"]
    assert all(i==row["id"] for i,row in enumerate(data["vertices"]))
    positions=np.array([v["positionCm"] for v in data["vertices"]])
    triangles=np.array([row["vertices"] for row in data["triangles"]],np.int32)
    # Derive the two actual trouser-leg islands by topology, before posing the
    # mesh. The coat skirts share pelvis weights and overlap the trousers.
    a=triangles.ravel(); b=triangles[:,[1,2,0]].ravel()
    graph=csr_matrix((np.ones(len(a)),(a,b)),shape=(len(positions),len(positions)))
    _, labels=connected_components(graph,directed=False)
    leg_ids=np.unique(labels[positions[:,2]<15])
    if fit is not None:
        assert len(leg_ids)==2
    trouser=np.isin(labels[triangles[:,0]],leg_ids) if fit is not None else np.zeros(len(triangles),bool)
    lower_coat=np.empty(0,np.intp)
    legs={}
    if fit is not None:
        panel_ids = [group for group in np.unique(labels)
                     if 70 < positions[labels==group,2].min() < 90 and positions[labels==group,2].max()>145]
        lower_coat = np.flatnonzero(np.isin(labels,panel_ids) & (positions[:,2]<108))
        for group in leg_ids:
            idx = np.flatnonzero(labels==group)
            legs["l" if positions[idx,0].mean()>0 else "r"]=idx
    for row in (fit["vertices"] if fit is not None else []):
        i=row["id"]
        assert np.allclose(positions[i],row["fromCm"],atol=1e-4)
        positions[i]=row["toCm"]
    ref=[]; names=[]
    for row in data["bones"]:
        local=transform(row["translationCm"],row["rotationQuaternionXYZW"],row["scale"])
        parent=row["parent"]
        ref.append(ref[parent]@local if parent>=0 else local)
        names.append(row["name"].lower())
    # A padded per-vertex influence table keeps native LOD0 weights exactly.
    count=max(len(row["skinWeights"]) for row in data["vertices"])
    bone=np.zeros((len(positions),count),np.int32)
    weight=np.zeros_like(bone,dtype=np.float32)
    for i,v in enumerate(data["vertices"]):
        for j,influence in enumerate(v["skinWeights"]):
            bone[i,j]=influence["boneIndex"]
            weight[i,j]=influence["weight"]
    assert np.max(np.abs(weight.sum(axis=1)-1))<1e-4
    return np.c_[positions,np.ones(len(positions))],triangles,trouser,names,np.linalg.inv(ref),bone,weight,lower_coat,legs


def deform(asset, world):
    pos,_,_,names,ref_inverse,index,weight=asset[:7]
    world={k.lower():v for k,v in world.items()}
    matrices=[]
    for name in names:
        value=world[name]
        matrices.append(transform(value[:3],value[3:7],value[7:]))
    skin=np.asarray(matrices)@ref_inverse
    final=np.zeros((len(pos),3))
    for j in range(index.shape[1]):
        influence=weight[:,j]
        keep=influence>0
        final[keep]+=np.einsum("nij,nj->ni",skin[index[keep,j],:3,:],pos[keep])*influence[keep,None]
    return final


def project(points,camera,fov,crop,size):
    eye=np.asarray(camera["position"],dtype=float)
    forward=np.asarray(camera["aim"])-eye
    forward/=np.linalg.norm(forward)
    right=np.cross([0,0,1],forward); right/=np.linalg.norm(right)
    up=np.cross(forward,right)
    rel=np.atleast_2d(points)-eye
    depth=rel@forward
    f=1280/math.tan(math.radians(fov/2))
    raw=np.stack([1280+f*(rel@right)/depth,720-f*(rel@up)/depth],axis=-1)
    return (raw-np.asarray(crop[:2]))/np.asarray(crop[2:])*np.asarray(size)-.5, depth


def garment_mask(asset,world,camera,fov,crop,size,return_depth=False,return_direction=False,positions=None):
    pos=deform(asset,world) if positions is None else positions
    pixels,depth=project(pos,camera,fov,crop,size)
    tri=asset[1]
    screen=pixels[tri]
    z=depth[tri]
    color=np.where(asset[2],2,1)
    # The folded knee, coat skirts and trousers interpenetrate in this rig.
    # Compare true perspective-correct depth for each covered pixel. Triangle
    # centroid sorting can reverse locally steep overlapping folds.
    width,height=size
    zbuffer=np.full(width*height,np.iinfo(np.uint64).max,np.uint64)
    if return_depth:
        surface_depth = np.full((2,height*width),np.inf,np.float32)
        if return_direction:
            direction_depth=np.full((2,height*width),np.inf,np.float32)
    lower=np.maximum(0,np.ceil(screen.min(axis=1)).astype(int))
    upper=np.minimum([width-1,height-1],np.floor(screen.max(axis=1)).astype(int))
    lengths=upper-lower+1
    visible=np.where((lengths[:,0]>0)&(lengths[:,1]>0)&np.all(z>0,axis=1))[0]
    for group in np.array_split(visible,max(1,math.ceil(len(visible)/384))):
        if not len(group):continue
        sizes=lengths[group]
        yy,xx=np.mgrid[:sizes[:,1].max(),:sizes[:,0].max()]
        x=lower[group,0,None,None]+xx; y=lower[group,1,None,None]+yy
        a,b,c=screen[group,0],screen[group,1],screen[group,2]
        xb=(b[:,0]-a[:,0])[:,None,None];yb=(b[:,1]-a[:,1])[:,None,None]
        xc=(c[:,0]-a[:,0])[:,None,None];yc=(c[:,1]-a[:,1])[:,None,None]
        px=x-a[:,0,None,None];py=y-a[:,1,None,None]
        area=xb*yc-yb*xc
        safe=np.where(abs(area)>1e-7,area,1.)
        v=(px*yc-py*xc)/safe;u=(py*xb-px*yb)/safe;w=1-v-u
        covered=((xx<sizes[:,0,None,None])&(yy<sizes[:,1,None,None])&
                 (abs(area)>1e-7)&(u>=-1e-8)&(v>=-1e-8)&(w>=-1e-8))
        face,yindex,xindex=np.where(covered)
        if not len(face):continue
        selected=(face,yindex,xindex)
        depth_at=1/(w[selected]/z[group[face],0]+v[selected]/z[group[face],1]+u[selected]/z[group[face],2])
        packed=(np.rint(depth_at*100000).astype(np.uint64)*4+color[group[face]].astype(np.uint64))
        indices = y[selected]*width+x[selected]
        np.minimum.at(zbuffer,indices,packed)
        if return_depth:
            np.minimum.at(surface_depth,(color[group[face]]-1,indices),depth_at)
            if return_direction:
                jacket=color[group[face]]==1
                winding=(area[face,0,0]>0).astype(np.int32)
                np.minimum.at(direction_depth,(winding[jacket],indices[jacket]),depth_at[jacket])
    mask=(zbuffer%4).astype(np.uint8)
    mask[zbuffer==np.iinfo(np.uint64).max]=0
    if return_depth:
        if return_direction:
            return mask.reshape(height,width),surface_depth.reshape(2,height,width),direction_depth.reshape(2,height,width)
        return mask.reshape(height,width),surface_depth.reshape(2,height,width)
    return mask.reshape(height,width)


def resolve_skirt_intersections(asset, world, posed):
    """Move only the coat's lower panels outside the posed native trouser legs.

    The released body, shading, sleeves and belt remain those of the movie. This
    second surface identifies cloth ownership where one licensed mesh panel
    penetrates another during a bend.
    """
    vertices, legs = asset[7:]
    coat = posed[vertices]
    best = np.zeros_like(coat)
    max_shift = np.zeros(len(coat))
    for side,indices in legs.items():
        hip = np.asarray(world["thigh_"+side][:3])
        axis = np.asarray(world["calf_"+side][:3])-hip
        axis /= np.linalg.norm(axis)
        horizontal = np.cross(axis,[1,0,0] if abs(axis[2])>.92 else [0,0,1])
        horizontal /= np.linalg.norm(horizontal)
        vertical = np.cross(axis,horizontal)

        def cylinders(points):
            rel = points-hip
            axial = rel@axis
            radial = rel-axial[:,None]*axis
            radius = np.linalg.norm(radial,axis=1)
            angle = np.arctan2(radial@vertical,radial@horizontal)
            # The circle avoids a discontinuity when a fold crosses +/-pi.
            coordinates = np.column_stack((axial,12*np.sin(angle),12*np.cos(angle)))
            return coordinates,radial,radius

        real,_,radii = cylinders(posed[indices])
        query,radial,radius = cylinders(coat)
        distance,nearby = cKDTree(real).query(query,k=10)
        weight = 1/(.1+distance)**2
        envelope = (radii[nearby]*weight).sum(1)/weight.sum(1)
        shift = np.maximum(0,envelope+.35-radius)
        confident = (distance[:,0]<=4)&(radius>=1)&(query[:,0]>=-7)&(query[:,0]<=37)
        update = confident & (shift>max_shift)
        max_shift[update] = shift[update]
        best[update] = radial[update]*(shift[update]/radius[update])[:,None]
    corrected=posed.copy()
    corrected[vertices]+=best
    return corrected


def posed_garment_mask(asset,world,camera,fov,crop,size):
    posed=deform(asset,world)
    materials=garment_mask(asset,world,camera,fov,crop,size,positions=posed)
    projected=garment_mask(asset,world,camera,fov,crop,size,
                           positions=resolve_skirt_intersections(asset,world,posed))
    repair=((materials==2)&(projected==1)).astype(np.uint8)
    if not repair.any():
        return materials
    rows=np.where(materials!=0)[0]
    extent=int(np.clip(round(np.ptp(rows)*.05),15,50))
    top=(materials==1).astype(np.uint8)
    # Repairs may join or continue panels above their true bottom folds.
    # Reject thin escaped strands of geometry below the native visible hem.
    adjacent=cv.dilate(top,np.ones((extent+1,extent*2+1),np.uint8),anchor=(extent,2))
    repair &= adjacent
    diameter=max(3,round(extent/6)|1)
    kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,(diameter,diameter))
    repair=cv.morphologyEx(repair,cv.MORPH_OPEN,kernel)
    closed=cv.morphologyEx(np.maximum(top,repair),cv.MORPH_CLOSE,np.ones((extent|1,3),np.uint8))
    nearby=cv.dilate(repair,np.ones(((extent+10)|1,(extent//2)|1),np.uint8))
    corrected=materials.copy()
    corrected[(materials==2)&((repair!=0)|((closed!=0)&(nearby!=0)))]=1
    return corrected


def neutral_skirt(cloth,camera,role):
    """Restore the continuous photographed panel above its lower edge and slit."""
    calibration = json.loads(Path(__file__).with_name("standing_hem_calibration.json").read_bytes())
    polygons = [np.asarray(vertices,np.int32) for vertices in calibration["outlines"][camera][role]]
    region = np.zeros_like(cloth)
    cv.fillPoly(region,polygons,255)
    corrected=cloth.copy()
    corrected[(cloth==2)&(region>0)]=1
    return corrected


def trouser_weight(cloth):
    from scipy import ndimage
    pants=(cloth==2).astype(np.uint8)
    count,labels,stats,_=cv.connectedComponentsWithStats(pants)
    if count<=1:raise ValueError("No projected trouser triangles")
    # Suppress small isolated glimpses where the physical pants protrude
    # through the jacket above the belt. Preserve the two true leg silhouettes,
    # the open skirt and all sizeable exposed sections at the crotch.
    area=stats[1:,cv.CC_STAT_AREA]
    retain=np.r_[False,area>=max(32,area.max()*.008)]
    pants=retain[labels]
    _,nearest=ndimage.distance_transform_edt(cloth==0,return_indices=True)
    return cv.GaussianBlur(np.uint8(pants[nearest[0],nearest[1]])*255,(0,0),.65)
