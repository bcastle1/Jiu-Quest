"""F4: paired, length-preserving arm/hand contact and controlled torso flexion.

This is an explicit native authoring revision, not unchanged retargeted motion.
Read-only cached native body skin supplies palm/finger offsets. The navy cuff is
an anatomical cylinder approximation; fresh native views must verify it.
No actor parent, hip, leg, bone translation, scale, source clip or prior attempt
is changed. All output packages have a new correction namespace.
"""
from pathlib import Path
import copy
import json
import math
import os
import re
import sys
import traceback
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import hierarchy,load_exact,pose_at,timing,vector,quat,rotation_distance
import contact_math as m

BODY_EXPORT=ROOT/'Evidence/skin-input-export-v1/target-body.json'
BODY_EXPORT_SHA='f1c0e47dcd229d5ef90c6f33212ebf9174c0b02abc9879125e09c5024308a6fc'
BODY_ASSET_SHA='c9edbfb5a37ccb728641adbb31590185b682332d2f0e50e5e52aa1ec4d47b85a'
SAMPLES=(0,60,85,120,122,150,180,210,240,269)
PRESERVED_POSITION_BONES=('root','pelvis','thigh_l','thigh_r','calf_l','calf_r','foot_l','foot_r')


def native_keys(pose,names):
    out={}
    for name in names:
        t=unreal.AnimPoseExtensions.get_bone_pose(pose,name,unreal.AnimPoseSpaces.LOCAL)
        out[name]=vector(t.translation)+quat(t.rotation)+vector(t.scale3d)
    return out


def torso_frame(pose):
    up=m.unit(m.sub(pose.p('neck_01'),pose.p('pelvis')))
    lateral=m.unit(m.sub(pose.p('upperarm_l'),pose.p('upperarm_r')))
    front=m.unit(m.cross(up,lateral))
    return up,lateral,front


def grip_hand(pose,side,g,center,axis,radial,radius,weight,pole):
    """Place actual palm skin around one shared cuff; then curl skin pads around it."""
    hand='hand_'+side
    old=pose.clone();radial=m.unit(m.project(radial,axis))
    direction=m.unit(m.cross(axis,radial))
    if side=='r':direction=m.mul(direction,-1)
    inward=m.mul(radial,-1)
    desiredq=m.frame_rotation(g['forward'],g['normal'],direction,inward)
    palm=m.add(center,m.mul(radial,radius+.25))
    desiredw=m.sub(palm,m.rotate(desiredq,g['palmSkinLocalCm']))
    target=m.mix(pose.p(hand),desiredw,weight)
    endq=m.slerp(pose.q(hand),desiredq,weight)
    result=m.limb(pose,'upperarm_'+side,'lowerarm_'+side,hand,target,pole,endq)
    fingers=[]
    for finger in ('index','middle','ring','pinky','thumb'):
        one,two,three=[f'{finger}_{j:02}_{side}' for j in (1,2,3)]
        base=pose.p(one);relative=m.sub(base,center);along=m.dot(relative,axis)
        finger_center=m.add(center,m.mul(axis,along))
        # Wrap around the cylinder on the same surface occupied by this palm.
        angle=math.radians(87 if finger!='thumb' else -32)
        tangent=direction if finger!='thumb' else m.mul(direction,-1)
        if finger=='thumb':angle=abs(angle)
        far_radial=m.unit(m.add(m.mul(radial,math.cos(angle)),m.mul(tangent,math.sin(angle))))
        far_tangent=m.unit(m.add(m.mul(radial,-math.sin(angle)),m.mul(tangent,math.cos(angle))))
        fit=g['fingers'][finger]
        fingerq=m.frame_rotation(fit['distalAxis'],fit['padNormal'],far_tangent,m.mul(far_radial,-1))
        pad=m.add(finger_center,m.mul(far_radial,radius+.25))
        desired=m.sub(pad,m.rotate(fingerq,fit['padLocalCm']))
        current=pose.p(three);q=m.slerp(pose.q(three),fingerq,weight)
        fingerpole=m.add(base,m.mul(radial,4))
        solved=m.limb(pose,one,two,three,m.mix(current,desired,weight),fingerpole,q,.995)
        actualpad=pose.point(three,fit['padLocalCm'])
        distance=m.length(m.project(m.sub(actualpad,center),axis))-radius
        fingers.append({'finger':finger,'padWorldCm':actualpad,'cuffCylinderGapCm':distance,'reachResidualCm':solved['reachResidualCm']})
    result.update(side=side,weight=weight,actualPalmWorldCm=pose.point(hand,g['palmSkinLocalCm']),
        intendedPalmWorldCm=palm,palmResidualCm=m.length(m.sub(pose.point(hand,g['palmSkinLocalCm']),palm)),
        cuffCenterCm=center,cuffRadiusCm=radius,fingerPads=fingers,
        contactAccepted=False,cuffSurface='body radius plus cloth allowance; requires rendered sleeve review')
    return result


