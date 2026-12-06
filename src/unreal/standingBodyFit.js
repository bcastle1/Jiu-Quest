// Each projected hand uses its own palm direction and native wrist pivot.
export function standingFitRegions(fit) {
  return [fit.box, ...(fit.hands ?? []).map(hand => hand.box)];
}

export function standingFitBounds(fit) {
  const regions = standingFitRegions(fit);
  const left = Math.min(...regions.map(([x]) => x));
  const top = Math.min(...regions.map(([,y]) => y));
  const right = Math.max(...regions.map(([x,,w]) => x + w));
  const bottom = Math.max(...regions.map(([,y,,h]) => y + h));
  return [left, top, right-left, bottom-top];
}

export function addStandingHands(hands, add) {
  if (!hands?.length) return;
  const contains = ([left,top,w,h],x,y) => x>=left && x<left+w && y>=top && y<top+h;
  for (const [i, hand] of hands.entries()) {
    const [left,top,w,h] = hand.box;
    for (let y=top; y<top+h; y++) {
      for (let x=left; x<left+w; x++) {
        if (i && contains(hands[0].box,x,y)) continue;
        let dx=0, dy=0, sum=0;
        for (const [partIndex,part] of hands.entries()) {
          if (!contains(part.box,x,y)) continue;
          const u=x-part.center[0], v=y-part.center[1];
          const [ax,ay]=part.axis;
          const distance=Math.max(Math.abs(ax*u+ay*v)-part.half[0], Math.abs(ax*v-ay*u)-part.half[1]);
          const t=Math.max(0,Math.min(1,1-distance/part.feather));
          let weight=t*t*(3-2*t);
          if (hands.length===2) {
            // At a crossed wrist the nearer palm field must still taper to zero
            // at the other hand's joint, where the sleeve and forearm meet.
            const other=hands[1-partIndex];
            const radius=Math.max(4,Math.min(...other.half)*.55);
            const away=Math.min(1,Math.hypot(x-other.wrist[0],y-other.wrist[1])/radius);
            weight*=away*away*(3-2*away);
          }
          dx+=(part.wrist[0]-x)*weight;
          dy+=(part.wrist[1]-y)*weight;
          sum+=weight;
        }
        // A shared pixel between crossing hands gets one inverse scale.
        if (sum) {
          const factor=(1/.92-1)/Math.max(1,sum);
          add(x,y,dx*factor,dy*factor);
        }
      }
    }
  }
}

// Fit the isolated body, including its silhouette, in this Unreal camera.
// Control points use the same compact falloff as the standing wardrobe builder.
function displacement(fit, left, top, width, height) {
  const offsets = new Float64Array(width * height * 3);
  const [tx,ty,tw,th] = fit.box;
  function add([cx,cy,rx,ry,first,second], lighting) {
    const x0 = Math.max(left, tx, Math.ceil(cx-rx)), x1 = Math.min(left+width,tx+tw, Math.ceil(cx+rx));
    const y0 = Math.max(top, ty, Math.ceil(cy-ry)), y1 = Math.min(top+height,ty+th, Math.ceil(cy+ry));
    // Each native control point has zero influence outside this ellipse.
    for (let y=y0; y<y1; y++) {
      const vertical = ((y-cy)/ry)**2;
      for (let x=x0; x<x1; x++) {
        const distance = ((x-cx)/rx)**2 + vertical;
        if (distance >= 1) continue;
        const weight = (1-distance)**2;
        const i = ((y-top)*width + x-left)*3;
        if (lighting) offsets[i+2] += first*weight;
        else { offsets[i] += first*weight; offsets[i+1] += second*weight; }
      }
    }
  }
  for (const point of fit.points) add(point, false);
  for (const point of fit.light ?? []) add(point, true);
  addStandingHands(fit.hands, (x,y,dx,dy) => {
    const i=((y-top)*width+x-left)*3;
    offsets[i]+=dx;
    offsets[i+1]+=dy;
  });
  return offsets;
}

export function fitStandingRole(surface, fit) {
  if (!fit) return surface;
  const output = document.createElement('canvas');
  const { width, height } = surface;
  output.width = width;
  output.height = height;
  const ctx = output.getContext('2d', {willReadFrequently:true});
  ctx.drawImage(surface,0,0);
  const original = ctx.getImageData(0,0,width,height).data;
  const [x,y,w,h] = standingFitBounds(fit);
  const left = Math.max(0,Math.floor(x)), top = Math.max(0,Math.floor(y));
  const right = Math.min(width,Math.ceil(x+w)), bottom = Math.min(height,Math.ceil(y+h));
  const patch = ctx.getImageData(left,top,right-left,bottom-top);
  const dest = patch.data;
  const offsets = displacement(fit, left, top, right-left, bottom-top);
  let dst = 0, offset = 0;
  for (let v=top; v<bottom; v++) {
    for (let u=left; u<right; u++,dst+=4,offset+=3) {
      const dx=offsets[offset], dy=offsets[offset+1], gain=1+offsets[offset+2];
      if (dx===0 && dy===0 && gain===1) continue;
      const sx = Math.max(0,Math.min(width-1,u-dx)), sy = Math.max(0,Math.min(height-1,v-dy));
      const ix=Math.floor(sx), iy=Math.floor(sy), fx=sx-ix, fy=sy-iy;
      const a=(iy*width+ix)*4, b=ix+1<width ? a+4 : a;
      const c=iy+1<height ? a+width*4 : a, d=iy+1<height ? b+width*4 : b;
      const wa=(1-fx)*(1-fy)*original[a+3], wb=fx*(1-fy)*original[b+3];
      const wc=(1-fx)*fy*original[c+3], wd=fx*fy*original[d+3];
      const alpha=wa+wb+wc+wd;
      dest[dst+3]=alpha;
      for (let ch=0; ch<3; ch++) {
        const light=wa*original[a+ch]+wb*original[b+ch]+wc*original[c+ch]+wd*original[d+ch];
        dest[dst+ch]=alpha ? gain*light/alpha : 0;
      }
    }
  }
  ctx.putImageData(patch,left,top);
  return output;
}
