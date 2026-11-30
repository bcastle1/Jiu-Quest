"""F7: visible extended head-side leg pass and paired intermediate gi clearance.

Input is the saved F6 native pair. Actor/root/pelvis paths and the opposite leg
stay fixed. The right foot takes a wider lower arc only during frames91--174,
returning exactly to F6. Intermediate wrist/forearm guides use the current gi's
native positions with independently mapped native weights. All geometry remains
local; no source mesh, source animation or previous correction is overwritten.
"""
from pathlib import Path
import math
import os
import sys
import traceback
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import native_contact_fix as base
from contact_surfaces import BodyGuides,TorsoProfile,mapped_outfit,knee_angle
m=base.m
GUIDES=None
INPUTS={}
SAMPLES=[]
PREVIOUS={}
STEPS={'footCm':0.,'toeCm':0.,'wristCm':0.,'elbowCm':0.,'legRotationDegrees':0.}


def elbow_candidate(shoulder,wrist,l1,l2,old_elbow,profile):
    axis=m.unit(m.sub(wrist,shoulder));distance=m.length(m.sub(wrist,shoulder))
    along=(l1*l1-l2*l2+distance*distance)/(2*distance)
    height=math.sqrt(max(0,l1*l1-along*along));center=m.add(shoulder,m.mul(axis,along))
    bend=m.project(m.sub(old_elbow,shoulder),axis)
    if m.length(bend)<.001:bend=m.cross(axis,[0,0,1] if abs(axis[2])<.9 else [1,0,0])
    bend=m.unit(bend);candidates=[]
    for degrees in [0]+[v for n in range(15,181,15) for v in (n,-n)]:
        elbow=m.add(center,m.mul(m.rotate(m.axisq(axis,math.radians(degrees)),bend),height))
        gaps=[profile.gap(m.mix(elbow,wrist,t),3.8) for t in (0,.25,.5,.75,1)]
        penetration=[max(0,-g) for g in gaps]
        score=max(penetration)*30+sum(p*p for p in penetration)*4+abs(degrees)*.015
        candidates.append((score,elbow,gaps,degrees))
    return min(candidates,key=lambda row:row[0])