def flat_contact(pose,side,g,palm,normal,forward,pole,weight,open_fingers=False):
    hand='hand_'+side;q=m.frame_rotation(g['forward'],g['normal'],forward,normal)
    wrist=m.sub(palm,m.rotate(q,g['palmSkinLocalCm']))
    result=m.limb(pose,'upperarm_'+side,'lowerarm_'+side,hand,m.mix(pose.p(hand),wrist,weight),pole,m.slerp(pose.q(hand),q,weight))
    if open_fingers:
        for finger in ('index','middle','ring','pinky'):
            for j in (1,2,3):
                bone=f'{finger}_{j:02}_{side}'
                axis=(m.sub(pose.p(f'{finger}_{j+1:02}_{side}'),pose.p(bone)) if j<3
                      else m.rotate(pose.q(bone),g['fingers'][finger]['distalAxis']))
                desired=m.rotate(pose.q(hand),g['forward'])
                pose.setq(bone,m.qmul(m.align(axis,desired),pose.q(bone)),weight)
    return result


def solve_pair(poses,geometry,frame,cuff_radius):
    a,d=poses['Attacker'],poses['Defender'];report={'frame':frame,'contacts':[]}
    opening=1-m.smooth(frame,45,85)
    late=m.smooth(frame,125,210)
    # Reference remains seated at isolation and keeps the torso raised at finish.
    # A 25-degree distributed flexion is a first native visual bracket, not mocap.
    flex=math.radians(25)*late
    if flex:
        up,lateral,front=torso_frame(a)
        bendaxis=m.cross(up,[0,0,1])
        bendaxis=m.unit(bendaxis) if m.length(bendaxis)>.001 else m.mul(lateral,-1)
        for bone,fraction in (('spine_01',.28),('spine_02',.27),('spine_03',.25),('spine_04',.20)):
            a.setq(bone,m.qmul(m.axisq(bendaxis,flex*fraction),a.q(bone)))
    report['attackerAddedSpineFlexionDegrees']=math.degrees(flex)
    au,al,af=torso_frame(a);du,dl,df=torso_frame(d)
    # Early reference has two chest posts and navy lapel grips. Surface offsets
    # are anatomical guides; reach residuals and native images decide acceptance.
    if opening>1e-6:
        for side,sg in (('l',1),('r',-1)):
            chest=m.add(m.add(d.p('spine_05'),m.mul(dl,sg*7)),m.mul(df,11))
            result=flat_contact(a,side,geometry[side],chest,m.mul(df,-1),du,
                m.add(a.p('upperarm_'+side),m.mul(al,sg*15)),opening,True)
            report['contacts'].append({'kind':'opening_chest_post','side':side,**result})
            collar=m.add(m.add(m.add(a.p('neck_01'),m.mul(au,-5)),m.mul(al,sg*6)),m.mul(af,8))
            result=flat_contact(d,side,geometry[side],collar,m.mul(af,-1),au,
                m.add(d.p('upperarm_'+side),m.mul(dl,sg*12)),opening)
            report['contacts'].append({'kind':'opening_lapel','side':side,**result})
    # After the shared wrist is isolated, lift its entire continuous sleeve
    # above the attacker torso and keep the elbow on the front of the hip.
    active=m.smooth(frame,125,195)
    if active>1e-6:
        shoulder=d.p('upperarm_l');baseline=d.p('hand_l');oldq=d.q('hand_l')
        lower_sternum=m.add(a.p('spine_04'),m.mul(af,16))
        desired=m.mix(baseline,lower_sternum,active)
        hip_front=m.add(m.add(a.p('pelvis'),m.mul(af,14)),m.mul(au,7))
        target=m.limb(d,'upperarm_l','lowerarm_l','hand_l',desired,hip_front,None,.992)
        arm_axis=m.unit(m.sub(d.p('hand_l'),d.p('lowerarm_l')))
        palmnormal=m.project(af,arm_axis)
        if m.length(palmnormal)<.01:palmnormal=m.project([0,0,1],arm_axis)
        capturedq=m.frame_rotation(geometry['l']['forward'],geometry['l']['normal'],arm_axis,m.unit(palmnormal))
        d.setq('hand_l',m.slerp(oldq,capturedq,active))
        target.update(kind='captured_arm',hipFulcrumCm=hip_front,
            elbowToHipFulcrumCm=m.length(m.sub(d.p('lowerarm_l'),hip_front)),contactAccepted=False)
        report['contacts'].append(target)
        wrist=d.p('hand_l')
        for side,sg in (('l',1),('r',-1)):
            # Stagger the hands along the same wrist/cuff, avoiding palm-to-palm
            # interlocking. Palm targets use actual exported skin offsets.
            center=m.add(wrist,m.mul(arm_axis,-.5 if side=='l' else -4.0))
            radial=m.mul(al,sg)
            pole=m.add(m.add(a.p('spine_03'),m.mul(al,sg*21)),m.mul(af,3))
            result=grip_hand(a,side,geometry[side],center,arm_axis,radial,cuff_radius,active,pole)
            result['kind']='paired_wrist_grip';report['contacts'].append(result)
        report['capturedSleeveLineCm']=[d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l')]
        report['attackerTorsoLineCm']=[a.p(n) for n in ('pelvis','spine_04','neck_01','head')]
    return report


def main():
    tag=os.environ.get('JQ_ARMBAR_FIX_VERSION','f4')
    check(re.fullmatch(r'f[0-9A-Za-z]+',tag) and tag not in ('f2','f3'),'Fresh correction required')
    folder=OUTPUT+'/RetargetFix/'+tag;evidence=EVIDENCE/('retarget-fix-'+tag)
    check(not evidence.exists(),'Preserve previous correction evidence');evidence.mkdir()
    report={'status':'starting','createdAssets':[],'moves':[],'baseCorrection':'f3','experiment':tag,
        'contactValidated':False,'renderValidated':False,'sourceMotionChangedByNativeAuthoring':True,
        'parentRootHipLegMotionUnchanged':True,'evidenceRoot':str(evidence),'samples':[]}
    before=None
    try:
        check(os.environ.get('JQ_ARMBAR_RUN')=='1','Activation absent')
        check(Path(unreal.Paths.project_dir()).resolve()==ROOT,'Wrong native project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(),'Starting content dirty')
        check(not unreal.EditorAssetLibrary.does_directory_exist(folder),'Preserve existing corrected assets')
        before=snapshot();base=read(EVIDENCE/'retarget-fix-f3/report.json')
        check(base['status']=='retarget_authored_pending_fresh_reload_and_contact_review','F3 incomplete')
        target=load_exact(PLAN['target']['bodyMesh'],unreal.SkeletalMesh);parents=hierarchy(target)
        bodyfile=ROOT/'Content'/((PLAN['target']['bodyMesh'][6:].split('.')[0])+'.uasset')
        check(sha(BODY_EXPORT)==BODY_EXPORT_SHA and sha(bodyfile)==BODY_ASSET_SHA,'Cached native palm skin no longer matches body')
        skin=read(BODY_EXPORT);check(skin['mesh']==target.get_path_name(),'Cached body identity changed')
        geometry=m.hand_geometry(skin);write(evidence/'hand-skin-measurements.json',geometry)
        rows={r['role']:r for r in base['moves'][0]['roles']}
        donors={r:load_exact(v['outputAnimation'],unreal.AnimSequence) for r,v in rows.items()}
        info=timing(donors['Attacker']);check(info==timing(donors['Defender']),'Paired clip timing differs')
        parentmeta=base['moves'][0]['parentMotion'];frames={r:[] for r in rows};changed={r:set() for r in rows}
        report.update(bodySkinSource=str(BODY_EXPORT),bodySkinSha256=BODY_EXPORT_SHA,
            addedSpineFlexionDegrees=25,cuffRadiusCm=3.6,requiredInspectionFrames=list(SAMPLES),
            limitations=['Cuff radius is a 3.6cm authoring cylinder, not a rendered garment surface proof.',
                'Exact reference finger placement is occluded; an anatomically plausible visible wrist wrap is authored.',
                'Opening chest/lapel targets require fresh native visual and reach review.'])
        previous={};maximum_step={r:0. for r in rows};math_error=0.
        for frame in range(info['keys']):
            now=frame/30.;poses={};old={}
            for role,donor in donors.items():
                native=pose_at(donor,target,now,retarget=False)
                parent=m.parent_at(parentmeta,role,now);keys=native_keys(native,parents)
                pose=m.Pose(keys,parents,parent);poses[role]=pose;old[role]=pose.clone()
                if frame in SAMPLES:
                    for bone in ('pelvis','hand_l','hand_r','head'):
                        t=unreal.AnimPoseExtensions.get_bone_pose(native,bone,unreal.AnimPoseSpaces.WORLD)
                        expected=m.add(parent[0],m.rotate(parent[1],vector(t.translation)))
                        math_error=max(math_error,m.length(m.sub(pose.p(bone),expected)))
            sample=solve_pair(poses,geometry,frame,3.6)
            for role,pose in poses.items():
                changed[role].update(pose.changed);frames[role].append(pose.keys)
                for bone in PRESERVED_POSITION_BONES:
                    check(m.length(m.sub(pose.p(bone),old[role].p(bone)))<.001,'Parent/hip/leg position changed')
                for side in ('l','r'):
                    hand=pose.p('hand_'+side);key=(role,side)
                    if key in previous:maximum_step[role]=max(maximum_step[role],m.length(m.sub(hand,previous[key])))
                    previous[key]=hand
            if frame in SAMPLES:
                sample['worldJoints']={r:{b:p.p(b) for b in ('pelvis','head','neck_01','spine_04','upperarm_l','lowerarm_l','hand_l','upperarm_r','lowerarm_r','hand_r')} for r,p in poses.items()}
                report['samples'].append(sample)
        check(math_error<.02,'CPU/native FK mismatch '+str(math_error))
        report.update(maximumNativeFkResidualCm=math_error,maximumAdjacentWristStepCm=maximum_step)
        write(evidence/'report.json',report)
        move={'moveId':PLAN['moveId'],'parentMotion':parentmeta,'roles':[]};report['moves'].append(move)
        for role,donor in donors.items():
            clip=unreal.EditorAssetLibrary.duplicate_asset(donor.get_path_name(),folder+'/'+role+'_Armbar')
            check(isinstance(clip,unreal.AnimSequence),'Duplicate failed');report['createdAssets'].append(clip.get_path_name())
            controller=unreal.AnimSequencerController();controller.set_model(clip.get_editor_property('data_model_interface'))
            controller.open_bracket('Paired native wrist surface and controlled torso correction',False)
            try:
                for bone in sorted(changed[role]):
                    keys=[f[bone] for f in frames[role]]
                    for i in range(1,len(keys)):
                        if m.dot(keys[i-1][3:7],keys[i][3:7])<0:keys[i][3:7]=m.mul(keys[i][3:7],-1)
                    check(controller.set_bone_track_keys(bone,[unreal.Vector(*k[:3]) for k in keys],
                        [unreal.Quat(*k[3:7]) for k in keys],[unreal.Vector(*k[7:10]) for k in keys],False),'Cannot write '+bone)
            finally:controller.close_bracket(False)
            check(timing(clip)==info,'Timing changed')
            maximum={'translationDeltaCm':0.,'scaleDelta':0.,'authoredWorldReadbackCm':0.}
            for frame in SAMPLES:
                p=pose_at(clip,target,frame/30.,retarget=False);expected=m.Pose(frames[role][frame],parents)
                original=pose_at(donor,target,frame/30.,retarget=False)
                for bone in changed[role]:
                    t=unreal.AnimPoseExtensions.get_bone_pose(p,bone,unreal.AnimPoseSpaces.LOCAL)
                    oldt=unreal.AnimPoseExtensions.get_bone_pose(original,bone,unreal.AnimPoseSpaces.LOCAL)
                    world=unreal.AnimPoseExtensions.get_bone_pose(p,bone,unreal.AnimPoseSpaces.WORLD)
                    maximum['translationDeltaCm']=max(maximum['translationDeltaCm'],math.dist(vector(t.translation),vector(oldt.translation)))
                    maximum['scaleDelta']=max(maximum['scaleDelta'],math.dist(vector(t.scale3d),vector(oldt.scale3d)))
                    maximum['authoredWorldReadbackCm']=max(maximum['authoredWorldReadbackCm'],math.dist(vector(world.translation),expected.p(bone)))
            check(maximum['translationDeltaCm']<.001 and maximum['scaleDelta']<.001 and maximum['authoredWorldReadbackCm']<.05,'Native write/readback changed solve: '+str(maximum))
            check(unreal.EditorAssetLibrary.save_loaded_asset(clip,False),'Cannot save new clip')
            move['roles'].append({**rows[role],'outputAnimation':clip.get_path_name(),'outputTiming':timing(clip),
                'baseContactClip':donor.get_path_name(),'writtenRotationTracks':sorted(changed[role]),'contactCorrectionReadback':maximum})
        derived=copy.deepcopy(PLAN);derived.update(evidenceRoot=str(evidence),correctionBase=str(PLAN_PATH),correctionVersion=tag)
        derived['renderAppearance']['attackerOutfit']=derived['renderAppearance']['defenderOutfit']
        derived['renderAppearance']['note']='Use existing normal AthleticNapeV1 gi for both grounded roles; standing-only tail variant removed from this draft.'
        write(evidence/'plan.json',derived)
        report['status']='retarget_authored_pending_fresh_reload_and_contact_review'
    except Exception as error:
        report.update(status='failed_preserve_correction_outputs',error=repr(error),traceback=traceback.format_exc());unreal.log_error(str(error))
    finally:
        if before is not None:
            after=snapshot();report['changedProtectedFiles']=[p for p,h in before.items() if after.get(p)!=h]
            report['unexpectedNewFiles']=[p for p in after if p not in before and not p.startswith('Content/'+folder[6:]+'/')]
            if report['changedProtectedFiles'] or report['unexpectedNewFiles']:report['status']='failed_preservation'
        write(evidence/'report.json',report);unreal.log('ARMBAR_CONTACT_FIX='+report['status']);unreal.SystemLibrary.quit_editor()


if __name__=='__main__':main()
