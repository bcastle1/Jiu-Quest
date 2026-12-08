import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const tile = 208;
const samples = 2;
const units = .37;
const renderer = new THREE.WebGLRenderer({ alpha:true, antialias:true, preserveDrawingBuffer:true, premultipliedAlpha:true });
renderer.setSize(tile * samples, tile * samples, false);
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
const camera = new THREE.OrthographicCamera(-units/2,units/2,units/2,-units/2,.01,4);
camera.position.set(0,.035,1);
camera.lookAt(0,.035,0);
camera.updateMatrixWorld();

function prepareMaterials(root) {
  const resources = new Set();
  root.traverse(object => {
    if (!object.isMesh) return;
    resources.add(object.geometry);
    const baked = material => {
      if (material.map) resources.add(material.map);
      resources.add(material);
      const basic = new THREE.MeshBasicMaterial({ map:material.map, color:material.color, side:material.side,
        transparent:material.transparent, opacity:material.opacity, alphaTest:material.alphaTest, vertexColors:material.vertexColors });
      resources.add(basic);
      return basic;
    };
    object.material = Array.isArray(object.material) ? object.material.map(baked) : baked(object.material);
  });
  return () => resources.forEach(resource => resource.dispose());
}

function skullPoints(skin, landmark) {
  const eyes = new THREE.Vector3().fromArray(landmark.leftEye).lerp(new THREE.Vector3().fromArray(landmark.rightEye),.5);
  const scale = THREE.MathUtils.clamp(.104 / Math.max(.07, eyes.y-landmark.chin[1]), .88, 1.14);
  const anchor = new THREE.Vector3(0,.047,.086);
  return skin.filter(point => point[1] >= landmark.chin[1]-.003).map(point => new THREE.Vector3(...point).sub(eyes).multiplyScalar(scale).add(anchor));
}

function skullBox(points, head) {
  const vector = new THREE.Vector3();
  let top=Infinity, bottom=-Infinity, left=Infinity, right=-Infinity;
  for (const point of points) {
    vector.copy(point).applyMatrix4(head.matrixWorld).project(camera);
    const x=(vector.x+1)*tile/2, y=(1-vector.y)*tile/2;
    left=Math.min(left,x); right=Math.max(right,x); top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  return [(left+right)/2,(top+bottom)/2,right-left,bottom-top].map(number => Math.round(number*100)/100);
}

window.renderHeadSheet = async function renderHeadSheet({ face, poses, skin, landmarks }) {
  const { scene:head } = await new GLTFLoader().loadAsync('/model/'+face);
  const dispose = prepareMaterials(head);
  const scene = new THREE.Scene();
  scene.add(head);
  const skull = skullPoints(skin,landmarks);
  const columns = Math.ceil(Math.sqrt(poses.length));
  const output = document.createElement('canvas');
  output.width = columns*tile;
  output.height = Math.ceil(poses.length/columns)*tile;
  const context = output.getContext('2d');
  context.imageSmoothingQuality = 'high';
  const views = poses.map(({yaw,pitch},index) => {
    head.rotation.set(THREE.MathUtils.degToRad(-pitch),THREE.MathUtils.degToRad(yaw),0,'XYZ');
    scene.updateMatrixWorld(true);
    renderer.render(scene,camera);
    context.drawImage(renderer.domElement,0,0,tile*samples,tile*samples,index%columns*tile,Math.floor(index/columns)*tile,tile,tile);
    return { yaw, pitch, skull:skullBox(skull,head) };
  });
  dispose();
  return { layout:{tile,columns,views}, image:output.toDataURL('image/webp',.95) };
};

// Bake only the projected lower-face pixels. The calibrated native head writes
// depth so the far cheek and chin disappear behind it as the player turns.
window.renderFacialHairSheets = async function renderFacialHairSheets(face, styles) {
  const folder = '/assets/unreal-athlete/';
  const loader = new GLTFLoader();
  const [head, lower, layout] = await Promise.all([
    loader.loadAsync(folder+'animated-heads/'+face+'.glb'),
    loader.loadAsync(folder+'facial-hair-geometry/'+face+'.glb'),
    fetch(folder+'film-head-angles/'+face+'.json').then(res=>res.json()),
  ]);
  const scene = new THREE.Scene();
  const joint = new THREE.Group();
  scene.add(joint);
  joint.add(head.scene,lower.scene);
  const disposeHead = prepareMaterials(head.scene);
  head.scene.traverse(node=>{
    if (node.isMesh) node.material.colorWrite=false;
  });
  const lowerMesh = lower.scene.getObjectByProperty('isMesh',true);
  lowerMesh.material.dispose();
  const material = new THREE.MeshBasicMaterial({transparent:true,depthWrite:false});
  lowerMesh.material = material;
  lowerMesh.renderOrder = 1;
  const output = document.createElement('canvas');
  output.width = layout.columns*tile;
  output.height = Math.ceil(layout.views.length/layout.columns)*tile;
  const ctx = output.getContext('2d');
  const sheets = {};
  for (const style of styles) {
    ctx.clearRect(0,0,output.width,output.height);
    if (style==='none') { sheets[style]=output.toDataURL('image/webp',.94).split(',')[1]; continue; }
    const map = await new THREE.TextureLoader().loadAsync(folder+'facial-hair-geometry/'+face+'/'+style+'.png');
    map.flipY=false;
    map.colorSpace=THREE.SRGBColorSpace;
    material.map=map;
    material.needsUpdate=true;
    for (const [index,view] of layout.views.entries()) {
      joint.rotation.set(THREE.MathUtils.degToRad(-view.pitch),THREE.MathUtils.degToRad(view.yaw),0,'XYZ');
      renderer.render(scene,camera);
      ctx.drawImage(renderer.domElement,0,0,tile*samples,tile*samples,index%layout.columns*tile,Math.floor(index/layout.columns)*tile,tile,tile);
    }
    sheets[style] = output.toDataURL('image/webp',.94).split(',')[1];
    map.dispose();
  }
  material.dispose(); lowerMesh.geometry.dispose(); disposeHead();
  head.scene.traverse(node=>node.geometry?.dispose());
  return sheets;
};
