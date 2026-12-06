"""Match the shipped posture edits to the corresponding native appearance sources.

The prior release re-posed a few named views after the Unreal render. This
records their original camera-space cages on the native image, then checks
the result against the accepted movie. The game bakes each selected outfit
through the measured source-frame map before it uses the relative motion.
"""
import argparse
import json
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image

from build_stance_motion import GRID, SIZE, ROLES, load_source, native_image, normalized, sha


def cage_map(points):
    points = np.asarray(points,np.float32)
    source = points[:,:2]
    target = source + points[:,2:]
    index = {tuple(p):i for i,p in enumerate(target)}
    triangles = cv.Subdiv2D((-5,-5,650,370))
    for p in target: triangles.insert(tuple(map(float,p)))
    yy,xx = np.mgrid[:720,:1280].astype(np.float32)
    output = np.stack([xx,yy],axis=-1)
    for triangle in triangles.getTriangleList().reshape(-1,3,2):
        if any(tuple(p) not in index for p in triangle):
            continue
        ids=[index[tuple(p)] for p in triangle]
        src = source[ids]*2
        dst = triangle*2
        if np.array_equal(src,dst):continue
        x0,y0=np.maximum(np.floor(dst.min(0)).astype(int)-1,0)
        x1,y1=np.minimum(np.ceil(dst.max(0)).astype(int)+2,(1280,720))
        if x1<=x0 or y1<=y0:continue
        roi=np.zeros((y1-y0,x1-x0),np.uint8)
        cv.fillConvexPoly(roi,np.int32(np.round((dst-[x0,y0])*16)),255,shift=4)
        matrix=cv.getAffineTransform(dst,src)
        x=xx[y0:y1,x0:x1];y=yy[y0:y1,x0:x1]
        for ch in (0,1):
            a,b,c=matrix[ch]
            np.copyto(output[y0:y1,x0:x1,ch],a*x+b*y+c,where=roi!=0)
    return output


def boxer_extension(rows, report):
    roles={}
    for role in ROLES:
        pts = [rows[i][2][role] for i in range(len(rows))]
        head = np.asarray([p['head'] for p in pts])
        hands = np.asarray([p['hand_l']+p['hand_r'] for p in pts])
        drive=.65*head+.175*hands
        drive=(np.roll(drive,1,axis=0)+2*drive+np.roll(drive,-1,axis=0))/4
        camera=report['spec']['cameras'][report['spec']['camera']]
        cam=np.asarray(camera['position']);forward=normalized(np.asarray(camera['aim'])-cam)
        right=normalized(np.cross([0,0,1],forward));up=np.cross(forward,right)
        focal=640/np.tan(np.radians(report['spec']['cameraFov']/2))
        def project(world):
            v=world-cam
            return np.array([640,360])+focal*np.column_stack((v@right,-(v@up)))/(v@forward)[:,None]
        src=np.asarray([row['state']['roles'][role]['worldJoints']['head'] for row in report['captures']])
        phase=np.arange(len(rows))*2*np.pi/len(rows)+(0 if role=='Attacker' else 2.1)
        raised=src+np.outer(np.sin(phase),[.77,.64,0])*(1.1 if role=='Attacker' else 1.5)
        delta=.38*(drive-drive.mean(0))+project(raised)-project(src)
        hips=np.asarray([p['pelvis'][1] for p in pts])-42
        bound=np.minimum([.5*(p['calf_l'][1]+p['calf_r'][1]) for p in pts],472)
        roles[role]=(delta,hips,bound)
    return roles


def smooth(v):
    t=np.clip(v,0,1)
    return t*t*(3-2*t)


def box_inverse(x,y,frame,angle,box):
    if not box:return x,y
    left=1-smooth((x-(605 if angle=='front' else 608)+18)/36)
    dx=np.zeros_like(x);dy=np.zeros_like(y)
    for role,amount in zip(ROLES,(left,1-left)):
        delta,shoulder,limit=box[role]
        weight=amount*smooth((limit[frame]-y)/(limit[frame]-shoulder[frame]))
        dx+=weight*delta[frame,0];dy+=weight*delta[frame,1]
    return x-dx,y-dy


def side_split(image):
    low,high=285,357
    small=cv.resize(image,(640,360),interpolation=cv.INTER_AREA)[:235,low:high]
    empty=(small.max(axis=2)<10).astype(np.uint8)
    distance=cv.distanceTransform(empty,cv.DIST_L2,3)
    axis=np.arange(high-low)
    cost=20/(.5+distance)**2+.0005*(axis-(321-low))**2+(1-empty)*300.
    previous=np.zeros(cost.shape,np.int16)
    row=cost[0]
    for i in range(1,235):
        padded=np.pad(row,2,constant_values=1e6)
        choices=np.stack([padded[k:k+len(axis)]+.055*abs(k-2) for k in range(5)])
        best=choices.argmin(0)
        previous[i]=axis+best-2
        row=cost[i]+choices[best,axis]
    path=np.empty(235,np.int16);path[-1]=row.argmin()
    for i in range(234,0,-1):path[i-1]=previous[i,path[i]]
    return np.repeat(np.r_[path+low,np.full(125,path[-1]+low)],2)*2


