// Rig space is Z-up in centimetres. Keep this construction in sync with
// FArmbarClip. The middle sleeve ring sits just past the skeleton pivot.
const ring = 46.3881, span = 12, elbowZ = 142.54688;
const unit = ([x,y,z]) => {
  const length = Math.hypot(x,y,z) || 1;
  return [x/length,y/length,z/length];
};
const point = (m,j,x,y,z) => [0,4,8].map(k =>
  m[j+k]*x + m[j+k+1]*y + m[j+k+2]*z + m[j+k+3]);
const ease = value => {
  const t = Math.max(0, Math.min(1,value));
  return t*t*(3-2*t);
};

export function sleeveBend(m, base, side, contact, crouch = false) {
  const a = base + (side > 0 ? 6 : 30)*12, b = a+12;
  const axis = j => unit([m[j]*side,m[j+4]*side,m[j+8]*side]);
  const u = axis(a), v = axis(b);
  const [nx,ny,nz] = unit(u.map((x,k) => x+v[k]));
  const inside = v.map((x,k) => x-u[k]);
  const [fx,fy,fz] = unit(inside);
  const [tx,ty,tz] = unit([ny*fz-nz*fy,nz*fx-nx*fz,nx*fy-ny*fx]);
  const sinHalf = Math.hypot(...inside)*.5;
  const strength = ease((2*sinHalf-.2)/.45);
  const pivot = j => point(m,j,side*46.30115,-40,elbowZ);
  const end = pivot(b);
  const [hx,hy,hz] = pivot(a).map((x,k) => (x+end[k])*.5);

  // Distribute forearm roll around the bend. Blending the original joint
  // matrices here would pinch the sleeve shut on a tightly turned wrist.
  const angle = j => Math.atan2(tx*m[j+2]+ty*m[j+6]+tz*m[j+10],
    tx*m[j+1]+ty*m[j+5]+tz*m[j+9]);
  const start = angle(a), delta = angle(b)-start;
  const roll = Math.atan2(Math.sin(delta), Math.cos(delta));
  // Unwrap the wrist beyond -180 degrees in Elevator Sweep so the
  // folds keep turning the same way when the forearm rolls through.
  const halfRoll = .5*(roll > 2.65 ? roll-2*Math.PI : roll);
  // In a tight guard with little wrist roll the heavier upper sleeve
  // holds its shape and the forearm side takes up more of the slack.
  const shift = 1.85*ease((sinHalf-.86)/.08)*ease((.49-Math.abs(halfRoll))/.29);
  // In a low guard the cuff can fold right onto the wrist. Move more of
  // the fold to the upper sleeve while keeping both layers separated.
  const relief = crouch ? .85*ease((sinHalf-.875)/.04) : 0;

  function adjust(x, xyz, i, y, z) {
    const d = side*x-ring, distance = Math.abs(d);
    if (!strength || distance >= 27) return;
    let px = xyz[i], py = xyz[i+1], pz = xyz[i+2];
    const sign = d < 0 ? -1 : 1;
    if (distance < span) {
      // Span the bend from its central ring to the two moving sleeves.
      // Keep the authored cloth ripples and round out the back of the elbow.
      const t = distance/span;
      const theta = start+halfRoll*(1+sign*t);
      const cy = y+40, cz = z-elbowZ;
      const scale = .895 + .11*ease((.64-sinHalf)/.21) - .47*t;
      const radial = scale*side*(cy*Math.sin(theta)-cz*Math.cos(theta));
      const lateral = scale*(cy*Math.cos(theta)+cz*Math.sin(theta));
      const bow = radial + t*sinHalf*(2.46*Math.min(0,radial)-3);
      const turn = sign*halfRoll*(1-t);
      const ex = side*(ring+span*sign);
      const ey = cy*Math.cos(turn)-cz*Math.sin(turn)-40;
      const ez = cy*Math.sin(turn)+cz*Math.cos(turn)+elbowZ;
      const j = d < 0 ? a : b;
      const round = -.95*t*(1-t)*sinHalf**8*Math.min(0,radial)*sign;
      px += strength*((1-t)*(hx+fx*bow+tx*lateral)+t*(m[j]*ex+m[j+1]*ey+m[j+2]*ez+m[j+3])-px);
      py += strength*((1-t)*(hy+fy*bow+ty*lateral)+t*(m[j+4]*ex+m[j+5]*ey+m[j+6]*ez+m[j+7])-py);
      pz += strength*((1-t)*(hz+fz*bow+tz*lateral)+t*(m[j+8]*ex+m[j+9]*ey+m[j+10]*ez+m[j+11])-pz);
      px += nx*round*strength;
      py += ny*round*strength;
      pz += nz*round*strength;
    }
    // The two inner surfaces meet at the crease and separate gradually.
    // At full flexion the contact patch can extend all the way to the cuff.
    const along = (px-hx)*nx + (py-hy)*ny + (pz-hz)*nz;
    const depth = .115*distance-sign*(along-shift*ease((distance-5)/10));
    const soft = .12*Math.min(10,distance)*ease((depth+3)/3);
    const share = 1 - sign*relief*ease((distance-10)/4);
    const push = share*.5*sign*(depth+Math.sqrt(depth*depth+soft*soft))*strength*ease((27-distance)/5);
    xyz[i] = px+nx*push;
    xyz[i+1] = py+ny*push;
    xyz[i+2] = Math.max(Math.min(xyz[i+2],-2.54),pz+nz*push);
    if (contact) {
      const width = side*x;
      const w = ease((width-25)/8)*ease((63-width)/7), t = ease((width-46.4)/8);
      for (let k = 0; k < 3; k++) xyz[i+k] += w*((1-t)*contact[k]+t*contact[k+3]);
    }
  }
  return { adjust, strength };
}

