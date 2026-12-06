"""Derive clothing light, visible-body masks and registered heads from native passes."""
import argparse
import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image
from stance_wardrobe_geometry import mesh, garment_mask, posed_garment_mask, neutral_skirt, project, trouser_weight
from standing_body_fit import body_fit
from verify_stance_wardrobe_capture import verified_key

SIZE=(1620,1080)
ROLE_NAMES={"lead":"Attacker","other":"Defender"}
FACE_KEYS=["FACIAL_L_Eye","FACIAL_R_Eye","FACIAL_L_Ear","FACIAL_R_Ear","FACIAL_C_NoseBridge",
           "FACIAL_C_NoseTip","FACIAL_C_Forehead","FACIAL_L_CheekOuter","FACIAL_R_CheekOuter",
           "FACIAL_C_LipUpper","FACIAL_C_LipLower","FACIAL_C_Chin3","FACIAL_L_Jawline1","FACIAL_R_Jawline1",
           "neck_01","neck_02","head"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def load_pixels(run,crop,frame,camera):
    report,receipt=verified_key(run,frame,camera)
    report["_checkedWardrobe"]=receipt
    arrays={}
    full_room=None
    for o in report['outputs']:
        if o['frame']!=frame or (len(report['spec']['views'])>1 and o['camera']!=camera):continue
        f=run/Path(o['path']).name
        data=f.read_bytes()
        if sha(data)!=o['sha256']:raise ValueError("Mismatched native pass "+str(f))
        image=cv.imdecode(np.frombuffer(data,np.uint8),cv.IMREAD_COLOR)
        assert image.shape == (report['spec']['height'],report['spec']['width'],3)
        assert image.shape[:2] in ((1440,2560),(1080,1920),(900,1600))
        if o['pass']=='room':full_room=cv.resize(image,(1280,720),interpolation=cv.INTER_AREA)
        x,y,w,h=np.rint(np.asarray(crop)*image.shape[1]/2560).astype(int)
        arrays[o['pass']]=cv.resize(image[y:y+h,x:x+w],SIZE,interpolation=cv.INTER_AREA)
    assert len(arrays) in (12,14) and full_room is not None
    captures=[c for c in report['captures'] if c['frame']==frame and c['camera']==camera]
    state=captures[0]['state']
    assert all(c['state']==state for c in captures), "A source frame changed geometry between passes"
    return report,arrays,state,full_room


def alpha_mask(alpha):
    rgba=np.full((*alpha.shape,4),255,np.uint8);rgba[:,:,3]=alpha
    return rgba


def difference(a,b):
    return np.abs(a.astype(np.int16)-b.astype(np.int16)).max(axis=2).astype(np.uint8)


def blendmask(distance,low,high):
    return np.uint8(np.clip((distance.astype(np.float32)-low)/(high-low),0,1)*255+.5)


def local_coverage(a,b,threshold=10):
    return blendmask(difference(a,b),2,threshold)


def trim(image,threshold=0):
    alpha=image[:,:,3]
    ys,xs=np.where(alpha>threshold)
    if len(xs)==0:return np.zeros((1,1,4),np.uint8),[0,0,1,1]
    x,y=xs.min(),ys.min();w,h=xs.max()-x+1,ys.max()-y+1
    return image[y:y+h,x:x+w],list(map(int,(x,y,w,h)))


def fit_alpha(alpha, fit):
    """Use the same inverse bilinear sample as the browser's fitted body."""
    torso_x,torso_y,torso_w,torso_h = fit["box"]
    boxes = [fit["box"], *(hand["box"] for hand in fit.get("hands", []))]
    left,top = np.min([box[:2] for box in boxes],axis=0)
    right,bottom = np.max([[x+w,y+h] for x,y,w,h in boxes],axis=0)
    width,height = right-left,bottom-top
    if width<=0 or height<=0:
        return alpha
    y,x = np.mgrid[top:bottom,left:right]
    dx = np.zeros_like(x,dtype=float)
    dy = np.zeros_like(y,dtype=float)
    torso = (x>=torso_x)&(x<torso_x+torso_w)&(y>=torso_y)&(y<torso_y+torso_h)
    for cx,cy,rx,ry,ox,oy in fit["points"]:
        influence = np.maximum(0,1-((x-cx)/rx)**2-((y-cy)/ry)**2)**2 * torso
        dx += influence*ox
        dy += influence*oy
    # Identical to addStandingHands in the canvas and neutral plate builder.
    total = np.zeros_like(dx)
    hand_dx,hand_dy = np.zeros_like(dx),np.zeros_like(dy)
    hands=fit.get("hands", [])
    for index,hand in enumerate(hands):
        cx,cy=hand["center"]
        ax,ay=hand["axis"]
        half_x,half_y=hand["half"]
        u,v=x-cx,y-cy
        distance=np.maximum(abs(ax*u+ay*v)-half_x,abs(ax*v-ay*u)-half_y)
        t=np.clip(1-distance/hand["feather"],0,1)
        weight=t*t*(3-2*t)
        if len(hands)==2:
            other=hands[1-index]
            radius=max(4., min(other["half"])*.55)
            away=np.clip(np.hypot(x-other["wrist"][0],y-other["wrist"][1])/radius,0,1)
            weight*=away*away*(3-2*away)
        hand_dx+=(hand["wrist"][0]-x)*weight
        hand_dy+=(hand["wrist"][1]-y)*weight
        total+=weight
    dx+=hand_dx*(1/.92-1)/np.maximum(1,total)
    dy+=hand_dy*(1/.92-1)/np.maximum(1,total)
    sx = np.clip(x-dx,0,alpha.shape[1]-1)
    sy = np.clip(y-dy,0,alpha.shape[0]-1)
    ix,iy = sx.astype(int),sy.astype(int)
    nx,ny = np.minimum(ix+1,alpha.shape[1]-1),np.minimum(iy+1,alpha.shape[0]-1)
    fx,fy = sx-ix,sy-iy
    values = ((1-fx)*alpha[iy,ix]+fx*alpha[iy,nx])*(1-fy) + ((1-fx)*alpha[ny,ix]+fx*alpha[ny,nx])*fy
    output=alpha.copy()
    output[top:top+height,left:left+width] = np.rint(values).astype(np.uint8)
    return output


class Writer:
    def __init__(self,path,prefix):
        self.path=path;self.prefix=prefix;path.mkdir(parents=True,exist_ok=True)
    def image(self,name,pixels,lossless=False):
        mode=cv.COLOR_BGRA2RGBA if pixels.shape[2]==4 else cv.COLOR_BGR2RGB
        image=Image.fromarray(cv.cvtColor(pixels,mode))
        buffer = io.BytesIO()
        image.save(buffer,format="WEBP",lossless=lossless,quality=94,method=5)
        contents = buffer.getvalue()
        digest = sha(contents)
        final = self.path/(self.prefix+"-"+name+"-"+digest[:12]+".webp")
        if not final.is_file() or sha(final.read_bytes())!=digest:
            # A resumed pose capture can finish alongside a verification
            # pass. Publish one complete, content-addressed image atomically.
            with tempfile.NamedTemporaryFile(dir=self.path,delete=False) as pending:
                pending.write(contents)
            os.replace(pending.name,final)
        return "/assets/stance-motion/"+final.name
    def mask(self,name,alpha,fit=None):
        rgba,box=trim(alpha_mask(alpha))
        entry={"url":self.image(name,rgba,True),"box":box}
        if fit is not None:
            # These are stable depth masks. Decode their precomputed fitted
            # shape instead of rerunning a full-body warp while animating.
            fitted=fit_alpha(alpha,fit)
            entry["fitted"]=None if np.array_equal(alpha,fitted) else self.mask(name+"-fitted",fitted)
        return entry


def visible_neck(images, joints, role, front_view=None):
    # The selected neutral face carries its own photographed neck. A differing
    # collar angle can reveal a few pixels below it. Retain the real posed
    # neck below the native jaw as a skin-tintable underlay for that seam.
    skull = np.asarray(joints['head'][:2])
    collar = np.asarray(joints['neck_01'][:2])
    jaw = np.asarray(joints.get('FACIAL_C_Chin3', joints['FACIAL_C_LipLower'])[:2])
    length = np.linalg.norm(collar-skull)
    axis = (collar-skull)/max(1,length)
    cross = np.array([-axis[1],axis[0]])
    y,x = np.ogrid[:SIZE[1],:SIZE[0]]
    ox,oy = x-skull[0],y-skull[1]
    down = ox*axis[0]+oy*axis[1]
    across = np.abs(ox*cross[0]+oy*cross[1])
    region = (down > max(2,(jaw-skull)@axis-3)) & (down < length*1.45) & (across < length*.77)
    if front_view is not None and abs(front_view[1])>.48:
        # A three-quarter rear camera sees skin between the occiput and the
        # collar, even above the projected chin. A face-on view shows only
        # the throat beneath that person's jaw. Both come from the actual
        # visible target neck and take the selected actor's skin tint.
        rear = front_view[1]<0
        threshold = length*.025 if rear else max(1,(jaw-skull)@axis-5)
        radius = length*(1.20 if rear else .99)
        region |= (down>threshold) & (down<1.6*length) & (across<radius)

    original = images['original']
    blue,green,red = original.astype(np.int16).transpose(2,0,1)
    skin = (red>50) & (red>green+7) & (green>blue+2)
    covered = np.minimum(local_coverage(images[role+'-head'],images['room'],16),
                         local_coverage(original,images['headless'],16))
    return np.uint8((region & skin)*covered)



def nape_exterior(joints, head_only, limbs, front_view=None):
    # The rear neck can meet the neutral and posed collars at different angles.
    # Trim transferred skin only along the back of the lower neck, where the
    # native target head exposure proves there is no neck. Its groom can still
    # hang over this gap, with foreground sleeves and hands taking priority.
    skull = np.asarray(joints['head'][:2])
    collar = np.asarray(joints['neck_01'][:2])
    nose = np.asarray(joints['FACIAL_C_NoseTip'][:2])
    length = max(1, np.linalg.norm(collar-skull))
    down = (collar-skull)/length
    back = np.array([-down[1],down[0]])
    if back @ (nose-skull) > 0:
        back = -back
    y,x = np.ogrid[:head_only.shape[0],:head_only.shape[1]]
    ox,oy = (x-skull[0])/length,(y-skull[1])/length
    t = ox*down[0]+oy*down[1]
    rear = ox*back[0]+oy*back[1]
    profile = min(1,abs(back@(nose-skull))/length)
    # Fore/aft projection is ambiguous in a frontal view. There the true
    # neck can be trimmed to either side, strictly below the genuine chin.
    jaw = np.asarray(joints.get('FACIAL_C_Chin3',joints['FACIAL_C_LipLower'])[:2])
    below_jaw = np.clip((t-(jaw-skull)@down/length-.08)*6,0,1)
    behind_ear = np.clip((rear+.06)*5,0,1)*np.clip((t-.20)*5,0,1)
    weight = np.maximum(below_jaw, profile*behind_ear)
    if front_view is not None and front_view[1]<-.42:
        # A neck transferred from a lower guard can project over the black
        # gap behind an upright collar. The rear camera can positively
        # identify that space below the ear in the isolated native head.
        rear_occiput=np.clip((rear-.04)*7,0,1)*np.clip((t+.16)*6,0,1)
        weight=np.maximum(weight,rear_occiput)

    window = (t<1.85)&(t>0)&(np.abs(rear)<1.26)
    native = cv.dilate(head_only,np.ones((3,3),np.uint8))
    return np.uint8(np.minimum(255-native,255-limbs)*weight*window+.5)


def rear_neck_bridge(images, joints, role):
    """Read the visible nape and its lighting below a three-quarter rear view."""
    from scipy import ndimage
    skull = np.asarray(joints['head'][:2])
    neck = np.asarray(joints['neck_01'][:2])
    nose = np.asarray(joints['FACIAL_C_NoseTip'][:2])
    length = max(1,np.linalg.norm(neck-skull))
    down = (neck-skull)/length
    back = np.array([-down[1],down[0]])
    if back@(nose-skull)>0:
        back=-back
    left,top = np.maximum(0,(neck-[2.4*length,2.1*length]).astype(int))
    right,bottom = np.minimum(SIZE,(neck+[2.4*length,1.5*length]).astype(int))
    box=np.s_[top:bottom,left:right]
    y,x=np.mgrid[top:bottom,left:right]
    ox,oy=(x-skull[0])/length,(y-skull[1])/length
    t=ox*down[0]+oy*down[1]
    rear=ox*back[0]+oy*back[1]
    region=(t>-.4)&(t<1.8)&(np.abs(rear)<1.38)
    original=images['original'][box]
    b,g,r=original.astype(np.int16).transpose(2,0,1)
    seen=np.minimum(local_coverage(images[role+'-head'][box],images['room'][box],12),
                    local_coverage(original,images['headless'][box],14))
    healthy=(r>55)&(r>g+6)&(g>b+1)&(seen>200)&region
    if not healthy.any():
        return None
    # Exclude the old short groom and its deepest shadow before extending
    # the photographed neck's diffuse light towards the new hairline.
    healthy &= (r>=max(75,np.percentile(r[healthy],78)*.77))&(t>.23)
    seed=cv.erode(healthy.astype(np.uint8),np.ones((3,3),np.uint8)).astype(np.float32)
    if not seed.any():
        return None
    distance, nearest=ndimage.distance_transform_edt(seed==0,return_indices=True)
    confidence=cv.GaussianBlur(seed,(0,0),8)
    smooth=cv.GaussianBlur(original.astype(np.float32)*seed[:,:,None],(0,0),8)/np.maximum(confidence[:,:,None],1e-5)
    light=np.where((confidence>.015)[:,:,None],smooth,smooth[nearest[0],nearest[1]])
    light+=np.clip(original.astype(np.float32)-light,-4,4)*.42
    native_skin=(r>48)&(r>g+5)&(g>b+1)
    # The stock haircut can shade the upper nape. Only extend bare skin
    # upward from a confirmed neck sample; a small cast shadow on the jacket
    # below the neck must stay fabric.
    upward=(y<=top+nearest[0]+3)&(t<.85)&(r>18)
    use=(region&(distance<24)&(native_skin|upward))*seen.astype(np.float32)/255
    profile=np.clip((t+.30)*3,0,1)*np.clip((rear+.38)*2,0,1)
    lower=np.clip((t-.16)*2.45,0,1)*np.clip((rear+.72)*3,0,1)
    influence=np.maximum(profile,lower)*(t<1.65)*(np.abs(rear)<1.38)
    ear_y=.5*(joints['FACIAL_L_Ear'][1]+joints['FACIAL_R_Ear'][1])
    nape=np.clip((y-ear_y-length*.04)/(length*.24),0,1)*np.clip((rear+.02)*4,0,1)
    strength=use*influence
    trim=np.maximum(strength,(255-seen)/255*np.maximum(nape,influence))
    # Keep a full native skin underlay through the feather. Blending the
    # donor neck above a partially transparent underlay would let the black
    # headless studio show through both and create a dark diagonal seam.
    underlay=use*(influence>.001)
    return box, np.uint8(light+.5), np.uint8(underlay*255+.5), np.uint8(trim*255+.5)


def head_affine(source,target):
    # Shared MetaHuman facial joints retain genuine camera perspective/size.
    # Both ears and paired eyes stabilize the rear view.
    common=[k for k in FACE_KEYS if k in source and k in target]
    assert "head" in common and len(common)>=8
    a=np.array([source[n][:2] for n in common]); b=np.array([target[n][:2] for n in common])
    # A weak similarity regularizer avoids overfitting projected points that
    # lie almost on a line in strict profile.
    ca=a.mean(0);cb=b.mean(0)
    u,sv,v=np.linalg.svd((a-ca).T@(b-cb))
    rot=u@v
    if np.linalg.det(rot)<0:
        u[:,-1]*=-1; rot=u@v
    scale=np.sum((b-cb)*((a-ca)@rot))/np.sum((a-ca)**2)
    pseudo=ca+np.array([[50,0],[-50,0],[0,50],[0,-50]])
    aug_a=np.concatenate((a,pseudo)); aug_b=np.concatenate((b,((pseudo-ca)@rot)*scale+cb))
    design=np.c_[aug_a,np.ones(len(aug_a))]
    weights=np.r_[np.ones(len(a)),[.3]*4]
    affine=np.linalg.lstsq(design*weights[:,None], aug_b*weights[:,None],rcond=None)[0]
    fit=np.c_[a,np.ones(len(a))]@affine
    return [round(float(i),6) for i in affine.ravel()],round(float(np.linalg.norm(fit-b,axis=1).mean()),3)


def head_view_direction(role, camera):
    facial = role['faceLandmarksWorldCm']
    ears = [np.asarray(facial['FACIAL_'+side+'_Ear']) for side in ('L','R')]
    lateral = ears[1] - ears[0]
    lateral /= np.linalg.norm(lateral)
    base = np.mean(ears,axis=0)
    forward = np.asarray(facial['FACIAL_C_NoseTip']) - base
    forward -= lateral * (forward @ lateral)
    forward /= np.linalg.norm(forward)
    up = np.cross(lateral, forward)
    if up[2] < 0:
        up = -up
    toward = np.asarray(camera['position']) - base
    toward /= np.linalg.norm(toward)
    return [float(toward @ axis) for axis in (lateral, forward, up)]


def choose_head_source(references, role, camera, target_joints, target_view):
    # A camera facing the front of one fighter sees the back of the other.
    # Use each donor's genuine shot from that angle before fitting it to the
    # requested pose. Retain the normal role/camera where two fits agree.
    candidates = []
    for view, actors in references.items():
        for source_role, source in actors.items():
            dot = np.clip(np.dot(target_view,source['viewDirection']), -1, 1)
            angle = float(np.degrees(np.arccos(dot)))
            affine, error = head_affine(source['joints'],target_joints)
            score = angle + .8*error + (2 if source_role != role else 0) + (2 if view != camera else 0)
            candidates.append((score,view,source_role,affine,error,angle))
    _, view, source_role, affine, error, angle = min(candidates,key=lambda candidate:candidate[0])
    return {'camera':view,'role':source_role,'affine':affine,'registrationError':error,
            'cameraAngleError':round(angle,2)},references[view][source_role]


def registered(state,camera,fov,crop):
    projected={}
    for role,long in ROLE_NAMES.items():
        row=state['roles'][long]
        head=np.asarray(row['worldJoints']['head'])
        face={key:point for key,point in row['faceLandmarksWorldCm'].items()
              if np.linalg.norm(np.asarray(point)-head)<30}
        values={**row['worldJoints'],**row.get('handLandmarksWorldCm',{}),**face}
        screen,depth=project(list(values.values()),camera,fov,crop,SIZE)
        projected[role]={k:[*screen[i],depth[i]] for i,k in enumerate(values)}
    return projected


def main(args):
    info,images,state,fullroom=load_pixels(args.native,args.crop,args.frame,args.camera)
    camera=info['spec']['cameras'][args.camera]
    fov=info['spec']['cameraFov']
    geometry_file=args.native/("bones-"+args.camera+"-"+str(args.frame)+".json")
    if not geometry_file.exists():
        geometry_file=args.native/("bones-"+args.camera+".json")
    bones=json.loads(geometry_file.read_bytes())
    garments={'lead':mesh(args.mesh,args.fit)}
    garments['other']=mesh(args.other_mesh,args.other_fit) if args.other_mesh else garments['lead']
    reg=registered(state,camera,fov,args.crop)
    base=images['headless'].copy(); room=images['room']
    own={}
    for role in ROLE_NAMES:
        error=difference(images['original'],images[role+'-isolated'])
        isolated=local_coverage(images[role+'-isolated'],room)
        own[role]=np.minimum(isolated,255-blendmask(error,4,20))
    skin=local_coverage(base,images['no-bodies'],24)
    # The native skin pass also changes shadows. Keep lit skin's channel
    # ordering and clips to the true body to exclude cast shadows and fabric.
    blue,green,red=base[:,:,0].astype(int),base[:,:,1].astype(int),base[:,:,2].astype(int)
    skin[(red<green+7)|(green<blue+2)|(red<40)]=0
    skin=cv.medianBlur(skin,3)
    body_mesh=mesh(args.body)
    body_geometry={r:garment_mask(body_mesh,bones[n],camera,fov,args.crop,SIZE)>0 for r,n in ROLE_NAMES.items()}
    support=np.maximum(body_geometry['lead'],body_geometry['other']).astype(np.uint8)
    # Project the actual body mesh as well: a toe can cast a warm floor shadow
    # with nearly the same RGB as itself, but the shadow is outside the mesh.
    skin*=cv.dilate(support,np.ones((3,3),np.uint8))
    directions = {role:head_view_direction(state['roles'][native],camera) for role,native in ROLE_NAMES.items()}
    neck_coverage = np.zeros_like(skin)
    neck_light = images["original"].copy()
    neck_barriers = {}
    neck_ownership = {}
    neck_tones = {}
    face_evidence = None
    physical_neck = not args.registration_only and args.camera=="side"
    if physical_neck and not (args.face_mesh and args.face_geometry):
        raise ValueError("Side wardrobe registration requires the matching face mesh and native face-bone readback")
    if physical_neck:
        from stance_neck_geometry import load_face, recover
        assert args.face_mesh is not None
        face = load_face(args.face_mesh)
        blockers = np.minimum.reduce([
            garment_mask(asset,bones[native],camera,fov,args.crop,SIZE,return_depth=True)[1].min(axis=0)
            for role,native in ROLE_NAMES.items() for asset in (garments[role],body_mesh)
        ])
        source_report = json.loads((args.face_geometry/'report.json').read_bytes())
        pose = next(row for row in source_report['captures'] if row['frame']==args.frame and row['camera']==args.camera)
        for key in ROLE_NAMES.values():
            assert pose['state']['roles'][key]['allBonesSha256']==state['roles'][key]['allBonesSha256']
            assert pose['state']['roles'][key]['meshes']['face']==state['roles'][key]['meshes']['face']==face[2]
        face_path = args.face_geometry/f'face-bones-{args.camera}-{args.frame}.json'
        face_bones = json.loads(face_path.read_bytes())
        face_evidence = {'meshSha256':sha(args.face_mesh.read_bytes()),'poseSha256':sha(face_path.read_bytes()),
                         'nativeReportSha256':sha((args.face_geometry/'report.json').read_bytes())}
    if not args.registration_only:
        for role in ROLE_NAMES:
            view = directions[role]
            if physical_neck:
                bridge=recover(face,face_bones[ROLE_NAMES[role]],camera,fov,args.crop,SIZE,images,role,blockers)
                if bridge:
                    box,light,coverage,barrier,tone,available=bridge
                    neck_tones[role]=(tone,available)
                    neck_light[box]=np.where((coverage>0)[:,:,None],light,neck_light[box])
                    neck_coverage[box]=np.maximum(neck_coverage[box],coverage)
                    neck_ownership[role]=(box,coverage)
                    neck_barriers[role]=(box,barrier)
                continue
            neck_coverage = np.maximum(neck_coverage,visible_neck(images,reg[role],role,view))
            # The nominally side greeting turns through a rear three-quarter
            # view. Select the neck exposure from the actual actor orientation.
            bridge = None
            if view[1]<-.42:
                bridge = rear_neck_bridge(images,reg[role],role)
            if bridge:
                box,light,coverage,barrier=bridge
                neck_light[box]=np.where((coverage>0)[:,:,None],light,neck_light[box])
                neck_coverage[box]=np.maximum(neck_coverage[box],coverage)
                neck_barriers[role]=(box,barrier)
        weight = neck_coverage.astype(np.float32)[:,:,None]/255
        base = np.rint(base*(1-weight)+neck_light*weight).astype(np.uint8)
        skin = np.maximum(skin,neck_coverage)
    fits={}
    for role,native in ROLE_NAMES.items():
        row=state['roles'][native]
        world={k.lower():np.asarray(v[:3]) for k,v in bones[native].items()}
        arm_axis=world['upperarm_r']-world['upperarm_l']
        forward=np.cross(arm_axis,[0,0,1])
        nose=np.asarray(row['faceLandmarksWorldCm']['FACIAL_C_NoseTip'])
        skull=world['head']
        if (nose-skull)@forward<0:forward=-forward
        forward/=np.linalg.norm(forward)
        eye=np.asarray(camera['position'])-world['spine_01']
        eye/=np.linalg.norm(eye)
        orientation=float(forward@eye)
        direction,_=project([skull,nose],camera,fov,args.crop,SIZE)
        facing=1 if direction[1,0]>=direction[0,0] else -1
        fits[role] = (body_fit(role,args.camera,reg[role]) if args.registration_only else
                      body_fit(role,args.camera,reg[role],facing=facing,frontness=abs(orientation),back=orientation<0))
    neutral_data={}
    for role in ROLE_NAMES:
        neutral_data[role]={"joints":reg[role],
                            "viewDirection":directions[role]}
        # The source camera supplies each selected person's actual skin colour.
        # A target pose can hide both wrists behind the other fighter.
        if not args.registration_only:
            continue
        hand=np.asarray([reg[role]["hand_l"][:2],reg[role]["hand_r"][:2]])
        mask=cv.erode(np.minimum(skin,own[role]),np.ones((5,5),np.uint8))
        yy,xx=np.where(mask>180)
        points=np.stack([xx,yy],axis=1)
        dist=np.linalg.norm(points[:,None]-hand[None,:],axis=2).min(1)
        allowed=np.where(dist<52)[0]
        assert len(allowed)>8,"Insufficient visible skin near the projected wrists"
        take=allowed[np.linspace(0,len(allowed)-1,21).astype(int)]
        samples=points[take]
        color=np.mean([base[y-1:y+2,x-1:x+2,::-1].mean(axis=(0,1)) for x,y in samples],axis=0)
        neutral_data[role].update(sample=samples.tolist(),color=np.round(color,3).tolist())
    args.report.mkdir(parents=True,exist_ok=True)
    tag=args.id+"-"+args.camera+("-f"+str(args.frame) if args.frame else "")
    (args.report/(tag+"-register.json")).write_text(json.dumps(neutral_data,separators=(",",":")),encoding="utf-8")
    geometry_pass = garment_mask if args.registration_only else posed_garment_mask
    fabric = {role:geometry_pass(garments[role],bones[native],camera,fov,args.crop,SIZE) for role,native in ROLE_NAMES.items()}
    if args.registration_only:
        fabric = {role:neutral_skirt(cloth,args.camera,role) for role,cloth in fabric.items()}
    pants_masks={role:trouser_weight(cloth) for role,cloth in fabric.items()}
    # Use the actual projected garment silhouette even when a black jacket and
    # the black studio wall have identical pixels. Visible native skin follows
    # the dedicated no-body exposure. This excludes floor and contact shadows.
    clothes=np.maximum(fabric['lead']>0,fabric['other']>0).astype(np.uint8)*255
    inside=cv.erode(clothes,np.ones((3,3),np.uint8))
    edge=cv.dilate(clothes,np.ones((3,3),np.uint8))
    opaque=np.maximum(inside,np.minimum(edge,local_coverage(base,room,9)))
    body_alpha=np.maximum(opaque,skin)
    back_to_front=sorted(ROLE_NAMES,key=lambda r:-reg[r]['head'][2])
    far,near=back_to_front
    near_mask=(fabric[near]>0)|(own[near]>120)
    far_mask=(fabric[far]>0)|(own[far]>120)
    # Exact native pixel comparison resolves overlapping limbs. When the two
    # black jackets are indistinguishable, the nearer camera depth wins.
    near_error=difference(images['original'],images[near+'-isolated']).astype(int)
    far_error=difference(images['original'],images[far+'-isolated']).astype(int)
    assignment=(near_mask & (~far_mask | (near_error<=far_error+2))).astype(np.float32)
    assignment=cv.GaussianBlur(assignment,(0,0),.45)
    role_alpha={near:np.uint8(body_alpha*assignment+.5)}
    role_alpha[far]=body_alpha-role_alpha[near]
    if args.neutral_masks:
        args.neutral_masks.mkdir(parents=True,exist_ok=True)
        for role in ROLE_NAMES:
            Image.fromarray(pants_masks[role]).save(args.neutral_masks/(args.camera+'-'+role+'-pants.png'))
        outdir=args.out/'room'
        outdir.mkdir(parents=True,exist_ok=True)
        Image.fromarray(alpha_mask(body_alpha)).save(args.neutral_masks/(args.camera+'-body.webp'),lossless=True,method=6)
        for role,coverage in role_alpha.items():
            Image.fromarray(alpha_mask(coverage)).save(outdir/(args.camera+'-'+role+'-body.webp'),lossless=True,method=6)
    inputs = {o['pass']:o['sha256'] for o in info['outputs'] if o['frame']==args.frame and o['camera']==args.camera}
    geometry = {r:state['roles'][name]['allBonesSha256'] for r,name in ROLE_NAMES.items()}
    receipt = {'sequence':info['spec']['sequence'],'frame':args.frame,'camera':args.camera,
               **info['_checkedWardrobe'],
               'capturePixels':[info['spec']['width'],info['spec']['height']],
               'outfits':info['spec']['outfitMeshes'],'cameraRig':camera,'horizontalFov':fov,
               'skinnedBonesSha256':sha(geometry_file.read_bytes()),'rolePoseHashes':geometry,'passes':inputs}
    if not args.registration_only:
        receipt['nativeNapeEnvelope']=True
        if args.camera=='front':
            receipt['nativeFrontNeck']=2
        if args.camera=='side':
            receipt['nativeSideNeck']=5
        if face_evidence:
            receipt['nativeFacialGeometry']=face_evidence
    (args.report/(tag+'-source.json')).write_text(json.dumps(receipt,separators=(",",":")),encoding='utf-8')
    (args.report/(tag+'-bodyfits.json')).write_text(json.dumps(fits,separators=(",",":")),encoding='utf-8')
    if args.registration_only:return
    references = {}
    for view in ('side','front'):
        path = args.neutral_registration.with_name('reference-'+view+'-register.json')
        references[view] = json.loads(path.read_bytes())
    writer=Writer(args.out,tag)
    out={"base":writer.image("body",base),"layers":{},"headSlots":{},"bodyRoles":{},
         "backToFront":back_to_front,"bodyFits":fits}
    # Keep the genuine floor shadow beyond the silhouettes when a fitted
    # shoulder or sleeve reveals part of the rear or side of the stage.
    cover=cv.dilate(body_alpha,np.ones((5,5),np.uint8)).astype(np.float32)[:,:,None]/255
    clean_set=np.uint8(np.clip(room*cover+base*(1-cover),0,255)+.49)
    if not args.transparent:
        out['bodyBackdrop']=writer.image('set',clean_set)
    scene=writer.image("room",fullroom)
    # For a transparent (indoor) gesture key, hold the full native body alpha;
    # the selected head and hair will be added separately in the browser.
    if args.transparent:
        out['subjectMatte']=writer.image("body-alpha",alpha_mask(body_alpha),True)
    for role,native in ROLE_NAMES.items():
        out['bodyRoles'][role]=writer.mask(role+'-body',role_alpha[role])
        cloth=fabric[role]
        hit=cloth>0
        pants=pants_masks[role].astype(np.float32)/255
        for field,pass_name,weight in (("Jacket","-gi",1-pants),("Pants","-gi",pants),("Belt","-belt",np.ones_like(pants))):
            delta=np.maximum(images[role+pass_name].astype(np.int16)-images['headless'],0)
            delta=delta*(1-neck_coverage.astype(np.float32)[:,:,None]/255)
            gate=cv.dilate(np.uint8(np.min(delta,axis=2)>10),np.ones((5,5),np.uint8))
            if field!="Belt":
                gate=gate*(cv.dilate(hit.astype(np.uint8),np.ones((13,13),np.uint8)))
            layer=np.uint8(np.clip(delta*(gate*weight)[:,:,None],0,255)+.49)
            out['layers'][role+field]=writer.image(role+"-"+field.lower(),layer)
        slot, source = choose_head_source(references,role,args.camera,reg[role],neutral_data[role]['viewDirection'])
        # What the native head-alone exposure shows through this pixel, but the
        # complete costume occludes, belongs in front of the transferred face.
        ideal=local_coverage(images[role+'-head'],room)
        visible=local_coverage(images['original'],images['headless'],16)
        occluding=np.minimum(ideal,255-visible)
        # Extend genuine nearby hand/sleeve silhouettes to the target head's
        # outer envelope when a new hairstyle reaches beyond its stock scalp.
        center=np.asarray(reg[role]['head'][:2])
        reach=np.zeros_like(occluding)
        for actor in ROLE_NAMES:
            for side in ('l','r'):
                wrist = reg[actor]['hand_'+side]
                hand = np.asarray(wrist[:2])
                elbow = np.asarray(reg[actor]['lowerarm_'+side][:2])
                if np.linalg.norm(center-hand)<145 and wrist[2]<reg[role]['head'][2]+3:
                    cv.line(reach,tuple(hand.astype(int)),tuple(elbow.astype(int)),255,70)
                    cv.circle(reach,tuple(hand.astype(int)),45,255,-1)
        limb = np.minimum(reach,local_coverage(base,room,12))
        # Inside the true native head, the visibility differential takes
        # precedence over a forearm that may pass behind a cheek.
        extension = np.minimum(limb,255-ideal)
        occluding = np.maximum(occluding,extension)
        # A long groom lies over the wearer's collar, but behind a crossing
        # hand or forearm. Limit this exception to the native neck aperture;
        # garments belonging to a foreground partner still occlude the hair.
        collar = np.minimum.reduce([ideal, 255-visible, role_alpha[role], 255-limb])
        xx, yy = np.meshgrid(np.arange(SIZE[0]), np.arange(SIZE[1]))
        neck = np.asarray(reg[role]["neck_01"][:2])
        skull = np.asarray(reg[role]["head"][:2])
        radius = max(24, np.linalg.norm(neck-skull)*2.2)
        collar *= ((xx-neck[0])**2+(yy-neck[1])**2 <= radius**2)
        nape = nape_exterior(reg[role], ideal, limb, directions[role])
        if role in neck_barriers:
            box,barrier=neck_barriers[role]
            nape[box]=np.maximum(nape[box],np.minimum(barrier,255-limb[box]))
        collar = np.maximum(collar,nape)
        foreground = {actor:np.minimum(occluding,role_alpha[actor]) for actor in ROLE_NAMES}
        foreground[role] = np.maximum(foreground[role],nape)
        tone = np.minimum(skin,own[role])
        if role in neck_ownership:
            box,coverage=neck_ownership[role]
            tone[box]=np.maximum(tone[box],coverage)
        skin_layer=writer.mask(role+"-skin",tone)
        if role in neck_tones:
            box,coverage=neck_ownership[role]
            tone,available=neck_tones[role]
            _,local_box=trim(alpha_mask(np.maximum(coverage,available)))
            x,y,width,height=local_box
            encoded=np.dstack((tone,available,coverage))[y:y+height,x:x+width]
            direction=np.array(reg[role]["neck_01"][:2])-np.array(reg[role]["head"][:2])
            neck_length=max(1,np.linalg.norm(direction))
            slot["neck"]={"url":writer.image(role+"-neck-light",encoded,True),
                          "box":[int(box[1].start)+x,int(box[0].start)+y,width,height],
                          "down":np.round(direction/neck_length,5).tolist(),
                          "join":int(np.clip(neck_length*.45,12,27))}


        out["headSlots"][role]={**slot,
                "collar":writer.mask(role+"-hair-over-collar",collar,fits[role]),
                "foreground":{actor:writer.mask(role+"-behind-"+actor,foreground[actor],fits[actor])
                              for actor in ROLE_NAMES},
                "skin":{**skin_layer,"sample":source["sample"],"reference":source["color"]}}
    (args.report/(tag+"-wardrobe.json")).write_text(json.dumps({"wardrobe":out,"background":scene},indent=2)+"\n")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("native",type=Path)
    p.add_argument("--id",required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--report",type=Path,required=True)
    p.add_argument("--mesh",type=Path,required=True)
    p.add_argument("--body",type=Path,required=True)
    p.add_argument("--face-geometry",type=Path)
    p.add_argument("--face-mesh",type=Path)
    p.add_argument("--fit",type=Path,required=True)
    p.add_argument("--other-mesh",type=Path)
    p.add_argument("--other-fit",type=Path)
    p.add_argument("--neutral-masks",type=Path)
    p.add_argument("--camera",choices=["side","front"],required=True)
    p.add_argument("--crop",nargs=4,type=int,required=True)
    p.add_argument("--frame",type=int,default=0)
    p.add_argument("--neutral-registration",type=Path)
    p.add_argument("--registration-only",action="store_true")
    p.add_argument("--transparent",action="store_true")
    main(p.parse_args())
