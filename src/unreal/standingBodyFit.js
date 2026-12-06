// Fit the isolated body, including its silhouette, in this Unreal camera.
// Control points use the same compact falloff as the standing wardrobe builder.
function displacement(fit, left, top, width, height) {
  const offsets = new Float64Array(width * height * 3);
  function add([cx,cy,rx,ry,first,second], lighting) {
    const x0 = Math.max(left, Math.ceil(cx-rx)), x1 = Math.min(left+width, Math.ceil(cx+rx));
    const y0 = Math.max(top, Math.ceil(cy-ry)), y1 = Math.min(top+height, Math.ceil(cy+ry));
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
  const [x,y,w,h] = fit.box;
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
