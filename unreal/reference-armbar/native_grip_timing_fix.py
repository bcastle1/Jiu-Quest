"""F6: retain the first wrist grip through the leg pass; preserve F5 finish.

The F5 native poses are the input. Only attacker arm/hand rotations between
frames 85 and 195 may change. Defender, torso, pelvis, legs, both actor tracks,
and all poses from frame 195 onward are retained. This repairs an observed
native contact-anchor gap rather than changing the successful finish.
"""
from pathlib import Path
import math
import os
import sys
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import native_contact_fix as base
m=base.m
TRACKING=[]
PREVIOUS={}
MAXIMUM_STEP={'wristCm':0.,'elbowCm':0.}


def hand_measurement(a,side,g,center,axis,radial,radius):
    radial=m.unit(m.project(radial,axis));intended=m.add(center,m.mul(radial,radius+.25))
    palm=a.point('hand_'+side,g['palmSkinLocalCm'])
    pads={finger:m.length(m.project(m.sub(a.point(finger+'_03_'+side,fit['padLocalCm']),center),axis))-radius
        for finger,fit in g['fingers'].items()}
    return {'kind':'paired_wrist_grip','side':side,'actualPalmWorldCm':palm,'intendedPalmWorldCm':intended,
        'palmResidualCm':m.length(m.sub(palm,intended)),'fingerPadCylinderGapsCm':pads,
        'cuffCenterCm':center,'contactAccepted':False}


