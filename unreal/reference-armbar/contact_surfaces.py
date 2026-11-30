"""Read-only LOD0 skin guides for armbar authoring; not GPU contact acceptance."""
import ast
import math
import struct
import zipfile
import contact_math as m


def row_point(point,matrix):
    return [sum((point+[1])[i]*matrix[i][j] for i in range(4)) for j in range(3)]


class Region:
    def __init__(self,native,ids):
        self.ids=list(ids);self.rows=[]
        bones=native['bones']
        for index in self.ids:
            entries=[]
            for bone,weight,*_ in native['weights'][index]:
                entries.append((bones[bone]['name'].lower(),weight/65535,
                    row_point(native['positionsCm'][index],bones[bone]['inverseReferenceMatrixRows'])))
            self.rows.append(entries)
    def skin(self,pose):
        names={name.lower():name for name in pose.keys}
        if len(names)!=len(pose.keys):raise ValueError('Ambiguous case-insensitive native bone names')
        required={bone for row in self.rows for bone,_,_ in row}
        missing=required-set(names)
        if missing:raise ValueError('Native skin bones genuinely unavailable: '+str(sorted(missing)))
        result=[]
        for row in self.rows:
            p=[0.,0.,0.]
            for bone,weight,local in row:p=m.add(p,m.mul(pose.point(names[bone],local),weight))
            result.append(p)
        return result


def mapped_outfit(source,original_md,current_md,mapping_path):
    if current_md['nonPositionHash']!=original_md['nonPositionHash']:
        raise ValueError('Current gi topology/weights differ from qualified native skin inputs')
    with zipfile.ZipFile(mapping_path) as archive:data=archive.read('renderToMeshDescription.npy')
    if data[:8]!=b'\x93NUMPY\x01\x00':raise ValueError('Unexpected native mapping format')
    size=struct.unpack('<H',data[8:10])[0];header=ast.literal_eval(data[10:10+size].decode('ascii'))
    if header['descr']!='<i8' or header['fortran_order'] or len(header['shape'])!=1:
        raise ValueError('Unexpected native mapping layout')
    count=header['shape'][0];ids=struct.unpack('<'+str(count)+'q',data[10+size:])
    old={v['id']:v['positionCm'] for v in original_md['vertices']};new={v['id']:v['positionCm'] for v in current_md['vertices']}
    if set(old)!=set(new) or len(ids)!=len(source['positionsCm']):raise ValueError('Native gi vertex identities changed')
    error=max(math.dist(source['positionsCm'][i],old[vertex]) for i,vertex in enumerate(ids))
    if error>.0001:raise ValueError('Native skin/render mapping does not match source: '+str(error))
    result=dict(source);result['positionsCm']=[new[v] for v in ids]
    return result,{'referenceMappingMaximumErrorCm':error,'renderVertices':len(ids),
        'nonPositionHash':current_md['nonPositionHash'],'currentMesh':current_md['sourceMesh']}


class TorsoProfile:
    """Posed native gi cross-sections; conservative ellipses are authoring guides."""
    def __init__(self,pose,points,up,lateral,front):
        self.origin=pose.p('pelvis');self.up=up;self.lateral=lateral;self.front=front
        local=[[m.dot(m.sub(p,self.origin),axis) for axis in (lateral,front,up)] for p in points]
        self.zmin=m.percentile([p[2] for p in local],5);self.zmax=m.percentile([p[2] for p in local],95)
        self.sections=[]
        for i in range(18):
            z=self.zmin+(self.zmax-self.zmin)*i/17
            band=[p for p in local if abs(p[2]-z)<5]
            if len(band)<20:band=sorted(local,key=lambda p:abs(p[2]-z))[:40]
            xmin,xmax=[m.percentile([p[0] for p in band],p) for p in (5,95)]
            ymin,ymax=[m.percentile([p[1] for p in band],p) for p in (5,95)]
            self.sections.append([z,(xmin+xmax)/2,(ymin+ymax)/2,max(4,(xmax-xmin)/2),max(4,(ymax-ymin)/2)])
    def at(self,point):
        xyz=[m.dot(m.sub(point,self.origin),axis) for axis in (self.lateral,self.front,self.up)]
        u=m.clamp((xyz[2]-self.zmin)/(self.zmax-self.zmin)*17,0,17);index=min(int(u),16)
        s=m.mix(self.sections[index],self.sections[index+1],u-index)
        return xyz,s
    def anterior_target(self,point,radius):
        p,s=self.at(point);required=s[2]+s[4]+radius+.5
        displacement=max(0,required-p[1])
        return m.add(point,m.mul(self.front,displacement)),displacement
    def gap(self,point,radius):
        p,s=self.at(point)
        if p[2]<self.zmin-5 or p[2]>self.zmax+5:return min(abs(p[2]-self.zmin),abs(p[2]-self.zmax))
        rx,ry=s[3]+radius+.5,s[4]+radius+.5
        norm=math.sqrt(((p[0]-s[1])/rx)**2+((p[1]-s[2])/ry)**2)
        return (norm-1)*min(rx,ry)


