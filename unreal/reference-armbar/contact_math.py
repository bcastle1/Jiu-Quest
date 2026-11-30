"""Small dependency-free rotation/FK/IK helpers for private native contact drafts.

Transforms use Unreal's exported XYZW quaternions and centimetres. Skin anchors
are authoring evidence, not a claim that the rendered garment has passed review.
"""
import bisect
import math


def add(a,b): return [x+y for x,y in zip(a,b)]
def sub(a,b): return [x-y for x,y in zip(a,b)]
def mul(a,s): return [x*s for x in a]
def dot(a,b): return sum(x*y for x,y in zip(a,b))
def cross(a,b): return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
def length(a): return math.sqrt(dot(a,a))
def unit(a):
    n=length(a)
    if n<1e-10: raise ValueError('Degenerate direction')
    return mul(a,1/n)
def mix(a,b,w): return add(mul(a,1-w),mul(b,w))
def project(a,axis): return sub(a,mul(axis,dot(a,axis)))
def clamp(x,a,b): return max(a,min(b,x))
def smooth(f,a,b):
    t=clamp((f-a)/(b-a),0.,1.)
    return t*t*t*(10+t*(-15+6*t))
def qmul(a,b):
    av,bv=a[:3],b[:3]
    return add(add(mul(bv,a[3]),mul(av,b[3])),cross(av,bv))+[a[3]*b[3]-dot(av,bv)]
def qi(q): return [-q[0],-q[1],-q[2],q[3]]
def rotate(q,v):
    t=mul(cross(q[:3],v),2)
    return add(v,add(mul(t,q[3]),cross(q[:3],t)))
def axisq(axis,angle): return mul(unit(axis),math.sin(angle/2))+[math.cos(angle/2)]
def align(a,b):
    a,b=unit(a),unit(b); d=clamp(dot(a,b),-1,1)
    if d<-.999999:
        return axisq(cross(a,[1,0,0] if abs(a[0])<.8 else [0,1,0]),math.pi)
    return unit(cross(a,b)+[1+d])
def slerp(a,b,w):
    a,b=unit(a),unit(b);d=dot(a,b)
    if d<0: b,d=mul(b,-1),-d
    if d>.9995: return unit(mix(a,b,w))
    t=math.acos(clamp(d,-1,1))
    return add(mul(a,math.sin((1-w)*t)/math.sin(t)),mul(b,math.sin(w*t)/math.sin(t)))
def from_matrix(m):
    tr=sum(m[i][i] for i in range(3))
    if tr>0:
        s=math.sqrt(tr+1)*2
        q=[(m[2][1]-m[1][2])/s,(m[0][2]-m[2][0])/s,(m[1][0]-m[0][1])/s,.25*s]
    else:
        i=max(range(3),key=lambda n:m[n][n]);j=(i+1)%3;k=(i+2)%3
        s=math.sqrt(1+m[i][i]-m[j][j]-m[k][k])*2
        q=[0,0,0,0];q[i]=.25*s;q[j]=(m[j][i]+m[i][j])/s;q[k]=(m[k][i]+m[i][k])/s;q[3]=(m[k][j]-m[j][k])/s
    return unit(q)
def frame_rotation(local_forward,local_normal,forward,normal):
    normal=unit(normal);forward=unit(project(forward,normal));across=unit(cross(normal,forward))
    ln=unit(local_normal);lf=unit(project(local_forward,ln));la=unit(cross(ln,lf))
    # World basis times transpose(local basis).
    m=[[forward[i]*lf[j]+across[i]*la[j]+normal[i]*ln[j] for j in range(3)] for i in range(3)]
    return from_matrix(m)
def rotator_quat(roll,pitch,yaw):
    sr,sp,sy=[math.sin(math.radians(v)*.5) for v in (roll,pitch,yaw)]
    cr,cp,cy=[math.cos(math.radians(v)*.5) for v in (roll,pitch,yaw)]
    return unit([cr*sp*sy-sr*cp*cy,-cr*sp*cy-sr*cp*sy,cr*cp*sy-sr*sp*cy,cr*cp*cy+sr*sp*sy])
def channel_value(channel,tick):
    keys=channel['keys']
    if not keys:return channel['default']
    ticks=[k['tick']+k.get('subFrame',0) for k in keys]
    i=bisect.bisect_right(ticks,tick)-1
    if i<0:return keys[0]['value']
    if i>=len(keys)-1 or 'CONSTANT' in keys[i]['interpolation']:return keys[i]['value']
    w=(tick-ticks[i])/(ticks[i+1]-ticks[i])
    return keys[i]['value']*(1-w)+keys[i+1]['value']*w
def parent_at(metadata,role,seconds):
    row=next(r for r in metadata['sourceParents'] if r['role']==role)
    tick=seconds*metadata['tickRate'][0]/metadata['tickRate'][1]
    v={c['name']:channel_value(c,tick) for c in row['channels']}
    if max(abs(v['Scale.'+a]-1) for a in 'XYZ')>1e-5:raise ValueError('Scaled parent not supported')
    return ([v['Location.'+a] for a in 'XYZ'],rotator_quat(*[v['Rotation.'+a] for a in 'XYZ']))