def solve_pair(poses,geometry,frame,cuff_radius):
    a,d=poses['Attacker'],poses['Defender']
    original={r:p.clone() for r,p in poses.items()}
    up,lateral,front=base.torso_frame(a)
    axis=m.unit(m.sub(d.p('hand_l'),d.p('lowerarm_l')))
    wrist=d.p('hand_l');contacts=[]
    for side,sg in (('r',-1),('l',1)):
        # First control is complete before the passing leg reaches the head.
        # The second hand joins while the hips sit and the torso starts to recline.
        acquire=m.smooth(frame,85,115) if side=='r' else m.smooth(frame,140,175)
        center=m.add(wrist,m.mul(axis,-.5 if side=='l' else -4.0))
        if 85<frame<195 and acquire>0:
            pole=m.add(m.add(a.p('spine_03'),m.mul(lateral,sg*21)),m.mul(front,3))
            base.grip_hand(a,side,geometry[side],center,axis,m.mul(lateral,sg),cuff_radius,acquire,
                m.mix(a.p('lowerarm_'+side),pole,acquire))
        contact=hand_measurement(a,side,geometry[side],center,axis,m.mul(lateral,sg),cuff_radius)
        contact.update(acquisitionWeight=acquire,firstControllingHand=side=='r')
        contacts.append(contact)
        if 85<=frame<=195:
            TRACKING.append({'frame':frame,'side':side,'acquisitionWeight':acquire,
                'palmResidualCm':contact['palmResidualCm'],
                'maximumFingerPadCylinderGapCm':max(contact['fingerPadCylinderGapsCm'].values()),
                'minimumFingerPadCylinderGapCm':min(contact['fingerPadCylinderGapsCm'].values())})
    # The smallest timing layer must not move the receiving athlete at all.
    base.check(d.keys==original['Defender'].keys,'Timing layer changed defender')
    if frame<=85 or frame>=195:
        base.check(a.keys==original['Attacker'].keys,'Timing layer changed preserved opening/finish')
    allowed=('upperarm_','lowerarm_','hand_','index_','middle_','ring_','pinky_','thumb_')
    base.check(all(n.startswith(allowed) for n in a.changed),'Timing layer changed torso/leg')
    for side in ('l','r'):
        for kind,bone in (('wristCm','hand_'+side),('elbowCm','lowerarm_'+side)):
            key=(side,kind);point=a.p(bone)
            if key in PREVIOUS:MAXIMUM_STEP[kind]=max(MAXIMUM_STEP[kind],m.length(m.sub(point,PREVIOUS[key])))
            PREVIOUS[key]=point
    return {'frame':frame,'contacts':contacts,'revision':'f6_first_grip_retained_during_leg_pass',
        'attackerAddedSpineFlexionDegrees':0,'inheritedF5SpineFlexionDegrees':25*m.smooth(frame,125,210),
        'capturedSleeveLineCm':[d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l')],
        'attackerTorsoLineCm':[a.p(n) for n in ('pelvis','spine_04','neck_01','head')],
        'receivingAthleteUnchanged':True,'finishUnchanged':frame>=195}


def main():
    os.environ.setdefault('JQ_ARMBAR_FIX_VERSION','f6')
    version=os.environ['JQ_ARMBAR_FIX_VERSION']
    base.check(version not in ('f2','f3','f4','f5'),'Preserve previous attempts')
    base.SAMPLES=(0,85,100,110,122,130,150,170,195,210,269)
    original_read,original_write=base.read,base.write
    source_path=base.EVIDENCE/'retarget-fix-f5/report.json'
    source=original_read(source_path)
    base.check(source['status']=='retarget_authored_pending_fresh_reload_and_contact_review','F5 incomplete')
    def read(path):
        if Path(path)==base.EVIDENCE/'retarget-fix-f3/report.json':return source
        return original_read(path)
    def write(path,value):
        if Path(path).name=='plan.json':
            value['inspectionCameras']={
                'front':{'position':[120,-250,320],'aim':[30,-35,35]},
                'side':{'position':[290,-250,245],'aim':[30,-35,45]}}
            value['nativeSolveRevision']='F6: first controlling hand acquired before leg pass; F5 torso and finish retained'
        if Path(path).name=='report.json':
            value.update(baseCorrection='f5',nativeSolveRevision='F6 grip timing only; actual F5 native input',
                additionalSpineFlexionDegrees=0,attackerChangedWindowFrames=[86,194],
                firstGripAcquisitionFrames=[85,115],secondGripAcquisitionFrames=[140,175],
                defenderMotionUnchanged=True,finishPreservedFromFrame=195,
                sourceNativeReport=str(source_path),sourceNativeReportSha256=base.sha(source_path),
                sourceHelpers={name:base.sha(base.HERE/name) for name in
                    ('native_grip_timing_fix.py','native_contact_fix.py','contact_math.py')})
            value.pop('addedSpineFlexionDegrees',None)
            if TRACKING:
                right=[r for r in TRACKING if r['side']=='r' and r['frame']>=115]
                left=[r for r in TRACKING if r['side']=='l' and r['frame']>=175]
                value['continuousGripTracking']={'samples':TRACKING,
                    'maximumAdjacentAttackerJointStepCm':dict(MAXIMUM_STEP),
                    'maximumFirstHandPalmResidualCmAfterAcquisition':max(r['palmResidualCm'] for r in right) if right else None,
                    'maximumSecondHandPalmResidualCmAfterAcquisition':max(r['palmResidualCm'] for r in left) if left else None}
            if value.get('status')=='retarget_authored_pending_fresh_reload_and_contact_review':
                target=base.load_exact(base.PLAN['target']['bodyMesh'],base.unreal.SkeletalMesh)
                names=base.hierarchy(target);donors={r['role']:r for r in source['moves'][0]['roles']}
                maximum=0.
                for row in value['moves'][0]['roles']:
                    new=base.load_exact(row['outputAnimation'],base.unreal.AnimSequence)
                    old=base.load_exact(donors[row['role']]['outputAnimation'],base.unreal.AnimSequence)
                    for frame in (0,85,195,210,269):
                        a=base.pose_at(old,target,frame/30.,retarget=False);b=base.pose_at(new,target,frame/30.,retarget=False)
                        for name in names:
                            pa=base.unreal.AnimPoseExtensions.get_bone_pose(a,name,base.unreal.AnimPoseSpaces.WORLD)
                            pb=base.unreal.AnimPoseExtensions.get_bone_pose(b,name,base.unreal.AnimPoseSpaces.WORLD)
                            maximum=max(maximum,math.dist(base.vector(pa.translation),base.vector(pb.translation)))
                value['preservedOpeningAndFinishNativeReadbackCm']=maximum
                if maximum>.001:value['status']='failed_preserved_finish_readback'
        original_write(path,value)
    base.read=read;base.write=write;base.solve_pair=solve_pair;base.main()


if __name__=='__main__':main()
