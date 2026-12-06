"""Independently sample the shipped bytes at the native limb and floor landmarks."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from build_stance_motion import ROLES, load_source, presented_rows, sha


def sample(tile, point):
    h,w=tile.shape[:2]
    x,y=np.clip(point,[0,0],[w-1,h-1]);i,j=int(x),int(y)
    right=min(i+1,w-1);bottom=min(j+1,h-1)
    return ((1-y+j)*((1-x+i)*tile[j,i]+(x-i)*tile[j,right])+
            (y-j)*((1-x+i)*tile[bottom,i]+(x-i)*tile[bottom,right]))


def measure(shot,root,paths,registration=None):
    rows={}
    for path in paths:rows.update(load_source(path))
    if registration is not None:
        rows=presented_rows(rows,registration)
    n=shot["frames"]; assert len(rows)==n
    m=shot["motion"];w=m['gridWidth'];h=m['gridHeight'];cols=m['columns']
    path=root/Path(m["atlas"]).name
    assert sha(path.read_bytes())==shot["verification"]["atlasSha256"]
    atlas=np.asarray(Image.open(path)).astype(np.float32)
    assert atlas.shape==(int(np.ceil(n/cols))*h,cols*w,3)
    crop=np.asarray(shot['crop'])/2
    dom=np.array([shot['width'],shot['height']])
    scale=dom/crop[2:]
    source=0;keys={key['startFrame']:key['sourceFrame'] for key in shot.get('keys',[])}
    pts={r:{b:[] for b in ['head','hand_l','hand_r','ball_l','ball_r']} for r in ROLES}
    cornerMax=0.
    for i in range(n):
        source=keys.get(i,source)
        tile=(atlas[(i//cols)*h:(i//cols+1)*h,(i%cols)*w:(i%cols+1)*w,:2]-128)*m["scale"]
        if i==source:assert not tile.any(), "Key must reproduce its source pixels"
        cornerMax=max(cornerMax,*[float(np.max(np.abs(z))) for z in (tile[:3,:3],tile[-3:,:3],tile[:3,-3:],tile[-3:,-3:])])
        for r,bones in pts.items():
            for b,out in bones.items():
                here=rows[i][2][r][b]
                wanted=(rows[source][2][r][b]-here)*scale
                measured=sample(tile,(here-crop[:2]+.5)/crop[2:]*[w-1,h-1])
                out.append([float(np.linalg.norm(wanted)),float(np.linalg.norm(wanted-measured)),float(np.linalg.norm(measured))])
    assert cornerMax==0, "The room must stay fixed"
    result={}
    for r,bones in pts.items():
        result[r]={}
        for b,values in bones.items():
            motion,error,painted=np.asarray(values).T
            result[r][b]={'maxNativeMotion':round(float(motion.max()),2),
                          'medianRegistrationError':round(float(np.median(error)),2),
                          'p95RegistrationError':round(float(np.percentile(error,95)),2),
                          'maxRenderedMotion':round(float(painted.max()),2)}
    points = np.asarray([pose[b] for _,_,roles in rows.values() for pose in roles.values()
                         for b in ("head","hand_l","hand_r","foot_l","foot_r","ball_l","ball_r")])
    margins = [*(points.min(axis=0)-crop[:2]),*(crop[:2]+crop[2:]-points.max(axis=0))]
    assert min(margins)>0, "Camera crop cuts an animated head, hand or foot"
    return {'cornerOffset':cornerMax,'landmarkPixels':result,
            'rawMovieMargins':[round(float(v),2) for v in margins]}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('shot',type=Path)
    p.add_argument('atlas',type=Path)
    p.add_argument('source',nargs='+',type=Path)
    p.add_argument('--output',type=Path)
    p.add_argument('--screen-registration',type=Path)
    args=p.parse_args()
    shot=json.loads(args.shot.read_bytes())
    registration=json.loads(args.screen_registration.read_bytes()) if args.screen_registration else None
    data=measure(shot,args.atlas,args.source,registration)
    if args.output:args.output.write_text(json.dumps(data,indent=2)+'\n')
    print(json.dumps(data,indent=2))