def solve_pair(poses,geometry,frame,cuff_radius):
    a,d=poses['Attacker'],poses['Defender'];old={r:p.clone() for r,p in poses.items()}
    row={'frame':frame,'contacts':[],'revision':'f7_native_gi_clearance_and_visible_leg_pass',
        'attackerAddedSpineFlexionDegrees':0,'inheritedF5SpineFlexionDegrees':25*m.smooth(frame,125,210)}
    legweight=m.smooth(frame,90,115)*(1-m.smooth(frame,140,175))
    if legweight>0:
        head=d.p('head');theta=math.pi*m.clamp((frame-85)/90+.05,0,1)
        arc=[head[0]+50*math.cos(theta),head[1]-50*math.sin(theta),27.]
        target=m.mix(a.p('foot_r'),arc,legweight)
        pole=m.mix(a.p('calf_r'),m.add(m.mix(a.p('thigh_r'),target,.5),[0,0,22]),legweight)
        leg=m.limb(a,'thigh_r','calf_r','foot_r',target,pole,a.q('foot_r'),.99)
        row['legSolve']=leg
    if 90<=frame<=175:
        clearance=GUIDES.foot_clearance(a,d)
        row['legPass']={'oldKneeAngleDegrees':knee_angle(old['Attacker']),
            'newKneeAngleDegrees':knee_angle(a),'blend':legweight,
            'oldAnkleCm':old['Attacker'].p('foot_r'),'newAnkleCm':a.p('foot_r'),
            'newKneeCm':a.p('calf_r'),'rightHipCm':a.p('thigh_r'),**clearance}
    weight=m.smooth(frame,90,110)*(1-m.smooth(frame,180,195))
    au,al,af=base.torso_frame(a)
    if weight>0:
        profile=TorsoProfile(a,GUIDES.torso.skin(a),au,al,af)
        s,e,w=[d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l')]
        oldq=d.q('hand_l');old_axis=m.unit(m.sub(w,e))
        l1,l2=m.length(m.sub(e,s)),m.length(m.sub(w,e))
        requested,frontshift=profile.anterior_target(w,cuff_radius)
        # If the front surface is beyond reach, move toward the hips along the
        # torso rather than stretching the arm or pushing it back into the gi.
        feasible=[]
        for lowering in range(0,21,2):
            candidate=m.add(requested,m.mul(au,-lowering))
            candidate,_=profile.anterior_target(candidate,cuff_radius)
            distance=m.length(m.sub(candidate,s));over=max(0,distance-(l1+l2)*.995)
            feasible.append((over*100+math.dist(candidate,w),candidate))
        requested=min(feasible,key=lambda item:item[0])[1]
        target=m.mix(w,requested,weight);axis=m.unit(m.sub(target,s))
        target=m.add(s,m.mul(axis,min(m.length(m.sub(target,s)),(l1+l2)*.995)))
        choice=elbow_candidate(s,target,l1,l2,e,profile)
        pole=m.mix(e,choice[1],weight)
        solved=m.limb(d,'upperarm_l','lowerarm_l','hand_l',target,pole,None,.995)
        new_axis=m.unit(m.sub(d.p('hand_l'),d.p('lowerarm_l')))
        d.setq('hand_l',m.qmul(m.align(old_axis,new_axis),oldq))
        actual_gaps=[profile.gap(m.mix(d.p('lowerarm_l'),d.p('hand_l'),t),3.8) for t in (0,.25,.5,.75,1)]
        row['pairedClearance']={'blend':weight,'requestedWristFrontShiftCm':frontshift,
            'actualWristShiftCm':math.dist(d.p('hand_l'),w),'chosenElbowPlaneTurnDegrees':choice[3],
            'forearmToGiGuideCm':actual_gaps,'minimumForearmToGiGuideCm':min(actual_gaps),
            'actualElbowCm':d.p('lowerarm_l'),'actualWristCm':d.p('hand_l'),
            'reachResidualCm':solved['reachResidualCm'],'guideIsRuntimeCollisionProof':False}
        # Keep the already acquired control on this same corrected wrist.
        for side,sg in (('r',-1),('l',1)):
            acquisition=m.smooth(frame,85,115) if side=='r' else m.smooth(frame,140,175)
            if acquisition<=0:continue
            center=m.add(d.p('hand_l'),m.mul(new_axis,-.5 if side=='l' else -4.0))
            pole=m.add(m.add(a.p('spine_03'),m.mul(al,sg*21)),m.mul(af,3))
            contact=base.grip_hand(a,side,geometry[side],center,new_axis,m.mul(al,sg),cuff_radius,acquisition,
                m.mix(a.p('lowerarm_'+side),pole,acquisition))
            contact.update(kind='paired_wrist_grip',acquisitionWeight=acquisition)
            row['contacts'].append(contact)
    for role,pose in poses.items():
        allowed={'upperarm_l','lowerarm_l','hand_l'} if role=='Defender' else {'thigh_r','calf_r','foot_r'}|{
            side_name+'_'+side for side in ('l','r') for side_name in ('upperarm','lowerarm','hand')}
        if role=='Attacker':allowed|={f'{finger}_{j:02}_{side}' for finger in ('index','middle','ring','pinky','thumb') for j in (1,2,3) for side in ('l','r')}
        base.check(pose.changed<=allowed,'Unexpected bone changed in paired clearance layer')
        for bone in ('root','pelvis','thigh_l','thigh_r'):
            base.check(math.dist(pose.p(bone),old[role].p(bone))<.0001,'Root/pelvis/hip moved')
        if frame<=90 or frame>=195:base.check(pose.keys==old[role].keys,'Preserved opening/finish changed')
    if frame>=175:
        for bone in ('thigh_r','calf_r','foot_r'):
            base.check(a.keys[bone]==old['Attacker'].keys[bone],'Original landing changed')
    for label,point in [('footCm',a.p('foot_r')),('toeCm',a.p('ball_r')),
                        ('wristCm',d.p('hand_l')),('elbowCm',d.p('lowerarm_l'))]:
        if label in PREVIOUS:STEPS[label]=max(STEPS[label],math.dist(point,PREVIOUS[label]))
        PREVIOUS[label]=point
    for bone in ('thigh_r','calf_r','foot_r'):
        q=a.q(bone)
        if bone in PREVIOUS:
            angle=math.degrees(2*math.acos(m.clamp(abs(m.dot(q,PREVIOUS[bone])),-1,1)))
            STEPS['legRotationDegrees']=max(STEPS['legRotationDegrees'],angle)
        PREVIOUS[bone]=q
    row['capturedSleeveLineCm']=[d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l')]
    row['attackerTorsoLineCm']=[a.p(n) for n in ('pelvis','spine_04','neck_01','head')]
    if 95<=frame<=195:SAMPLES.append(row)
    return row


def main():
    global GUIDES,INPUTS
    os.environ.setdefault('JQ_ARMBAR_FIX_VERSION','f7');tag=os.environ['JQ_ARMBAR_FIX_VERSION']
    base.check(tag not in ('f2','f3','f4','f5','f6'),'Preserve previous corrections')
    base.check(os.environ.get('JQ_ARMBAR_RUN')=='1','Explicit activation absent')
    base.SAMPLES=(0,85,95,100,110,115,122,130,140,150,160,170,175,180,190,195,210,269)
    # The authorized passing leg may move below the hip; all other original
    # position guards remain in force. Earlier stages retain the default list.
    base.PRESERVED_POSITION_BONES=('root','pelvis','thigh_l','thigh_r','calf_l','foot_l')
    input_dir=base.EVIDENCE/('retarget-fix-'+tag+'-inputs')
    base.check(not input_dir.exists(),'Preserve previous surface export');input_dir.mkdir()
    body=base.read(base.BODY_EXPORT)
    face_path=base.ROOT/'Evidence/face-skin-input-export-v1/target-face.json'
    base.check(base.sha(face_path)=='d9e7cd40e943c6c3fcb6eae1fb63eedaa91d9212eac19db2ba32d260cabade33','Head reference changed')
    face=base.read(face_path)
    face_file=base.ROOT/'Content'/(base.PLAN['renderAppearance']['faceMesh'][6:].split('.')[0]+'.uasset')
    base.check(base.sha(face_file)=='44474613f0a611ed6e33cb38fe3951212352bf641e579e7026479817d861e377','Head mesh no longer matches cached input')
    outfit_path=base.ROOT/'Evidence/skin-input-export-v1/hip-outfit.json'
    mapping=base.ROOT/'Evidence/outfit-render-md-topology-v1/render-to-mesh-description.npz'
    base.check(base.sha(outfit_path)=='add70575ba09625fe79ef9fcf14e5e38e8297aeb575e111d9c7715c39e2b52ab','Native outfit weights changed')
    base.check(base.sha(mapping)=='74e9665a1dc2e81d0c5bb3015a45c7d25e7f16af76c30e9d98d287907310186e','Native vertex mapping changed')
    original_md=base.read(base.ROOT.parent/'PackARender_20261110/Evidence/variant-reload/mesh-description.json')
    readback_dir=Path(os.environ['JQ_ARMBAR_GI_READBACK']).resolve()
    readback=base.read(readback_dir/'report.json')
    base.check(readback['status']=='current_native_gi_surface_exported_read_only','Current gi readback incomplete')
    base.check(readback['mesh']==base.PLAN['renderAppearance']['defenderOutfit'],'Wrong current gi identity')
    base.check(not readback['changedProtectedFiles'] and not readback['newNativeFiles'],'Readback preservation failed')
    base.check(base.sha(readback['meshAssetFile'])==readback['meshAssetSha256'],'Current gi asset changed since readback')
    current_path=Path(readback['meshDescription'])
    base.check(current_path.parent==readback_dir and base.sha(current_path)==readback['meshDescriptionSha256'],'Current gi surface changed')
    outfit,proof=mapped_outfit(base.read(outfit_path),original_md,base.read(current_path),mapping)
    GUIDES=BodyGuides(body,face,outfit)
    INPUTS={'currentGiExport':str(current_path),'currentGiExportSha256':base.sha(current_path),
        'readbackReport':str(readback_dir/'report.json'),'readbackReportSha256':base.sha(readback_dir/'report.json'),
        'nativeGiWeightMapping':proof,'nativeGuideGeometry':GUIDES.info}
    base.write(input_dir/'surface-provenance.json',INPUTS)
    original_read,original_write=base.read,base.write
    source_path=base.EVIDENCE/'retarget-fix-f6/report.json';source=base.read(source_path)
    base.check(source['status']=='retarget_authored_pending_fresh_reload_and_contact_review','F6 incomplete')
    def read(path):
        if Path(path)==base.EVIDENCE/'retarget-fix-f3/report.json':return source
        return original_read(path)
    def write(path,value):
        if Path(path).name=='plan.json':
            value['inspectionCameras']={'front':{'position':[-250,-100,210],'aim':[15,-45,50]},
                'side':{'position':[290,-250,245],'aim':[30,-35,45]}}
            value['nativeSolveRevision']='F7: wider passing leg and paired wrist/forearm outside current native gi'
        if Path(path).name=='report.json':
            value.update(baseCorrection='f6',sourceNativeReport=str(source_path),sourceNativeReportSha256=base.sha(source_path),
                nativeSolveRevision='F7 current native gi clearance and reference-visible extended pass',
                parentRootHipLegMotionUnchanged=False,parentRootHipAndLeftLegMotionUnchanged=True,
                rightLegChangedWindowFrames=[91,174],originalLandingPreservedFromFrame=175,
                fullPairFinishPreservedFromFrame=195,additionalSpineFlexionDegrees=0,
                frameByFramePassAndContact=SAMPLES,maximumAdjacentSteps=dict(STEPS),surfaceInputs=INPUTS,
                sourceHelpers={name:base.sha(base.HERE/name) for name in
                    ('native_pass_clearance_fix.py','native_contact_fix.py','contact_math.py','contact_surfaces.py')})
            value.pop('addedSpineFlexionDegrees',None)
            if value.get('status')=='retarget_authored_pending_fresh_reload_and_contact_review':
                target=base.load_exact(base.PLAN['target']['bodyMesh'],base.unreal.SkeletalMesh);names=base.hierarchy(target)
                donors={r['role']:r for r in source['moves'][0]['roles']};maximum=0.
                for role in value['moves'][0]['roles']:
                    old=base.load_exact(donors[role['role']]['outputAnimation'],base.unreal.AnimSequence)
                    new=base.load_exact(role['outputAnimation'],base.unreal.AnimSequence)
                    for frame in (0,85,195,210,269):
                        oldpose=base.pose_at(old,target,frame/30.,retarget=False);newpose=base.pose_at(new,target,frame/30.,retarget=False)
                        for bone in names:
                            a=base.unreal.AnimPoseExtensions.get_bone_pose(oldpose,bone,base.unreal.AnimPoseSpaces.WORLD)
                            b=base.unreal.AnimPoseExtensions.get_bone_pose(newpose,bone,base.unreal.AnimPoseSpaces.WORLD)
                            maximum=max(maximum,math.dist(base.vector(a.translation),base.vector(b.translation)))
                value['preservedOpeningAndFinishNativeReadbackCm']=maximum
                if maximum>.001:value['status']='failed_preserved_finish_readback'
        original_write(path,value)
    base.read=read;base.write=write;base.solve_pair=solve_pair;base.main()


if __name__=='__main__':
    try:main()
    except Exception as error:
        out=base.EVIDENCE/('retarget-fix-'+os.environ.get('JQ_ARMBAR_FIX_VERSION','f7')+'-inputs')/'preflight-failure.json'
        if out.parent.is_dir() and not out.exists():base.write(out,{'status':'failed_surface_preflight','error':repr(error),'traceback':traceback.format_exc()})
        base.unreal.log_error(traceback.format_exc());base.unreal.SystemLibrary.quit_editor()
