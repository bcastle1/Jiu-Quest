"""F5 contact trial: extended captured arm over the hip and physical opening sides.

Reuses f4's native skin measurement, immutable-input checks and clip writer.
F4 files and output remain unchanged; this defines a separate paired solve.
"""
from pathlib import Path
import math
import os
import sys
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import native_contact_fix as base
m=base.m


def solve_pair(poses,geometry,frame,cuff_radius):
    a,d=poses['Attacker'],poses['Defender']
    report={'frame':frame,'contacts':[],'revision':'f5_extended_captured_arm_physical_opening_sides'}
    opening=1-m.smooth(frame,45,85);late=m.smooth(frame,125,210)
    flex=math.radians(25)*late
    if flex:
        up,lateral,front=base.torso_frame(a);axis=m.cross(up,[0,0,1])
        axis=m.unit(axis) if m.length(axis)>.001 else m.mul(lateral,-1)
        for bone,fraction in (('spine_01',.28),('spine_02',.27),('spine_03',.25),('spine_04',.20)):
            a.setq(bone,m.qmul(m.axisq(axis,flex*fraction),a.q(bone)))
    report['attackerAddedSpineFlexionDegrees']=math.degrees(flex)
    au,al,af=base.torso_frame(a);du,dl,df=base.torso_frame(d)
    if opening>1e-6:
        for side,sg in (('l',1),('r',-1)):
            # The athletes face opposite ways in mount. Select the nearby
            # physical collar/chest side, not the other actor's L/R bone name.
            chestside=1 if m.dot(m.sub(a.p('upperarm_'+side),d.p('spine_05')),dl)>=0 else -1
            chest=m.add(m.add(d.p('spine_05'),m.mul(dl,chestside*7)),m.mul(df,11))
            pole=m.add(a.p('upperarm_'+side),m.mul(al,sg*15))
            result=base.flat_contact(a,side,geometry[side],chest,m.mul(df,-1),du,
                m.mix(a.p('lowerarm_'+side),pole,opening),opening,True)
            report['contacts'].append({'kind':'opening_chest_post','side':side,'targetPhysicalSide':chestside,**result})
            collarside=1 if m.dot(m.sub(d.p('upperarm_'+side),a.p('neck_01')),al)>=0 else -1
            collar=m.add(m.add(m.add(a.p('neck_01'),m.mul(au,-5)),m.mul(al,collarside*6)),m.mul(af,8))
            pole=m.add(d.p('upperarm_'+side),m.mul(dl,sg*12))
            result=base.flat_contact(d,side,geometry[side],collar,m.mul(af,-1),au,
                m.mix(d.p('lowerarm_'+side),pole,opening),opening)
            report['contacts'].append({'kind':'opening_lapel','side':side,'targetPhysicalSide':collarside,**result})
    active=m.smooth(frame,125,195)
    if active>1e-6:
        shoulder=d.p('upperarm_l');baseline=d.p('hand_l');oldq=d.q('hand_l')
        lower_sternum=m.add(a.p('spine_04'),m.mul(af,16))
        desired=m.mix(baseline,lower_sternum,active)
        chain=m.length(m.sub(d.p('lowerarm_l'),shoulder))+m.length(m.sub(baseline,d.p('lowerarm_l')))
        # Armlock geometry requires extension, not just two palms meeting a
        # folded arm. Ease toward 99% of the actual native chain length.
        radius=m.length(m.sub(desired,shoulder))
        radius=radius*(1-active)+chain*.99*active
        desired=m.add(shoulder,m.mul(m.unit(m.sub(desired,shoulder)),radius))
        hip_front=m.add(m.add(a.p('pelvis'),m.mul(af,14)),m.mul(au,7))
        pole=m.mix(d.p('lowerarm_l'),hip_front,active)
        target=m.limb(d,'upperarm_l','lowerarm_l','hand_l',desired,pole,None,.995)
        arm_axis=m.unit(m.sub(d.p('hand_l'),d.p('lowerarm_l')))
        palmnormal=m.project(af,arm_axis)
        if m.length(palmnormal)<.01:palmnormal=m.project([0,0,1],arm_axis)
        capturedq=m.frame_rotation(geometry['l']['forward'],geometry['l']['normal'],arm_axis,m.unit(palmnormal))
        d.setq('hand_l',m.slerp(oldq,capturedq,active))
        target.update(kind='captured_arm',hipFulcrumCm=hip_front,
            elbowToHipFulcrumCm=m.length(m.sub(d.p('lowerarm_l'),hip_front)),contactAccepted=False,
            extensionBlend=active,finishExtensionConstraint=.99)
        report['contacts'].append(target)
        wrist=d.p('hand_l')
        for side,sg in (('l',1),('r',-1)):
            center=m.add(wrist,m.mul(arm_axis,-.5 if side=='l' else -4.0))
            pole=m.add(m.add(a.p('spine_03'),m.mul(al,sg*21)),m.mul(af,3))
            result=base.grip_hand(a,side,geometry[side],center,arm_axis,m.mul(al,sg),cuff_radius,active,
                m.mix(a.p('lowerarm_'+side),pole,active))
            result['kind']='paired_wrist_grip';report['contacts'].append(result)
        report['capturedSleeveLineCm']=[d.p(n) for n in ('upperarm_l','lowerarm_l','hand_l')]
        report['attackerTorsoLineCm']=[a.p(n) for n in ('pelvis','spine_04','neck_01','head')]
    return report


def main():
    os.environ.setdefault('JQ_ARMBAR_FIX_VERSION','f5')
    version=os.environ['JQ_ARMBAR_FIX_VERSION']
    base.check(version not in ('f2','f3','f4'),'Preserve previous corrections')
    original_write=base.write
    def write(path,value):
        if Path(path).name=='plan.json':
            value['inspectionCameras']={'front':{'position':[120,-250,320],'aim':[30,-35,35]}}
            value['nativeSolveRevision']='Extended native captured arm, physical opening sides, elevated reverse front inspection'
        if Path(path).name=='report.json':
            value['nativeSolveRevision']='f5: smooth 99% captured-arm extension over the hip, physical opening sides'
            value['sourceHelpers']={name:base.sha(base.HERE/name) for name in
                ('native_contact_fix_f5.py','native_contact_fix.py','contact_math.py')}
        original_write(path,value)
    base.write=write;base.solve_pair=solve_pair;base.main()


if __name__=='__main__':main()
