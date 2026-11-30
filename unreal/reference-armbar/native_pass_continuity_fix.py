"""F7d: retain the previous corrected elbow branch through the F7 clearance pass.

The successful F7 spatial targets are retained. Candidate planes are transported
from the previous corrected pose and may turn at most12 degrees per frame.
Native input/output leg quaternion steps are measured separately to identify the
38-degree event without guessing whether it was inherited from the source.
"""
import math
import os
from pathlib import Path
import sys
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import native_pass_clearance_fix as stage
m=stage.m
ELBOW_STATE=None
ROTATION_PREVIOUS={}
ROTATION_EVENTS=[]
SUPPORT_ANCHOR=None
SUPPORT_INFO=None


def collar_post(poses,geometry,frame):
    """Reference shows support on the receiver near the collar/base of head.

    The exact hidden skin region is not asserted. Use an actual native upper
    collar material vertex, rather than claiming a reconstructed forehead touch.
    """
    global SUPPORT_ANCHOR,SUPPORT_INFO
    a,d=poses['Attacker'],poses['Defender']
    up,lateral,front=stage.base.torso_frame(d)
    if SUPPORT_ANCHOR is None:
        desired=m.add(m.add(m.add(d.p('neck_01'),m.mul(up,-6)),m.mul(lateral,-5)),m.mul(front,9))
        points=stage.GUIDES.torso.skin(d)
        index=min(range(len(points)),key=lambda i:math.dist(points[i],desired))
        SUPPORT_ANCHOR=stage.GUIDES.torso.rows[index]
        SUPPORT_INFO={'nativeGiRenderVertexId':stage.GUIDES.torso.ids[index],
            'selection':'upper collar on receiver beside base of head; exact reference surface partly occluded',
            'referenceFramesSeconds':[6.7,7.15],'nativeSurfaceSource':stage.INPUTS['currentGiExport']}
    weight=m.smooth(frame,90,105)*(1-m.smooth(frame,140,175))
    if weight<=0:return None
    names={n.lower():n for n in d.keys};point=[0.,0.,0.]
    for bone,w,local in SUPPORT_ANCHOR:point=m.add(point,m.mul(d.point(names[bone],local),w))
    target=m.add(point,m.mul(front,.4))
    _,al,af=stage.base.torso_frame(a)
    pole=m.add(a.p('upperarm_l'),m.mul(al,18))
    solved=stage.base.flat_contact(a,'l',geometry['l'],target,m.mul(front,-1),up,
        m.mix(a.p('lowerarm_l'),pole,weight),weight,True)
    palm=a.point('hand_l',geometry['l']['palmSkinLocalCm'])
    return {'kind':'receiver_upper_collar_support','weight':weight,'nativeClothPointCm':point,
        'intendedPalmWorldCm':target,'actualPalmWorldCm':palm,
        'palmTargetResidualCm':math.dist(palm,target),'reachResidualCm':solved['reachResidualCm'],
        'materialAnchor':SUPPORT_INFO,'contactAccepted':False}


def elbow_candidate(shoulder,wrist,l1,l2,old_elbow,profile):
    axis=m.unit(m.sub(wrist,shoulder));distance=m.length(m.sub(wrist,shoulder))
    along=(l1*l1-l2*l2+distance*distance)/(2*distance)
    height=math.sqrt(max(0,l1*l1-along*along));center=m.add(shoulder,m.mul(axis,along))
    if ELBOW_STATE is not None:
        ps,pe,pw=ELBOW_STATE;pa=m.unit(m.sub(pw,ps))
        bend=m.rotate(m.align(pa,axis),m.project(m.sub(pe,ps),pa))
        previous=pe
    else:
        bend=m.project(m.sub(old_elbow,shoulder),axis);previous=old_elbow
    if m.length(bend)<.001:bend=m.cross(axis,[0,0,1] if abs(axis[2])<.9 else [1,0,0])
    bend=m.unit(m.project(bend,axis));candidates=[]
    for degrees in (0,-4,4,-8,8,-12,12):
        elbow=m.add(center,m.mul(m.rotate(m.axisq(axis,math.radians(degrees)),bend),height))
        gaps=[profile.gap(m.mix(elbow,wrist,t),3.8) for t in (0,.25,.5,.75,1)]
        penetration=[max(0,-g) for g in gaps]
        score=max(penetration)*30+sum(p*p for p in penetration)*4+math.dist(elbow,previous)**2*.4
        candidates.append((score,elbow,gaps,degrees))
    return min(candidates,key=lambda row:row[0])


def main():
    os.environ.setdefault('JQ_ARMBAR_FIX_VERSION','f7d')
    stage.base.check(os.environ['JQ_ARMBAR_FIX_VERSION'] not in ('f7','f7b','f7c'),'Preserve prior trials')
    original_solve=stage.solve_pair
    def solve(poses,geometry,frame,cuff_radius):
        global ELBOW_STATE
        before={n:poses['Attacker'].q(n) for n in ('thigh_r','calf_r','foot_r')}
        result=original_solve(poses,geometry,frame,cuff_radius)
        post=collar_post(poses,geometry,frame)
        if post is not None:
            result['receiverSupportPost']=post
            for contact in result['contacts']:
                if contact.get('side')!='l':continue
                a,d=poses['Attacker'],poses['Defender'];axis=m.unit(m.sub(d.p('hand_l'),d.p('lowerarm_l')))
                palm=a.point('hand_l',geometry['l']['palmSkinLocalCm'])
                contact['actualPalmWorldCm']=palm
                contact['palmResidualCm']=math.dist(palm,contact['intendedPalmWorldCm'])
                contact['receiverSupportPostApplied']=True
                for pad in contact.get('fingerPads',[]):
                    point=a.point(pad['finger']+'_03_l',geometry['l']['fingers'][pad['finger']]['padLocalCm'])
                    pad['padWorldCm']=point
                    pad['cuffCylinderGapCm']=m.length(m.project(m.sub(point,contact['cuffCenterCm']),axis))-contact['cuffRadiusCm']
        for label,values in (('f6Input',before),('corrected',{n:poses['Attacker'].q(n) for n in before})):
            for bone,q in values.items():
                key=(label,bone)
                if key in ROTATION_PREVIOUS:
                    degrees=math.degrees(2*math.acos(m.clamp(abs(m.dot(q,ROTATION_PREVIOUS[key])),-1,1)))
                    ROTATION_EVENTS.append({'frame':frame,'bone':bone,'pose':label,'degrees':degrees})
                ROTATION_PREVIOUS[key]=q
        d=poses['Defender'];ELBOW_STATE=tuple(d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l'))
        if 'pairedClearance' in result:
            result['pairedClearance']['elbowPlaneSearch']='parallel-transport previous corrected branch; maximum12deg candidate step'
        return result
    original_write=stage.base.write
    def write(path,value):
        if Path(path).name=='report.json':
            value['temporalElbowBranchContinuity']=True
            value['elbowCandidateTurnLimitDegreesPerFrame']=12
            value['referenceSupportPost']=SUPPORT_INFO
            value['supportPostBlendFrames']=[90,105,140,175]
            value['legRotationStepComparison']={label:sorted([r for r in ROTATION_EVENTS if r['pose']==label],key=lambda r:r['degrees'],reverse=True)[:12]
                for label in ('f6Input','corrected')}
            value.setdefault('sourceHelpers',{})['native_pass_continuity_fix.py']=stage.base.sha(Path(__file__).resolve())
        original_write(path,value)
    stage.base.write=write;stage.elbow_candidate=elbow_candidate;stage.solve_pair=solve;stage.main()


if __name__=='__main__':main()
