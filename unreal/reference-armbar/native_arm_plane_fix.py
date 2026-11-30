"""Create new clips with source geometric elbow planes and unchanged wrist transforms.

The f2 source-contact IK solve supplies wrist locations. At every original key,
rotate each upperarm subtree about its shoulder-to-wrist line, then compensate
the hand local rotation. No bone translations, scales, lengths or scene parents
change. Earlier retarget attempts remain untouched.
"""
from pathlib import Path
import copy
import math
import os
import re
import sys
import traceback
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import *
from native_retarget_fix import elbow_angle


def sub(a,b): return [x-y for x,y in zip(a,b)]
def dot(a,b): return sum(x*y for x,y in zip(a,b))
def cross(a,b): return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
def length(a): return math.sqrt(dot(a,a))
def unit(a): return [x/length(a) for x in a]
def perpendicular(a,axis):
    projection = dot(a,axis)
    return [a[i]-projection*axis[i] for i in range(3)]
def normalized(q):
    values=quat(q); norm=math.sqrt(dot(values,values))
    return unreal.Quat(*[v/norm for v in values])
def position(pose,bone):
    return vector(unreal.AnimPoseExtensions.get_bone_pose(pose,bone,unreal.AnimPoseSpaces.WORLD).translation)
def global_pose(pose,bone):
    return unreal.AnimPoseExtensions.get_bone_pose(pose,bone,unreal.AnimPoseSpaces.WORLD)


