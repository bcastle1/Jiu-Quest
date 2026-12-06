function joinChinToThroat(neck, pixels, data, w, h) {
  if (neck.down) {
    // The chin shape belongs to the individual donor. Fill a gap beneath
    // it only where the native face mesh supplies a throat and the chosen
    // jaw and visible neck sit on opposite ends of a short neck-axis ray.
    const coverage=new Uint8Array(w*h), permitted=new Uint8Array(w*h);
    for (let i=0;i<coverage.length;i++) {
      coverage[i]=data[i*4];
      permitted[i]=data[i*4+1];
      data[i*4]=data[i*4+2];
      data[i*4+3]=coverage[i];
    }
    const [dx,dy]=neck.down;
    for (let row=0;row<h;row++) for (let col=0;col<w;col++) {
      const i=row*w+col;
      if (permitted[i]<=coverage[i]+4 || pixels[i*4+3]>248) continue;
      let above=0,below=0;
      for (let step=1;step<=neck.join && (!above || !below);step++) {
        const ox=Math.round(dx*step),oy=Math.round(dy*step);
        let px=col-ox,py=row-oy;
        if (!above && px>=0 && px<w && py>=0 && py<h) {
          const j=(py*w+px)*4;
          if (pixels[j+3]>210 && pixels[j]>pixels[j+1]*1.04 && pixels[j+1]>pixels[j+2]*.94) above=step;
        }
        px=col+ox;
        py=row+oy;
        if (!below && px>=0 && px<w && py>=0 && py<h && coverage[py*w+px]>=142) below=step;
      }
      if (above && below && above+below<=neck.join+2) data[i*4+3]=permitted[i];
    }
  }
}

function shadeSelectedSkin(data, pixels, w, h, fallback) {
  const samples = [];
  for (let row=0;row<h;row+=2) {
    for (let col=0;col<w;col+=2) {
      const i=(row*w+col)*4;
      if (data[i+3]<32 || pixels[i+3]<236) continue;
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      if (r<24 || r<g*1.06 || g<b*.98) continue;
      samples.push([col,row,r,g,b,(r+2*g+b)/4]);
    }
  }
  samples.sort((a,b) => a[5]-b[5]);
  const usable = samples.slice(Math.floor(samples.length*.18), Math.ceil(samples.length*.9));
  const average = usable.length ? [0,1,2].map(ch => usable.reduce((s,p) => s+p[ch+2],0)/usable.length) : fallback;
  const step = 12, columns=Math.ceil(w/step)+1, rows=Math.ceil(h/step)+1;
  const colors = new Float32Array(columns*rows*3);
  for (let row=0;row<rows;row++) {
    for (let col=0;col<columns;col++) {
      const ox=col*step,oy=row*step, i=(row*columns+col)*3;
      const sum=average.map(v => v*.12);
      let weight=.12;
      for (const sample of usable) {
        const dx=ox-sample[0],dy=oy-sample[1],distance=dx*dx+dy*dy;
        if (distance>1600) continue;
        const factor=1/(1+distance/72)**2;
        weight+=factor;
        for (let ch=0;ch<3;ch++) sum[ch]+=sample[ch+2]*factor;
      }
      for (let ch=0;ch<3;ch++) colors[i+ch]=sum[ch]/weight;
    }
  }
  for (let row=0;row<h;row++) {
    const gy=Math.floor(row/step), fy=row/step-gy;
    for (let col=0;col<w;col++) {
      const i=(row*w+col)*4;
      if (!data[i+3]) continue;
      const gx=Math.floor(col/step), fx=col/step-gx, a=(gy*columns+gx)*3, b=a+columns*3;
      const lighting=data[i]/128;
      for (let ch=0;ch<3;ch++) {
        const upper=colors[a+ch]*(1-fx)+colors[a+3+ch]*fx;
        const lower=colors[b+ch]*(1-fx)+colors[b+3+ch]*fx;
        data[i+ch]=(upper*(1-fy)+lower*fy)*lighting;
      }
    }
  }
}

function featherDonorEdge(target, data, pixels, w, h, x, y, helpers) {
  // The neutral image ends where its own gi begins. Feather its last skin
  // pixels into the selected neck where the posed native skin continues.
  const edge = new Uint8Array(w*h);
  const limit = 8;
  for (let i=0;i<edge.length;i++) edge[i]=pixels[i*4+3]>64 ? limit : 0;
  for (let row=0;row<h;row++) for (let col=0;col<w;col++) {
    const i=row*w+col;
    if (col) edge[i]=Math.min(edge[i],edge[i-1]+1);
    if (row) edge[i]=Math.min(edge[i],edge[i-w]+1);
  }
  for (let row=h-1;row>=0;row--) for (let col=w-1;col>=0;col--) {
    const i=row*w+col;
    if (col+1<w) edge[i]=Math.min(edge[i],edge[i+1]+1);
    if (row+1<h) edge[i]=Math.min(edge[i],edge[i+w]+1);
  }
  const join = helpers.makeCanvas(w,h);
  const joinContext=join.getContext('2d');
  const feather=joinContext.createImageData(w,h);
  for (let i=0;i<edge.length;i++) {
    const skinOpacity=pixels[i*4+3]/255;
    feather.data[i*4+3]=data[i*4+3]*skinOpacity*(1-edge[i]/limit);
  }
  joinContext.putImageData(feather,0,0);
  const foreground=target.getContext('2d');
  foreground.save();
  foreground.globalCompositeOperation='destination-out';
  foreground.drawImage(join,x,y);
  foreground.restore();
}

// The bare nape can become visible when a fighter turns. Fill its native
// silhouette with the actual selected skin sampled around the visible join.
export async function drawStandingNeck(ctx, target, source, head, left, top, helpers, fallback) {
  const neck = head.neck;
  const [x,y,w,h] = neck.box;
  const patch = helpers.makeCanvas(w,h);
  const paint = patch.getContext('2d',{willReadFrequently:true});
  paint.drawImage(await helpers.loadImage(neck.url),0,0,w,h);
  const field = paint.getImageData(0,0,w,h);
  const data = field.data;
  const selected = helpers.makeCanvas(w,h);
  const skin = selected.getContext('2d',{willReadFrequently:true});
  skin.drawImage(target,left-x,top-y);
  if (source.groom) {
    const [a,b,c,d,e,f] = head.affine;
    skin.setTransform(a,b,c,d,e-x,f-y);
    skin.globalCompositeOperation='destination-out';
    skin.drawImage(source.groom,source.x,source.y);
    skin.resetTransform();
  }
  const pixels = skin.getImageData(0,0,w,h).data;
  joinChinToThroat(neck,pixels,data,w,h);
  shadeSelectedSkin(data,pixels,w,h,fallback);
  featherDonorEdge(target,data,pixels,w,h,x-left,y-top,helpers);
  paint.putImageData(field,0,0);
  ctx.drawImage(patch,x,y);
}