// Both renderers read the same table of baked cloth offsets. Each C++
// initializer contains a take, actor, side, frame and two XYZ offsets in cm.
export function sleeveContacts(table, slug) {
  const frames = [];
  for (const line of table.split(/\r?\n/)) {
    if (!line.startsWith('{"'+slug+'",')) continue;
    const [actor,side,frame,...offsets] = line.slice(line.indexOf(',')+1,-2).split(',').map(Number);
    const pair = frames[frame] ??= [[],[]];
    pair[actor][side > 0 ? 0 : 1] = offsets;
  }
  return frames;
}

// Position and normal are writable views of a single jacket, in rig space.
// The skirt can be wider than the shoulder. As in StudyWardrobe.cpp and
// gi_collar.py, follow the connected fabric from each forearm and stop at
// the shoulder seam. Compute the panel membership once per jacket.
export function sleevePanels(rest, index) {
  const panel = new Uint8Array(rest.length / 3);
  for (let i = 0; i < panel.length; i++) panel[i] = Math.abs(rest[3*i]) > 50;
  let changed;
  do {
    changed = false;
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i+1], c = index[i+2];
      if (panel[a] === panel[b] && panel[b] === panel[c]) continue;
      panel[a] = panel[b] = panel[c] = 1;
      changed = true;
    }
  } while (changed);
  return panel;
}

// The wide edges of the jacket also use CPU skinning. Only the sleeves
// receive the extra elbow bend and grip corrections.
export function prepareSleeves(position, normal, index, joints, weights) {
  const rest = position.slice(), source = normal.slice();
  const panel = sleevePanels(rest, index);
  const vertices = [], faces = [];
  const smooth = new Float32Array(rest.length);
  for (let i = 0; i < rest.length/3; i++) {
    if (Math.abs(rest[3*i]) > 16) vertices.push(i);
  }
  for (let i = 0; i < index.length; i += 3) {
    if (Math.abs(Math.abs(rest[index[i]*3])-ring) < 17) {
      faces.push(index[i]*3,index[i+1]*3,index[i+2]*3);
    }
  }
  return (m, base, pressure) => {
    const left = sleeveBend(m,base,1,pressure?.[0],pressure?.crouch);
    const right = sleeveBend(m,base,-1,pressure?.[1],pressure?.crouch);
    for (const v of vertices) {
      const i = 3*v, x = rest[i], y = rest[i+1], z = rest[i+2];
      for (let k = 0; k < 3; k++) {
        let p = 0, n = 0;
        for (let l = v*4; l < v*4+4; l++) {
          const w = weights[l];
          if (!w) continue;
          const j = base + joints[l]*12 + k*4;
          p += w*(m[j]*x + m[j+1]*y + m[j+2]*z + m[j+3]);
          n += w*(m[j]*source[i] + m[j+1]*source[i+1] + m[j+2]*source[i+2]);
        }
        position[i+k] = p;
        normal[i+k] = n;
      }
      if (panel[v]) (x > 0 ? left : right).adjust(x,position,i,y,z);
    }

    // Follow the new creases with area-weighted normals. The jacket has
    // clockwise faces in Unreal space. Fade back to the sewn seams at both ends.
    smooth.fill(0);
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f], b = faces[f+1], c = faces[f+2];
      const x = position[b]-position[a], y = position[b+1]-position[a+1], z = position[b+2]-position[a+2];
      const u = position[c]-position[a], v = position[c+1]-position[a+1], w = position[c+2]-position[a+2];
      for (let k = f; k < f+3; k++) {
        const i = faces[k];
        smooth[i] += v*z-w*y;
        smooth[i+1] += w*x-u*z;
        smooth[i+2] += u*y-v*x;
      }
    }
    for (const v of vertices) {
      const i = 3*v, distance = Math.abs(Math.abs(rest[i])-ring);
      if (distance >= 14) continue;
      const length = Math.sqrt(smooth[i]**2 + smooth[i+1]**2 + smooth[i+2]**2);
      const mix = .8*(rest[i] > 0 ? left : right).strength*ease((14-distance)/4);
      if (length > 1e-6) {
        for (let k = i; k < i+3; k++) normal[k] += mix*(smooth[k]/length-normal[k]);
      }
    }
  };
}
