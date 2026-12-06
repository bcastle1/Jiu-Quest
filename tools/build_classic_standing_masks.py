"""Build Classic standing masks from the registered bald Unreal rest plates.

Each camera's calibration describes the source crop, relative body/head masks,
facial anchors, hair fit and visible features. All published boxes and points
are in the 1620 x 1080 standing canvas. Native PNG paths stay in the capture
workspace. The report pins their digests and the actual output bytes.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
SIZE = (1620, 1080)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_front_boy(public):
    # The original front-facing masculine Classic face is part of the
    # side-control painting. Keep its eyes, nose and mouth on a transparent
    # crop so the 2.3 MB scene isn't fetched for a 128-pixel sprite.
    source = Image.open(public / 'assets/arena/base/side-control.png').convert('RGBA')
    sprite = source.crop((736, 30, 864, 169))
    contour = [(63,-2),(80,0),(99,8),(111,26),(115,44),(115,70),(121,68),(126,74),
               (125,94),(119,105),(114,108),(109,107),(105,118),(92,127),(77,133),
               (63,136),(46,132),(25,122),(18,109),(12,108),(4,99),(1,86),(2,73),
               (7,68),(12,70),(11,49),(13,33),(21,17),(35,6),(49,0)]
    mask = Image.new('L', (512, 556))
    ImageDraw.Draw(mask).polygon([(4*x,4*y) for x,y in contour], fill=255)
    sprite.putalpha(mask.resize(sprite.size, Image.Resampling.LANCZOS))
    sprite.save(public / 'assets/arena/hair/front-boy.webp', lossless=True, method=6)


def pose_layout(view, role, points, mask, body_points):
    import cv2
    p = {key: np.asarray(v[:2], dtype=float) for key, v in points.items()}
    ear_side = min(('L','R'), key=lambda s: body_points['FACIAL_'+s+'_Ear'][2])
    ear = p['FACIAL_'+ear_side+'_Ear']
    eye = p['FACIAL_'+ear_side+'_Eye']
    eyes = np.array(sorted([p['FACIAL_L_Eye'],p['FACIAL_R_Eye']],key=lambda pt: pt[0]))
    pupils = np.array(sorted([p['FACIAL_L_Pupil'],p['FACIAL_R_Pupil']],key=lambda pt: pt[0]))
    lip = p['FACIAL_C_LipLower']
    nose = p['FACIAL_C_NoseTip']
    facing = 1 if nose[0] > ear[0] else -1
    ys, xs = np.where(mask>180)
    top = int(ys.min())
    depth = max(float(np.mean(eyes[:,1]))-top, 45)
    widths, centers = [], []
    for y in range(round(top+.28*depth), round(top+.72*depth)):
        hits = np.flatnonzero(mask[y] > 160)
        if len(hits)>5:
            widths.append(hits[-1]-hits[0]+1)
            centers.append((hits[-1]+hits[0])/2)
    width = float(np.median(widths))
    if not 35 < width < 240:
        raise ValueError(f'Unregistered bald scalp in {view}/{role}: {width}')
    crown = np.array([np.median(centers),top])
    if not (.08*width < lip[1]-eyes[:,1].mean() < width):
        raise ValueError(f'Unregistered lower lip in {view}/{role}')
    below_mouth = lip+.46*(lip-eyes.mean(axis=0))
    view_kind = 'profile' if view=='side' else ('rear' if role=='lead' else 'front')
    if view_kind=='profile':
        angle = np.arctan2(*(eye-ear)[::-1])-np.arctan2(29,227*facing)
        target = [ear,p['FACIAL_'+ear_side+'_Pupil'],lip]
        original = [ear+.20*(p['FACIAL_C_Forehead']-ear),p['FACIAL_C_Forehead'],
                    nose+np.array([facing*width*.22,-width*.33]),
                    nose+np.array([facing*width*.24,width*.55]),below_mouth,
                    .56*below_mouth+.44*ear,ear]
    else:
        facing = 1
        angle = np.arctan2(*(eyes[1]-eyes[0])[::-1])
        target = [*pupils,lip]
        original = [crown+[-width*.45,depth*.33],crown+[width*.45,depth*.33],
                    crown+[width*.55,depth*1.4],below_mouth+[width*.30,0],below_mouth+[0,6],
                    below_mouth+[-width*.30,0],crown+[-width*.55,depth*1.4]]
    if view_kind=='rear':
        feature_mask = mask.copy()
    else:
        clip = np.zeros_like(mask)
        cv2.fillConvexPoly(clip,cv2.convexHull(np.asarray(original).round().astype(np.int32)),255)
        clip = cv2.GaussianBlur(clip,(0,0),max(2,width*.042))
        feature_mask = np.minimum(mask,clip)
    # In the photographed profile the source crown-to-ear line can be
    # diagonal. Register the actual center/cap scale on the rotated head.
    hair_height = np.clip((ear[1]-top)/(width*.78),.69,1.25)
    if view_kind!='profile':
        hair_height = np.clip(depth/(width*.61),.75,1.35)
    spec = {'view':view_kind,'facing':facing,'angle':round(float(angle),5),
            'skullWidth':round(width,2),'crown':np.round(crown,2).tolist(),
            'hairHeight':round(float(hair_height),4),'facePoints':np.round(target,2).tolist()}
    if view_kind=='rear':
        nape = np.array([np.mean(eyes[:,0]), .74*max(ys)+.26*ear[1]])
        spec['rear']=[*np.round(crown,2),round(width,2),round(float(nape[1]-top),2),round(float(p['neck_02'][0]),2)]
    return spec, feature_mask


def skin_light(rgb, head, fit, points):
    """Keep the native lighting while clearing the replaced eyes and lip inks."""
    import cv2
    shade=rgb[:,:,0]*.80+rgb[:,:,1]*.15+rgb[:,:,2]*.05
    if fit['view']=='rear':
        return shade
    width=fit['skullWidth']
    keep=np.float32(head)/255
    marks=np.zeros_like(head)
    for side in ('L','R'):
        center=np.mean([points['FACIAL_'+side+'_Pupil'],points['FACIAL_'+side+'_Eye']],axis=0)
        center[1]-=width*.04
        cv2.ellipse(marks,tuple(np.rint(center).astype(int)),(round(width*.19),round(width*.14)),0,0,360,255,-1)
    lips=np.mean([points['FACIAL_C_LipUpper'],points['FACIAL_C_LipLower']],axis=0)
    cv2.ellipse(marks,tuple(np.rint(lips).astype(int)),(round(width*.19),round(width*.075)),0,0,360,255,-1)
    selected=cv2.GaussianBlur(np.float32(marks)/255,(0,0),width*.025)*keep
    source=keep*(1-selected)
    normal=cv2.GaussianBlur(source,(0,0),width*.16)
    lit=cv2.GaussianBlur(np.float32(shade)*source,(0,0),width*.16)/np.maximum(normal,.001)
    return shade*(1-selected)+lit*selected


def shoulder_cloth(spec, folder, role, shape):
    """Collect measured recovered Standard fabric, keeping the actual exposed neck."""
    cloth = np.zeros(shape,np.uint8)
    files = {}
    for key in ('collarCloth','legacyCollars'):
        if key not in spec:
            continue
        path = folder/spec[key]
        measured = json.loads(path.read_bytes())[role]
        if key == 'collarCloth':
            if not measured['pixels']:
                continue
            bitmap = measured['base']
            box = measured['box']
        else:
            bitmap = measured.get('original')
            if not bitmap:
                continue
            box = bitmap['box']
        filename = path.parent/bitmap['file']
        if digest(filename) != bitmap['sha256']:
            raise ValueError(f'Changed native shoulder coverage: {filename}')
        x,y,w,h = box
        with Image.open(filename) as source:
            alpha = np.asarray(source.getchannel('A') if key=='collarCloth' else source.convert('L'))
        if alpha.shape != (h,w):
            raise ValueError(f'Inconsistent native shoulder bounds: {filename}')
        cloth[y:y+h,x:x+w] = np.maximum(cloth[y:y+h,x:x+w],alpha)
        files[key] = bitmap['sha256']
    return cloth, files


def native_camera(spec, folder, camera, sequence, public):
    import cv2
    from build_stance_wardrobe import blendmask, difference, load_pixels, local_coverage, registered
    from build_standing_head_cutouts import skin_silhouette
    from standing_capture_geometry import ACTORS, SCENE_CROP, landmarks, read_canvas, source_shot, validate_camera

    wardrobe, bald = (folder/spec[key] for key in ('wardrobe','bald'))
    crop = SCENE_CROP[camera]
    info, images, pose, _ = load_pixels(wardrobe,crop,0,camera)
    records = [json.loads((bald/name).read_bytes()) for name in ['job-result.json','report.json']]
    if not records[0]['ok'] or records[1]['status']!='complete':
        raise ValueError('The native bald capture is incomplete')
    for report in [info, records[1]]:
        validate_camera(report,camera,sequence)
    file, bald_hash, bald_state = source_shot(bald,*records,camera,'original__shaved__black__none')
    bare = read_canvas(file,bald_hash,camera)
    common = folder/spec['common']
    common_records = [json.loads((common/name).read_bytes()) for name in ('job-result.json','report.json')]
    validate_camera(common_records[1],camera,sequence)
    def common_image(name):
        file, signature, _ = source_shot(common,*common_records,camera,name)
        return read_canvas(file,signature,camera), signature
    common_black, black_hash = common_image('ref__base')
    poses = registered(pose,info['spec']['cameras'][camera],info['spec']['cameraFov'],crop)
    body = images['headless']; room = images['room']
    visible_skin = local_coverage(body,images['no-bodies'],24)
    b,g,r = body.astype(np.int16).transpose(2,0,1)
    visible_skin[(r<g+7)|(g<b+2)|(r<40)] = 0
    visible_skin = cv2.medianBlur(visible_skin,3)
    rows = {}
    native_sources = {'bald':bald_hash, 'wardrobeReceipt':digest(wardrobe/'job-result.json'), 'bodyMasks':{},
                      'shoulders':{}, 'visibleGi':{'black':black_hash}}
    for role in ACTORS:
        face_points = landmarks(bald_state,camera,role)
        body_points = poses[role]
        ear = np.mean([face_points['FACIAL_L_Ear'],face_points['FACIAL_R_Ear']],axis=0)
        origin = np.clip(np.rint(ear-[200,175]).astype(int),[0,0],np.array(SIZE)-400)
        x,y = origin; rect = np.s_[y:y+400,x:x+400]
        head = np.zeros(visible_skin.shape,np.uint8)
        # A dark fold can lie inside a head contour. Only visible cloth responds
        # to the white gi in both the headless and garment-only capture pairs.
        fabric = np.minimum(images[role+'-gi'][rect].astype(np.int16)-body[rect],
                            images[role+'-cloth'][rect].astype(np.int16)-images['no-bodies'][rect]).clip(0,255)
        # The nape casts a shadow on its own collar. The dark headless pass
        # alone can misread that shadow as skin. The face-visible white plate
        # reveals the actual fabric where removing the hair kept its RGB.
        white, native_sources['visibleGi'][role] = common_image(f'ref__{role}-gi-white')
        head[rect] = skin_silhouette(bare[rect],body[rect][:,:,::-1],None,face_points,origin,
                                     fabric[:,:,::-1],common_black[rect],white[rect])
        cloth, native_sources['shoulders'][role] = shoulder_cloth(spec,folder,role,visible_skin.shape)
        head = np.minimum(head,255-cloth)
        fit, feature = pose_layout(camera,role,face_points,head,body_points)
        # This native role silhouette clips cast shadows at the bare feet and
        # resolves overlapping hands and clothes in the diagonal camera.
        body_file = public/'assets/stance-motion/room'/f'{camera}-{role}-body.webp'
        with Image.open(body_file) as mask:
            if mask.size != SIZE or 'A' not in mask.getbands():
                raise ValueError(f'Unregistered native role silhouette: {body_file}')
            body_alpha = np.asarray(mask.getchannel('A'))
        native_sources['bodyMasks'][role] = digest(body_file)
        error = difference(images['original'],images[role+'-isolated'])
        owner = np.minimum(body_alpha,255-blendmask(error,4,20))
        body_skin = np.minimum.reduce([owner,visible_skin,255-cloth])
        # Single subpixel reflections can leak into the other role's floor
        # shadow in the isolated exposures. Keep the actual skin surfaces,
        # including their soft edges and detached highlights near each limb.
        selected = cv2.dilate(np.uint8(body_skin>4),np.ones((3,3),np.uint8))
        _, labels, stats, centers = cv2.connectedComponentsWithStats(selected)
        probes = np.array([body_points[joint][:2] for joint in
                           ('neck_01','hand_l','hand_r','lowerarm_l','lowerarm_r','foot_l','foot_r','ball_l','ball_r')])
        distance = np.linalg.norm(centers[:,None]-probes[None,:],axis=2).min(axis=1)
        retain = (distance<fit['skullWidth']) | ((stats[:,cv2.CC_STAT_AREA]>32)&(distance<1.75*fit['skullWidth']))
        retain[0] = False
        skin = np.maximum(head,body_skin*retain[labels])
        ideal = local_coverage(images[role+'-head'],room)
        seen = local_coverage(images['original'],body,16)
        occlusion = np.minimum(ideal,255-seen)
        # Restore a near hand or forearm that passes in front of a longer
        # hairstyle, using the camera depth and the real exposed-body matte.
        reach = np.zeros_like(head)
        center = np.array(body_points['head'])
        for actor in poses.values():
            for suffix in ('l','r'):
                hand = np.array(actor['hand_'+suffix]); elbow=np.array(actor['lowerarm_'+suffix])
                if hand[2] < center[2]+3 and np.linalg.norm(hand[:2]-center[:2])<145:
                    cv2.line(reach,tuple(np.int32(hand[:2])),tuple(np.int32(elbow[:2])),255,66)
                    cv2.circle(reach,tuple(np.int32(hand[:2])),32,255,-1)
        occlusion = np.maximum(occlusion,np.minimum(reach,local_coverage(body,room,12)))
        occlusion[head>200] = 0
        cx,cy=fit['crown']; sw=fit['skullWidth']
        # A head-only render can cast a shadow on the mat. Foreground garment
        # occlusion is needed only where any registered Classic cut can reach.
        gx=max(0,int(cx-1.6*sw)); gy=max(0,int(cy-1.2*sw))
        gr=min(SIZE[0],int(np.ceil(cx+1.6*sw))); gb=min(SIZE[1],int(np.ceil(cy+2.2*sw)))
        groom_occlusion=np.zeros_like(head)
        groom_occlusion[gy:gb,gx:gr]=occlusion[gy:gb,gx:gr]
        occlusion=groom_occlusion
        # Store masked native skin light and head visibility. The render's
        # gamma-encoded red/green/blue channels match the browser's sRGB atlas.
        active = (skin>0)|(occlusion>0)
        shade = skin_light(bare,head,fit,face_points)
        lit = shade[(head>190)&(bare[:,:,0].astype(float)>bare[:,:,1].astype(float)+7)]
        if lit.size<30:
            raise ValueError(f'{camera} {role} has fewer than 30 usable native skin samples')
        exposure = np.clip(180/np.median(lit),.85,1.85)
        matte = np.zeros((*active.shape,4),np.uint8)
        matte[:,:,0] = np.where(skin>0,np.clip(shade*exposure,1,255),0).round().astype(np.uint8)
        matte[:,:,1] = feature
        matte[:,:,2] = occlusion
        # A covered hand can need both tint and groom occlusion. Keep the two
        # independent at soft edges. Encoding skin in alpha's upper half lets
        # canvas preserve an occluder's color channels even on skin-free cloth.
        matte[:,:,3] = np.where(active,128+(127*skin.astype(float)/255).round(),0)
        ys,xs = np.where(active)
        xmin=min(xs.min(),gx);xmax=max(xs.max()+1,gr)
        ymin=min(ys.min(),gy);ymax=max(ys.max()+1,gb)
        xmin,ymin,xmax,ymax=map(int,(xmin,ymin,xmax,ymax))
        fit['box']=[xmin,ymin,xmax-xmin,ymax-ymin]
        # Place the patch inside the visible jacket at the near shoulder on
        # front/side views. The rear-facing lead has no chest patch in view.
        if fit['view']!='rear':
            near = min(('l','r'),key=lambda suffix: body_points['upperarm_'+suffix][2])
            upper = np.asarray(body_points['upperarm_'+near][:2])
            neck = np.asarray(body_points['neck_01'][:2])
            proposed = .75*upper+.25*neck + np.array([0,sw*.21])
            light = images[role+'-gi'].astype(float)-body
            yi,xi = np.where(cv2.erode(np.uint8(light.min(axis=2)>60),np.ones((13,13),np.uint8))>0)
            d = np.hypot(xi-proposed[0],yi-proposed[1])
            if d.size and d.min()<sw*.6:
                i=d.argmin(); fit['patch']=[int(xi[i]),int(yi[i]),round(sw*.23,2),round(sw*.24,2),fit['angle']*.4]
        rows[role]=(fit,Image.fromarray(matte[ymin:ymax,xmin:xmax]))
    return rows, native_sources


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('calibration', type=Path, nargs='?', help='JSON with sequence and side/front wardrobe and bald native run directories')
    parser.add_argument('--public', type=Path, default=ROOT/'public')
    args = parser.parse_args()
    build_front_boy(args.public)
    if not args.calibration:
        return
    config = json.loads(args.calibration.read_text(encoding='utf-8-sig'))
    output = args.public/'assets/unreal-positions/standing/classic'
    layout = {'width':SIZE[0],'height':SIZE[1],'sequence':config['sequence'],'maskVersion':1,'sources':{}}
    report, pending = {}, []
    for camera in ('side','front'):
        rows, raw = native_camera(config[camera],args.calibration.parent,camera,config['sequence'],args.public)
        layout['sources'][camera]=raw
        layout[camera]={}
        for role,(fit,matte) in rows.items():
            layout[camera][role]=fit
            pending.append((camera+'-'+role+'.webp',fit,matte))
        report[camera]=raw
    output.mkdir(parents=True,exist_ok=True)
    for name,fit,image in pending:
        path=output/name
        image.save(path,lossless=True,method=6)
        fit['maskSha256']=report[name]=digest(path)
    (output/'layout.json').write_text(json.dumps(layout,indent=2)+'\n',encoding='utf8')
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    main()