def main():
    tag=os.environ.get('JQ_ARMBAR_FIX_VERSION','f3')
    check(re.fullmatch(r'f[0-9A-Za-z]+',tag) and tag!='f2','Fresh correction version required')
    folder, evidence = OUTPUT+'/RetargetFix/'+tag, EVIDENCE/('retarget-fix-'+tag)
    check(not evidence.exists(),'Preserve prior correction evidence')
    evidence.mkdir()
    report={'status':'starting','createdAssets':[],'moves':[], 'contactValidated':False,'renderValidated':False,
        'experiment':tag,'baseCorrection':'f2','geometricElbowPlaneCorrection':True,
        'sourceImportReused':True,'boneTranslationsAndScalesUnchanged':True,'evidenceRoot':str(evidence)}
    before=None
    try:
        check(os.environ.get('JQ_ARMBAR_RUN')=='1','Activation absent')
        check(Path(unreal.Paths.project_dir()).resolve()==ROOT,'Wrong native project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(),'Starting content dirty')
        check(not unreal.EditorAssetLibrary.does_directory_exist(folder),'Fresh correction assets required')
        before=snapshot()
        base=read(EVIDENCE/'retarget-fix-f2'/'report.json')
        check(base['status']=='retarget_authored_pending_fresh_reload_and_contact_review','Contact solve incomplete')
        target=load_exact(PLAN['target']['bodyMesh'],unreal.SkeletalMesh)
        parents=hierarchy(target)
        move={'moveId':PLAN['moveId'],'parentMotion':base['moves'][0]['parentMotion'],'roles':[]}
        report['moves'].append(move)
        for original in base['moves'][0]['roles']:
            role=original['role']
            donor=load_exact(original['outputAnimation'],unreal.AnimSequence)
            source=load_exact(original['sourceAnimation'],unreal.AnimSequence)
            source_mesh=load_exact(original['sourceMesh'],unreal.SkeletalMesh)
            info=timing(donor)
            clip=unreal.EditorAssetLibrary.duplicate_asset(donor.get_path_name(),folder+'/'+role+'_Armbar')
            check(isinstance(clip,unreal.AnimSequence),'Cannot duplicate contact-solved clip')
            report['createdAssets'].append(clip.get_path_name())
            tracks={name:[] for name in ('upperarm_l','hand_l','upperarm_r','hand_r')}
            last_pole={}
            held_straight=[]
            for frame in range(info['keys']):
                now=frame/30.
                pose=pose_at(donor,target,now,retarget=False)
                src=pose_at(source,source_mesh,now)
                for side in ('l','r'):
                    upper,lower,hand=['%s_%s'%(bone,side) for bone in ('upperarm','lowerarm','hand')]
                    shoulder,elbow,wrist=[position(pose,bone) for bone in (upper,lower,hand)]
                    source_points=[position(src,original['semanticNames'][bone]) for bone in (upper,lower,hand)]
                    axis=unit(sub(wrist,shoulder))
                    current=perpendicular(sub(elbow,shoulder),axis)
                    source_axis=unit(sub(source_points[2],source_points[0]))
                    source_bend=perpendicular(sub(source_points[1],source_points[0]),source_axis)
                    if length(source_bend)>.5:
                        desired=perpendicular(unit(source_bend),axis)
                        last_pole[side]=unit(desired)
                    else:
                        fallback=current if length(current)>.01 else cross(axis,[1.,0.,0.])
                        if length(fallback)<.01:
                            fallback=cross(axis,[0.,1.,0.])
                        desired=perpendicular(last_pole.get(side,unit(fallback)),axis)
                        held_straight.append({'frame':frame,'side':side})
                    if length(current)<.01 or length(desired)<.01:
                        angle=0.
                    else:
                        current,desired=unit(current),unit(desired)
                        angle=math.atan2(dot(axis,cross(current,desired)),max(-1.,min(1.,dot(current,desired))))
                    half=angle*.5
                    rotation=unreal.Quat(*[x*math.sin(half) for x in axis],math.cos(half))
                    upper_world=global_pose(pose,upper)
                    lower_world=global_pose(pose,lower)
                    hand_world=global_pose(pose,hand)
                    upper_parent_world=global_pose(pose,parents[upper])
                    upper_local=unreal.AnimPoseExtensions.get_bone_pose(pose,upper,unreal.AnimPoseSpaces.LOCAL)
                    hand_local=unreal.AnimPoseExtensions.get_bone_pose(pose,hand,unreal.AnimPoseSpaces.LOCAL)
                    upper_q=normalized(upper_parent_world.rotation.inversed()*rotation*upper_world.rotation)
                    check(parents[hand]==lower,'Hand parent is not lowerarm; correction needs adaptation')
                    hand_q=normalized((rotation*lower_world.rotation).inversed()*hand_world.rotation)
                    for bone,local,q in ((upper,upper_local,upper_q),(hand,hand_local,hand_q)):
                        values=quat(q)
                        if tracks[bone] and dot(tracks[bone][-1]['rotation'],values)<0:
                            values=[-x for x in values]
                        tracks[bone].append({'translation':vector(local.translation),'rotation':values,'scale':vector(local.scale3d)})
            controller=unreal.AnimSequencerController()
            controller.set_model(clip.get_editor_property('data_model_interface'))
            controller.open_bracket('Preserve contacts and match geometric elbow plane',False)
            try:
                for bone,keys in tracks.items():
                    check(controller.set_bone_track_keys(bone,[unreal.Vector(*k['translation']) for k in keys],
                        [unreal.Quat(*k['rotation']) for k in keys],[unreal.Vector(*k['scale']) for k in keys],False),'Cannot write '+bone)
            finally:
                controller.close_bracket(False)
            check(timing(clip)==info,'Plane correction changed timing')
            maximum={'wristPositionDeltaCm':0.,'wristRotationDistance':0.,'rootPelvisPositionDeltaCm':0.,
                'boneTranslationDeltaCm':0.,'boneScaleDelta':0.,'adjacentElbowComponentStepCm':0.}
            samples=[]
            previous={}
            for frame in range(info['keys']):
                now=frame/30.
                old_pose=pose_at(donor,target,now,retarget=False)
                new_pose=pose_at(clip,target,now,retarget=False)
                for side in ('l','r'):
                    hand='hand_'+side
                    a,b=global_pose(old_pose,hand),global_pose(new_pose,hand)
                    maximum['wristPositionDeltaCm']=max(maximum['wristPositionDeltaCm'],math.dist(vector(a.translation),vector(b.translation)))
                    maximum['wristRotationDistance']=max(maximum['wristRotationDistance'],rotation_distance(quat(a.rotation),quat(b.rotation)))
                    elbow=position(new_pose,'lowerarm_'+side)
                    if side in previous:
                        maximum['adjacentElbowComponentStepCm']=max(maximum['adjacentElbowComponentStepCm'],math.dist(elbow,previous[side]))
                    previous[side]=elbow
                for bone in ('root','pelvis'):
                    maximum['rootPelvisPositionDeltaCm']=max(maximum['rootPelvisPositionDeltaCm'],math.dist(position(old_pose,bone),position(new_pose,bone)))
                for bone in tracks:
                    a=unreal.AnimPoseExtensions.get_bone_pose(old_pose,bone,unreal.AnimPoseSpaces.LOCAL)
                    b=unreal.AnimPoseExtensions.get_bone_pose(new_pose,bone,unreal.AnimPoseSpaces.LOCAL)
                    maximum['boneTranslationDeltaCm']=max(maximum['boneTranslationDeltaCm'],math.dist(vector(a.translation),vector(b.translation)))
                    maximum['boneScaleDelta']=max(maximum['boneScaleDelta'],math.dist(vector(a.scale3d),vector(b.scale3d)))
                if frame in (0,60,120,150,210,269):
                    src=pose_at(source,source_mesh,now)
                    points={label:{bone:position(pose, original['semanticNames'][bone] if label=='source' else bone)
                        for bone in ('root','pelvis','upperarm_l','lowerarm_l','hand_l','upperarm_r','lowerarm_r','hand_r','foot_l','foot_r','ball_l','ball_r')}
                        for label,pose in (('source',src),('target',new_pose))}
                    samples.append({'frame':frame,**points,
                        'residualCm':{bone:math.dist(points['source'][bone],points['target'][bone]) for bone in points['source']},
                        'elbowPoleDegrees':{side:elbow_angle(points['source'],points['target'],side) for side in ('l','r')}})
            check(maximum['wristPositionDeltaCm']<.05 and maximum['wristRotationDistance']<.001,
                'Geometric correction moved wrist contacts/orientation: '+str(maximum))
            check(maximum['rootPelvisPositionDeltaCm']<.001 and maximum['boneTranslationDeltaCm']<.001 and maximum['boneScaleDelta']<.001,
                'Geometric correction changed root, pelvis or bone lengths')
            check(unreal.EditorAssetLibrary.save_loaded_asset(clip,False),'Cannot save new geometric correction clip')
            move['roles'].append({**original,'outputAnimation':clip.get_path_name(),'outputTiming':timing(clip),
                'sourceContactSolvedClip':donor.get_path_name(),'writtenRotationTracks':list(tracks),
                'geometricCorrectionReadback':maximum,'nearStraightSourcePoleHeld':held_straight,'samples':samples})
            write(evidence/'report.json',report)
        derived=copy.deepcopy(PLAN)
        derived.update(evidenceRoot=str(evidence),correctionBase=str(PLAN_PATH),correctionVersion=tag)
        write(evidence/'plan.json',derived)
        report['status']='retarget_authored_pending_fresh_reload_and_contact_review'
    except Exception as error:
        report.update(status='failed_preserve_correction_outputs',error=repr(error),traceback=traceback.format_exc())
        unreal.log_error(str(error))
    finally:
        if before is not None:
            after=snapshot()
            report['changedProtectedFiles']=[p for p,h in before.items() if after.get(p)!=h]
            report['unexpectedNewFiles']=[p for p in after if p not in before and not p.startswith('Content/'+folder[6:]+'/')]
            if report['changedProtectedFiles'] or report['unexpectedNewFiles']:report['status']='failed_preservation'
        write(evidence/'report.json',report)
        unreal.log('ARMBAR_ARM_PLANE_FIX='+report['status'])
        unreal.SystemLibrary.quit_editor()


if __name__=='__main__':
    main()