def projected_joints(rows,cages,angle,box):
    result={}
    yy,xx=np.mgrid[:720,:1280].astype(np.float32)
    coordinates=np.stack([xx,yy],-1)
    fields=[cage-coordinates for cage in cages]
    for i,(_,_,actors) in rows.items():
        result[i]={}
        for j,role in enumerate(ROLES):
            src=np.asarray(list(actors[role].values()),np.float32).reshape(-1,1,2)
            target=src.copy()
            displacement=fields[j] if len(fields)==2 else fields[0]
            for _ in range(10):
                x,y=target[:,:,0],target[:,:,1]
                bx,by=box_inverse(x,y,i,angle,box)
                native=cv.remap(displacement,bx,by,cv.INTER_LINEAR)+np.stack([bx,by],-1)
                target+=src-native
            result[i][role]={k:v for k,v in zip(actors[role],target[:,0].tolist())}
    return result


def run(args):
    cv.setNumThreads(2)
    rows=load_source(args.native)
    report=json.loads((args.native/'report.json').read_bytes())
    move,view=report['spec']['view'].split('/')
    _,angle=view.split('-')
    file=Path(__file__).with_name('stance_presentation_cages.json')
    recipe=json.loads(file.read_bytes())
    cages=[cage_map(c) for c in recipe['views'][move+'/'+angle]['cages']]
    box=boxer_extension(rows,report) if move=='stance_boxing' else None
    tracks=projected_joints(rows,cages,angle,box)
    records={}
    photo={}
    cap=cv.VideoCapture(str(args.movie))
    assert int(cap.get(cv.CAP_PROP_FRAME_COUNT))==len(rows)
    yy,xx=np.mgrid[:720,:1280].astype(np.float32)
    for frame in args.keys:
        native=native_image(rows[frame])
        cap.set(cv.CAP_PROP_POS_FRAMES,frame);ok,published=cap.read()
        if not ok:raise ValueError('Missing presented frame')
        bx,by=box_inverse(xx,yy,frame,angle,box)
        coordinates=[cv.remap(c,bx,by,cv.INTER_LINEAR,borderMode=cv.BORDER_REPLICATE) for c in cages]
        if len(coordinates)==1:
            uv=coordinates[0]
        else:
            seam=side_split(native)
            left,right=coordinates
            dl=left[:,:,0]-seam[np.rint(left[:,:,1]).astype(int).clip(0,719)]
            dr=right[:,:,0]-seam[np.rint(right[:,:,1]).astype(int).clip(0,719)]
            factor=smooth((dl+dr+8)/16)[:,:,None]
            uv=left*(1-factor)+right*factor
        delta=uv-np.stack([xx,yy],axis=-1)
        x,y,w,h=np.asarray(args.crop)/2
        xg,yg=np.meshgrid(np.linspace(x-.5,x+w-.5,GRID[0],dtype=np.float32),
                          np.linspace(y-.5,y+h-.5,GRID[1],dtype=np.float32))
        field=cv.remap(delta.astype(np.float32),xg,yg,cv.INTER_LINEAR)*np.array([SIZE[0]/w,SIZE[1]/h])
        scale=max(1/32,np.ceil(np.abs(field).max()*32/126)/32)
        rgb=np.zeros((*field.shape[:2],3),np.uint8)
        rgb[:,:,:2]=np.rint(field/scale+128).clip(0,255).astype(np.uint8)
        args.out.mkdir(parents=True,exist_ok=True)
        tmp=args.out/(move.replace('_','-')+'-'+view+'-source'+str(frame)+'.png')
        Image.fromarray(rgb).save(tmp,optimize=True);digest=sha(tmp.read_bytes())
        final=tmp.with_name(tmp.stem+'-'+digest[:12]+'.png');tmp.replace(final)
        gx,gy=np.where(np.abs(field).max(2)>.1)[::-1]
        bounds=[max(0,int(gx.min()-1)*6),max(0,int(gy.min()-1)*6),
                min(SIZE[0],int(gx.max()+2)*6),min(SIZE[1],int(gy.max()+2)*6)]
        records[str(frame)]={'grid':'/assets/stance-motion/'+final.name,'scale':float(scale),'bounds':bounds}
        aligned=cv.remap(native,uv.astype(np.float32),None,cv.INTER_CUBIC,borderMode=cv.BORDER_REPLICATE)
        actual=cv.cvtColor(published,cv.COLOR_BGR2GRAY);old=cv.cvtColor(native,cv.COLOR_BGR2GRAY);new=cv.cvtColor(aligned,cv.COLOR_BGR2GRAY)
        active=np.abs(actual.astype(float)-old)>15
        scores=[float(np.mean(np.abs(actual.astype(float)-sample)[active])) for sample in (old,new)]
        photo[str(frame)]={'nativeMAE':round(scores[0],3),'registeredMAE':round(scores[1],3),'changingPixels':int(active.sum())}
        if scores[1]>scores[0]*.6:raise ValueError(f'Appearance did not align to published {move}/{angle}/{frame}: {scores}')
    cap.release()
    out={'sourceResultSha256':sha((args.native/'job-result.json').read_bytes()),'camera':angle,
         'presentationSha256':sha(args.movie.read_bytes()),'cageSha256':sha(file.read_bytes()),'surfaces':records,'photoErrors':photo,'joints':tracks}
    args.report.write_text(json.dumps(out,separators=(',',':')))
    print(move,angle,photo,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('native',type=Path);p.add_argument('movie',type=Path);p.add_argument('--keys',type=int,nargs='+',default=[0])
    p.add_argument('--crop',type=int,nargs=4,required=True);p.add_argument('--out',type=Path,required=True);p.add_argument('--report',type=Path,required=True)
    run(p.parse_args())
