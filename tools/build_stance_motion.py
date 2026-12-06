"""Build browser motion maps from registered Unreal Movie Render Queue frames.

Each RGB PNG holds two inverse-displacement channels in display-space pixels.
Sample pixel centers, with the tile edges at the two ends of the image domain.
The background stays fixed. Nearby hair follows the measured native head.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image


SIZE = (1620, 1080)
GRID = (271, 181)
COLUMNS = 8
ROLES = ("Attacker", "Defender")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def normalized(a):
    return a / np.linalg.norm(a)


def screen_joints(camera, fov, state):
    eye = np.asarray(camera["position"])
    forward = normalized(np.asarray(camera["aim"]) - eye)
    right = normalized(np.cross([0, 0, 1], forward))
    up = np.cross(forward, right)
    focal = 640 / math.tan(math.radians(fov / 2))
    def project(world):
        p = np.asarray(world) - eye
        return np.array([640, 360]) + focal * np.array([p @ right, -(p @ up)]) / (p @ forward)
    return {role: {k: project(v) for k, v in state["roles"][role]["worldJoints"].items()}
            for role in ROLES}


def load_source(directory):
    record = json.loads((directory / "report.json").read_bytes())
    result = json.loads((directory / "job-result.json").read_bytes())
    assert result["ok"] and record["status"] == "complete"
    assert len(record["outputs"]) == len(result["outputs"]) == len(record["captures"])
    published = {(item["camera"],item["frame"]):item for item in result["outputs"]}
    assert len(published) == len(result["outputs"])
    spec = record["spec"]
    assert spec["width"] == 1280 and spec["height"] == 720
    rows = {}
    for image, capture in zip(record["outputs"], record["captures"]):
        assert image["sameFrozenGeometry"] and image["frame"] == capture["frame"]
        if image["frame"] in rows:
            raise ValueError("Duplicate movie frame")
        camera = image["camera"]
        receipt = published[camera,image["frame"]]
        assert Path(image["path"]).name==receipt["file"] and image["sha256"]==receipt["sha256"]
        assert [receipt["width"],receipt["height"]]==[spec["width"],spec["height"]]
        rows[image["frame"]] = (directory / Path(image["path"]).name, image["sha256"],
                screen_joints(spec["cameras"][camera], spec["cameraFov"], capture["state"]))
    return rows


def presented_rows(rows,registration):
    assert set(map(int,registration['joints']))==set(rows)
    return {frame:(path,digest,{r:{k:np.asarray(v) for k,v in joints.items()}
                                for r,joints in registration['joints'][str(frame)].items()})
            for frame,(path,digest,_) in rows.items()}


def source_receipt(directory):
    report = json.loads((directory/"report.json").read_bytes())
    spec = report["spec"]
    receipt = (directory/"job-result.json").read_bytes()
    return {"sequence":spec["sequence"],"camera":spec["camera"],
            "outfits":spec["outfitMeshes"],"receiptSha256":sha(receipt)}


def native_image(row):
    path, digest, _ = row
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError("Native image hash differs: " + str(path))
    frame = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR)
    if frame.shape != (720, 1280, 3):
        raise ValueError("Native dimensions differ")
    return frame


def regions(joints, base):
    """Restrict extrapolation to a joint-connected body and the scalp region."""
    h, w = 720, 1280
    body = np.zeros((h, w), np.uint8)
    domes = []
    def xy(p):
        return tuple(np.rint(p).astype(int))
    for name in ROLES:
        pts = joints[name]
        old = base[name]
        # Infer camera proximity from a stable body segment.
        s = np.clip(np.linalg.norm(pts["calf_l"] - pts["foot_l"]) / 110, .65, 1.65)
        crown = pts["head"] - np.array([0., 23.]) * s
        cv.ellipse(body, xy(crown), (round(48*s), round(61*s)), 0, 0, 360, 255, -1)
        for side in ("_l", "_r"):
            for a, b, r in (("upperarm", "lowerarm", 30), ("lowerarm", "hand", 23),
                            ("thigh", "calf", 42), ("calf", "foot", 34), ("foot", "ball", 20)):
                cv.line(body, xy(pts[a+side]), xy(pts[b+side]), 255, round(r * 2*s))
            cv.circle(body, xy(pts["hand"+side]), round(24*s), 255, -1)
        cv.line(body, xy(pts["head"]), xy(pts["pelvis"]), 255, round(112*s))
        domes.append((crown, old["head"]-pts["head"], s))
    return body, domes


def motion_field(flow_solver, ref, current, old_joints, joints, grid, domain_scale):
    optical = flow_solver.calc(current, ref, None)
    body, domes = regions(joints, old_joints)
    optical *= (cv.GaussianBlur(body, (0,0), 5).astype(np.float32)/255)[:, :, None]
    # The native scalp can be smaller than the selected groom. Extend its local
    # motion into empty pixels above the ears, with continuous falloff.
    for center, joint_motion, s in domes:
        x, y = np.rint(center).astype(int)
        x0,x1=max(0,x-round(72*s)),min(1280,x+round(72*s)+1)
        y0,y1=max(0,y-round(80*s)),min(720,y+round(56*s)+1)
        yy,xx=np.mgrid[y0:y1,x0:x1]
        d=((xx-x)/(66*s))**2+((yy-y)/(76*s))**2
        neighborhood = optical[max(0,y-12):min(720,y+14),max(0,x-11):min(1280,x+11)]
        measured = np.median(neighborhood,axis=(0,1))
        if np.linalg.norm(measured-joint_motion)>12:
            measured=joint_motion
        black = np.clip((16-current[y0:y1,x0:x1].astype(np.float32))/12,0,1)
        weight=(black*np.clip((1-d)*4,0,1))[:,:,None]
        local=optical[y0:y1,x0:x1]
        local[:]=local*(1-weight)+weight*measured
    return cv.remap(optical, grid[0], grid[1], cv.INTER_LINEAR) * domain_scale


def closest_poses(rows, keys, images=None):
    """Return to the rest source between repeated leg lifts in one motion."""
    joint_names = ("head", "hand_l", "hand_r", "calf_l", "calf_r",
                   "foot_l", "foot_r", "ball_l", "ball_r")
    track = np.asarray([[rows[i][2][role][bone] for role in ROLES for bone in joint_names]
                        for i in range(len(rows))])
    patches = None
    if images is not None:
        # Two approaching wrists can project to the same position while
        # showing opposite sides of a hand. Match their photographed edges
        # and the nearby sleeves/feet as well as the skeletal coordinates.
        patches = []
        for i, image in enumerate(images):
            samples = []
            for role in ROLES:
                for bone in ("hand_l", "hand_r", "ball_l", "ball_r"):
                    center = tuple(map(float,rows[i][2][role][bone]))
                    patch = cv.getRectSubPix(image,(46,46),center)
                    samples.append(cv.resize(patch,(12,12),interpolation=cv.INTER_AREA))
            patches.append(samples)
        patches = np.asarray(patches,dtype=np.float32)
    closest = []
    for i, frame in enumerate(track):
        distances = np.linalg.norm(track[keys] - frame, axis=-1)
        # Match the most displaced extremities; static toes, floor areas,
        # and a partner already standing in place cannot swamp the comparison.
        score = np.sqrt(np.mean(np.sort(distances,axis=1)[:,-4:]**2,axis=1))
        if patches is not None:
            error = np.abs(patches[keys]-patches[i]).mean(axis=(2,3,4))
            phase = np.abs(np.array(keys)-i)
            score += 1.3*np.sort(error,axis=1)[:,-2:].mean(axis=1) + .065*np.minimum(phase,len(rows)-phase)
        closest.append(keys[int(np.argmin(score))])
    starts = [i for i,k in enumerate(closest) if i == 0 or k != closest[i-1]]
    return closest,starts


def choose_visible_poses(rows, keys, images, grid, scale, solver, chronological=False):
    """Compare rendered source poses in the visible hand, sleeve and foot pixels."""
    n = len(rows)
    key_index = {key: i for i, key in enumerate(keys)}
    bones = ("hand_l", "hand_r", "ball_l", "ball_r")
    track = np.asarray([[rows[i][2][role][bone] for role in ROLES for bone in bones] for i in range(n)])
    jump = np.linalg.norm(track[:,None]-track[keys][None,:],axis=-1)
    distance = np.sqrt((np.sort(jump,axis=2)[:,:,-4:]**2).mean(axis=2))
    phase = np.abs(np.arange(n)[:,None]-np.asarray(keys)[None,:])
    if not chronological:
        phase = np.minimum(phase,n-phase)
    gray = [cv.cvtColor(image,cv.COLOR_BGR2GRAY) for image in images]
    coarse = None if chronological else closest_poses(rows,keys,images)[0]
    scores = np.full((n,len(keys)),np.inf)
    y,x = np.mgrid[-17:18,-17:18].astype(np.float32)
    offsets = np.stack((x,y),axis=-1)
    x0,y0 = grid[0][0,0],grid[1][0,0]
    width,height = grid[0][0,-1]-x0,grid[1][-1,0]-y0
    for i in range(n):
        if i in key_index:
            scores[i,key_index[i]]=0
            continue
        sample = (track[i,:,None,None,:]+offsets).astype(np.float32)
        gx = np.ascontiguousarray(sample[:,:,:,0].reshape(-1,35))
        gy = np.ascontiguousarray(sample[:,:,:,1].reshape(-1,35))
        u = (gx-x0)/width*(GRID[0]-1)
        v = (gy-y0)/height*(GRID[1]-1)
        target = cv.remap(images[i],gx,gy,cv.INTER_LINEAR).astype(np.float32).reshape(-1,35,35,3)
        if chronological:
            # The bow and return are one continuous gesture. Select the better
            # visible source on either side of this moment, without replaying it.
            right = np.searchsorted(keys,i)
            nearby = {max(0,right-1), min(len(keys)-1,right)}
        else:
            nearby = {key_index[coarse[i]], *np.argsort(distance[i])[:3], *np.argsort(phase[i])[:3]}
        for k in nearby:
            src = keys[k]
            field = motion_field(solver,gray[src],gray[i],rows[src][2],rows[i][2],grid,scale)
            flow = cv.remap(field,u,v,cv.INTER_LINEAR)/scale
            predicted = cv.remap(images[src],gx+flow[:,:,0],gy+flow[:,:,1],cv.INTER_LINEAR)
            error = np.abs(target-predicted.reshape(-1,35,35,3)).mean(axis=(1,2,3))
            scores[i,k] = np.sort(error)[-3:].mean()+.12*distance[i,k]+.035*phase[i,k]
    # A single-frame switch has to earn two cuts. Adjacent source choices
    # with near-identical photographic error then keep the wrist continuous.
    total=scores[0].copy()
    previous=np.zeros((n,len(keys)),int)
    switch=1.2*(1-np.eye(len(keys)))
    if chronological:
        switch[np.tril_indices(len(keys),-1)] = np.inf
    for i in range(1,n):
        cost=total[:,None]+switch
        previous[i]=np.argmin(cost,axis=0)
        total=scores[i]+np.min(cost,axis=0)
    chosen=np.zeros(n,int)
    chosen[-1]=int(np.argmin(total))
    for i in range(n-1,0,-1):
        chosen[i-1]=previous[i,chosen[i]]
    source=np.asarray(keys)[chosen].tolist()
    return source,[i for i in range(n) if i==0 or source[i]!=source[i-1]]


def build(args):
    cv.setNumThreads(args.threads)
    rows = {}
    for directory in args.native:
        rows.update(load_source(directory))
    n = len(rows)
    assert sorted(rows) == list(range(n)), "The native sequence must cover every frame"
    x,y,w,h = np.array(args.crop)/2
    scale = np.array([SIZE[0]/w, SIZE[1]/h], np.float32)
    grid = np.meshgrid(np.linspace(x-.5,x+w-.5,GRID[0],dtype=np.float32),
                       np.linspace(y-.5,y+h-.5,GRID[1],dtype=np.float32))
    # A presentation pass can add directional weight shifts to a verified
    # native sequence. Its own exported images then drive the field, while the
    # source Unreal joints still define the person/floor and hair extents.
    presentation = None
    source_digest = None
    if args.presentation:
        for frame_path, expected_hash, _ in rows.values():
            if sha(frame_path.read_bytes()) != expected_hash:
                raise ValueError("Native source changed before presentation: " + str(frame_path))
        source_digest = sha(args.presentation.read_bytes())
        stream = cv.VideoCapture(str(args.presentation))
        frames = []
        while True:
            ok, frame = stream.read()
            if not ok:
                break
            assert frame.shape == (720,1280,3)
            frames.append(frame)
        stream.release()
        assert len(frames) == n, "Presentation count differs from its native take"
        presentation = frames
    registration = None
    if args.screen_registration:
        registration=json.loads(args.screen_registration.read_bytes())
        assert registration['sourceResultSha256']==source_receipt(args.native[0])['receiptSha256']
        assert registration['presentationSha256']==source_digest and registration['camera']==args.camera
        rows=presented_rows(rows,registration)
    keys = args.keys or [0]
    assert keys == sorted(set(keys)) and keys[0]==0 and keys[-1]<n
    starts=[0,*[(a+b+1)//2 for a,b in zip(keys,keys[1:])]]
    source_for=np.repeat(keys,np.diff([*starts,n])).tolist()
    solver = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    solver.setFinestScale(0)
    solver.setVariationalRefinementIterations(4)
    if args.closest_appearance or args.chronological_appearance:
        images = presentation if presentation is not None else [native_image(rows[i]) for i in range(n)]
        source_for,starts = choose_visible_poses(rows,keys,images,grid,scale,solver,args.chronological_appearance)
    elif args.closest_pose:
        source_for,starts = closest_poses(rows,keys)
    references={k:(native_image(rows[k]) if presentation is None else presentation[k]) for k in keys}
    grey_refs={k:cv.cvtColor(value,cv.COLOR_BGR2GRAY) for k,value in references.items()}
    tiles, scores = [], []
    for i in range(n):
        source_frame=source_for[i]
        ref_gray=grey_refs[source_frame]
        if i==source_frame:
            tiles.append(np.zeros((*grid[0].shape,2),np.float32))
            continue
        original = native_image(rows[i]) if presentation is None else presentation[i]
        gray = cv.cvtColor(original,cv.COLOR_BGR2GRAY)
        field=motion_field(solver, ref_gray, gray, rows[source_frame][2],rows[i][2],grid,scale)
        tiles.append(field)
        # Measure the decoded grid on true source frames in high-contrast changing
        # pixels. Static background cannot dominate this score.
        if i in {n//6,n//3,n//2,2*n//3,5*n//6,n-1}:
            yy,xx=np.mgrid[math.ceil(y):math.floor(y+h),math.ceil(x):math.floor(x+w)].astype(np.float32)
            uvx=((xx-x+.5)/w*(GRID[0]-1)).astype(np.float32)
            uvy=((yy-y+.5)/h*(GRID[1]-1)).astype(np.float32)
            native=cv.remap(field,uvx,uvy,cv.INTER_LINEAR)/scale
            actual=gray[yy[0,0].astype(int):int(yy[-1,0])+1,int(xx[0,0]):int(xx[0,-1])+1]
            before=cv.remap(ref_gray,xx,yy,cv.INTER_LINEAR)
            predicted=cv.remap(ref_gray,xx+native[:,:,0],yy+native[:,:,1],cv.INTER_LINEAR)
            error=np.abs(actual.astype(float)-before)
            active=error>=8
            if np.any(active):
                scores.append({"frame":i, "changingPixels":int(active.sum()),
                    "frozenMAE":round(float(error[active].mean()),3),
                    "warpedMAE":round(float(np.abs(actual.astype(float)-predicted)[active].mean()),3)})
    bound=max(float(np.abs(field).max()) for field in tiles)
    precision=max(1/32, math.ceil(32*bound/126)/32)
    height=math.ceil(n/COLUMNS)*GRID[1]
    atlas=np.zeros((height,COLUMNS*GRID[0],3),np.uint8)
    atlas[:,:,:2]=128
    for i,field in enumerate(tiles):
        bx=i%COLUMNS*GRID[0]; by=i//COLUMNS*GRID[1]
        atlas[by:by+GRID[1],bx:bx+GRID[0],:2]=np.clip(np.rint(field/precision)+128,0,255).astype(np.uint8)
    args.out.mkdir(parents=True,exist_ok=True)
    name="-".join([args.move.replace("_","-"),args.performer,args.camera])
    temporary=args.out/(name+".png")
    Image.fromarray(atlas).save(temporary,optimize=True)
    digest=sha(temporary.read_bytes())
    final=temporary.with_name(name+"-"+digest[:12]+".png")
    temporary.replace(final)
    result={"moveId":args.move,"performerSide":args.performer,"camera":args.camera,
       "width":SIZE[0],"height":SIZE[1],"crop":args.crop,"frames":n,"fps":30,
       "motion":{"atlas":"/assets/stance-motion/"+final.name,"gridWidth":GRID[0],
                  "gridHeight":GRID[1],"columns":COLUMNS,"scale":precision},
       "verification":{"atlasSha256":digest,"presentationSha256":source_digest,"nativeFrameHashesSha256":sha("".join(rows[i][1] for i in range(n)).encode("ascii")),
             "maxOffsetPixels":round(bound,3),"nativeFrames":n,"frameErrors":scores,
             "sourceReceipts":[source_receipt(directory) for directory in args.native]}}
    if registration:
        assert set(map(int, registration['surfaces']))==set(keys)
        result["surfaceCorrections"]=registration["surfaces"]
        result["verification"]["screenRegistration"]={k:registration[k] for k in ('cageSha256','photoErrors','presentationSha256')}
    if args.keys:
        result["keys"] = [{"startFrame": start, "sourceFrame": source_for[start]} for start in starts]
    args.report.mkdir(parents=True,exist_ok=True)
    (args.report/(name+".json")).write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print(name,n,digest[:12],precision,"errors",scores,flush=True)


if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("native",nargs="+",type=Path,help="Verified native run directories, later overrides earlier frames")
    p.add_argument("--presentation",type=Path)
    p.add_argument("--screen-registration",type=Path)
    p.add_argument("--closest-appearance",action="store_true",help="Also match visible wrist and foot orientation in a turning gesture")
    p.add_argument("--chronological-appearance",action="store_true",help="Compare adjacent gesture sources against visible pixels and keep their natural order")
    p.add_argument("--closest-pose",action="store_true",help="Choose the closest native body pose for repeated large gestures")
    p.add_argument("--keys",type=int,nargs="+",help="Frame-zero and genuine native key poses used for large gestures")
    p.add_argument("--move",required=True)
    p.add_argument("--performer",choices=["fighter","opponent"],required=True)
    p.add_argument("--camera",choices=["side","front"],required=True)
    p.add_argument("--crop",nargs=4,type=int,required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--report",type=Path,required=True)
    p.add_argument("--threads",type=int,default=2)
    build(p.parse_args())