class Pose:
    def __init__(self,keys,parents,parent=([0,0,0],[0,0,0,1])):
        self.keys={n:list(v) for n,v in keys.items()};self.parents=parents;self.parent=parent;self.cache={};self.changed=set()
    def world(self,n):
        if n not in self.cache:
            k=self.keys[n];par=self.parents[n];p,q=self.world(par) if par in self.keys else self.parent
            if max(abs(v-1) for v in k[7:10])>1e-5:raise ValueError('Scaled bone not supported: '+n)
            self.cache[n]=(add(p,rotate(q,k[:3])),unit(qmul(q,k[3:7])))
        return self.cache[n]
    def p(self,n):return self.world(n)[0][:]
    def q(self,n):return self.world(n)[1][:]
    def point(self,n,local):return add(self.p(n),rotate(self.q(n),local))
    def local_point(self,n,world):return rotate(qi(self.q(n)),sub(world,self.p(n)))
    def setq(self,n,q,weight=1):
        par=self.parents[n];pq=self.q(par) if par in self.keys else self.parent[1]
        self.keys[n][3:7]=slerp(self.keys[n][3:7],qmul(qi(pq),q),weight)
        self.cache.clear();self.changed.add(n)
    def clone(self):return Pose(self.keys,self.parents,self.parent)


def limb(pose,upper,lower,end,target,pole,endq=None,max_extension=.997):
    s,e,w=[pose.p(n) for n in (upper,lower,end)]
    uq,lq=pose.q(upper),pose.q(lower);l1,l2=length(sub(e,s)),length(sub(w,e))
    axis=unit(sub(target,s));wanted=length(sub(target,s));distance=clamp(wanted,abs(l1-l2)+.05,(l1+l2)*max_extension)
    actual=add(s,mul(axis,distance));bend=project(sub(pole,s),axis)
    if length(bend)<1e-6:bend=project(sub(e,s),axis)
    if length(bend)<1e-6:bend=cross(axis,[0,0,1] if abs(axis[2])<.9 else [1,0,0])
    along=(l1*l1-l2*l2+distance*distance)/(2*distance)
    joint=add(add(s,mul(axis,along)),mul(unit(bend),math.sqrt(max(0,l1*l1-along*along))))
    pose.setq(upper,qmul(align(sub(e,s),sub(joint,s)),uq))
    pose.setq(lower,qmul(align(sub(w,e),sub(actual,joint)),lq))
    if endq is not None:pose.setq(end,endq)
    return {'requestedWristCm':list(target),'achievedWristCm':pose.p(end),'elbowCm':pose.p(lower),
        'reachResidualCm':length(sub(pose.p(end),target)),'chainLengthCm':l1+l2,
        'extensionFraction':distance/(l1+l2),'upperLengthCm':l1,'lowerLengthCm':l2}


def percentile(values,p):
    values=sorted(values);f=(len(values)-1)*p/100;i=int(f)
    return values[i] if i==len(values)-1 else values[i]*(1-f+i)+values[i+1]*(f-i)


def hand_geometry(native):
    bones={b['name'].lower():b for b in native['bones']}
    refs={n:b['referenceComponentMatrixRows'][3][:3] for n,b in bones.items()}
    result={}
    for side in ('l','r'):
        hand=bones['hand_'+side];inv=hand['inverseReferenceMatrixRows']
        def local(point):return [sum((point+[1])[i]*inv[i][j] for i in range(4)) for j in range(3)]
        point=lambda n:local(refs[n+'_'+side])
        middle=point('middle_01');forward=unit(middle);across=unit(sub(point('index_01'),point('pinky_01')))
        normal=unit(cross(forward,across));bends=[project(unit(sub(point(f+'_03'),point(f+'_01'))),forward) for f in ('index','middle','ring')]
        if sum(dot(b,normal) for b in bends)<0:normal=mul(normal,-1)
        across=unit(cross(normal,forward));normal=unit(cross(forward,across));center=add(mul(middle,.57),mul(normal,.5))
        ids={b['index'] for n,b in bones.items() if n=='hand_'+side or n.endswith('_'+side) and ('metacarpal' in n or '_palm' in n)}
        samples=[]
        for pos,weights in zip(native['positionsCm'],native['weights']):
            if sum(w[1] for w in weights if w[0] in ids)/65535<.4:continue
            p=local(pos)
            if abs(dot(sub(p,center),forward))<2.2 and abs(dot(sub(p,center),across))<2.4:samples.append(p)
        if len(samples)<20:raise ValueError('Insufficient real palm skin samples')
        offset=percentile([dot(p,normal) for p in samples],95)-dot(center,normal)
        palm=add(center,mul(normal,offset))
        result[side]={'forward':forward,'normal':normal,'across':across,'palmSkinLocalCm':palm,
            'centralPalmVertexCount':len(samples),'proxyToActualSkinDeltaCm':offset,'fingers':{}}
        for finger in ('index','middle','ring','pinky','thumb'):
            b=bones[finger+'_03_'+side];matrix=b['inverseReferenceMatrixRows']
            localpts=[]
            for pos,weights in zip(native['positionsCm'],native['weights']):
                if sum(w[1] for w in weights if w[0]==b['index'])/65535>.6:
                    localpts.append([sum((pos+[1])[i]*matrix[i][j] for i in range(4)) for j in range(3)])
            axis=unit(b['localTransform']['positionCm'])
            # Metahuman distal axes continue the signed local X direction.
            extent=percentile([dot(p,axis) for p in localpts],95)
            hand_rows=hand['referenceComponentMatrixRows']
            worldnormal=[sum(normal[i]*hand_rows[i][j] for i in range(3)) for j in range(3)]
            padnormal=unit(project([sum(worldnormal[i]*matrix[i][j] for i in range(3)) for j in range(3)],axis))
            middlepts=[p for p in localpts if .2*extent<dot(p,axis)<.85*extent]
            radius=percentile([dot(p,padnormal) for p in middlepts],95)
            result[side]['fingers'][finger]={'distalAxis':axis,'distalLengthCm':extent,'measuredVertices':len(localpts),
                'padNormal':padnormal,'padRadiusCm':radius,'padLocalCm':add(mul(axis,.6*extent),mul(padnormal,radius))}
    return result