class BodyGuides:
    def __init__(self,body,face,outfit):
        torso_ids=[i for i,p in enumerate(outfit['positionsCm']) if abs(p[0])<24 and 75<p[2]<150]
        self.torso=Region(outfit,torso_ids[::4])
        footids=[i for i,p in enumerate(body['positionsCm']) if p[0]<0 and p[2]<18]
        self.foot=Region(body,footids)
        bones={b['name'].lower():b for b in body['bones']}
        ankle=bones['foot_r']['referenceComponentMatrixRows'][3][:3]
        ball=bones['ball_r']['referenceComponentMatrixRows'][3][:3]
        direction=m.unit(m.sub(ball,ankle));along=[m.dot(m.sub(body['positionsCm'][i],ankle),direction) for i in footids]
        lo,hi=m.percentile(along,20),m.percentile(along,80)
        self.heel=[i for i,v in enumerate(along) if v<=lo];self.toe=[i for i,v in enumerate(along) if v>=hi]
        head=next(b for b in face['bones'] if b['name'].lower()=='head')
        descendants=set()
        for bone in face['bones']:
            current=bone['index']
            while current>=0:
                if current==head['index']:descendants.add(bone['index']);break
                current=face['bones'][current]['parentIndex']
        points=[]
        for point,weights in zip(face['positionsCm'],face['weights']):
            if sum(w[1] for w in weights if w[0] in descendants)/65535>.4:
                points.append(row_point(point,head['inverseReferenceMatrixRows']))
        self.head_min=[min(p[i] for p in points)-2 for i in range(3)]
        self.head_max=[max(p[i] for p in points)+2 for i in range(3)]
        self.info={'torsoVertices':len(self.torso.ids),'passingFootVertices':len(self.foot.ids),
            'torsoSelectionStride':4,'torsoEligibleVertices':len(torso_ids),
            'skinBoneResolution':'one-to-one case-insensitive native FName matching; no invented transforms',
            'excludedSkinVerticesForMissingBones':0,
            'toeVertices':len(self.toe),'heelVertices':len(self.heel),'headReferenceVertices':len(points),
            'headBoundLocalCm':{'min':self.head_min,'max':self.head_max},'headBoundMarginCm':2,
            'limits':['Static head reference bound transported by the actual head bone; facial deformer and hair motion not evaluated.',
                'Native LOD0 body skin guides include actual weights; garment surface still requires fresh native render.',
                'Clearance is sampled at authored frames; it is not a continuous collision simulation.']}

    def torso_front(self,pose,wrist,up,lateral,front):
        center=pose.p('spine_04');height=m.dot(m.sub(wrist,center),up)
        height=m.clamp(height,-16,14);axis=m.add(center,m.mul(up,height))
        skin=self.torso.skin(pose)
        points=[p for p in skin if abs(m.dot(m.sub(p,axis),up))<7 and abs(m.dot(m.sub(p,axis),lateral))<12]
        if len(points)<20:
            points=sorted(skin,key=lambda p:abs(m.dot(m.sub(p,axis),up)))[:80]
        front_skin=m.percentile([m.dot(m.sub(p,axis),front) for p in points],95)
        return {'axisPointCm':axis,'bodyFrontCm':front_skin,'selectedSkinVertices':len(points),
            'wristFrontCm':m.dot(m.sub(wrist,axis),front),'normal':front}

    def foot_clearance(self,attacker,defender):
        points=self.foot.skin(attacker)
        def head_gap(world):
            p=defender.local_point('head',world)
            outside=[max(self.head_min[i]-p[i],0,p[i]-self.head_max[i]) for i in range(3)]
            if any(outside):return m.length(outside)
            return -min(min(p[i]-self.head_min[i],self.head_max[i]-p[i]) for i in range(3))
        gaps=[head_gap(p) for p in points]
        index=min(range(len(gaps)),key=lambda i:gaps[i])
        return {'footMinimumMatZCm':min(p[2] for p in points),
            'toeMinimumMatZCm':min(points[i][2] for i in self.toe),
            'heelMinimumMatZCm':min(points[i][2] for i in self.heel),
            'footToConservativeHeadBoundCm':gaps[index],
            'nearestFootVertexWorldCm':points[index],
            'nativeContactAccepted':False}


def knee_angle(pose,side='r'):
    h,k,f=[pose.p(n+'_'+side) for n in ('thigh','calf','foot')]
    return math.degrees(math.acos(m.clamp(m.dot(m.unit(m.sub(h,k)),m.unit(m.sub(f,k))),-1,1)))
