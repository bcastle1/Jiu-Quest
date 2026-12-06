// The texture map stores native motion in reference-image pixels. The room has
// its own sampler, so changing a fighter's silhouette reveals the stationary set.
const vertex = `
attribute vec2 position;
varying vec2 uv;
void main() {
  gl_Position = vec4(position, 0., 1.);
  uv = vec2(position.x * .5 + .5, .5 - position.y * .5);
}`;

const fragment = `
precision highp float;
varying vec2 uv;
uniform sampler2D subject;
uniform sampler2D room;
uniform sampler2D motion;
uniform vec4 crop;
uniform vec2 domain;
uniform vec2 grid;
uniform vec2 atlasSize;
uniform vec2 tile;
uniform float displacementScale;
void main() {
  vec4 backdrop = texture2D(room, uv);
  vec2 p = (uv - crop.xy) / crop.zw;
  if (p.x < 0. || p.y < 0. || p.x > 1. || p.y > 1.) {
    gl_FragColor = vec4(backdrop.rgb, 1.);
    return;
  }
  vec2 at = (tile * grid + vec2(.5) + p * (grid - vec2(1.))) / atlasSize;
  vec2 offset = (texture2D(motion, at).rg * 255. - 128.) * displacementScale;
  vec4 person = texture2D(subject, clamp(p + offset/domain, vec2(0.), vec2(1.)));
  gl_FragColor = vec4(person.rgb + (1. - person.a) * backdrop.rgb, 1.);
}`;

function programFor(gl) {
  const program = gl.createProgram();
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      const compiled = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
      if (compiled) gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!compiled) throw new Error('Stance shader unavailable');
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Stance shader could not be linked');
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

export function createStancePlayback(canvas, shot, { surface, poses, background, atlas }) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const program = programFor(gl);
  gl.useProgram(program);
  const location = name => gl.getUniformLocation(program, name);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const xy = gl.getAttribLocation(program, 'position');
  gl.vertexAttribPointer(xy, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(xy);
  const textures = [];
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  for (const [i, [name, image]] of [['subject', surface], ['room', background], ['motion', atlas]].entries()) {
    if (image.width > maxSize || image.height > maxSize) {
      destroy();
      throw new Error('Stance texture exceeds the device limit');
    }
    const texture = gl.createTexture();
    textures.push(texture);
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, name === 'subject');
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.uniform1i(location(name), i);
  }
  const cropUniform = location('crop');
  let currentCrop;
  function registerCrop(crop) {
    const [x, y, w, h] = crop;
    gl.uniform4f(cropUniform, x / 2560, y / 1440, w / 2560, h / 1440);
    currentCrop = crop;
  }
  registerCrop(shot.crop);
  gl.uniform2f(location('domain'), surface.width, surface.height);
  gl.uniform2f(location('grid'), shot.motion.gridWidth, shot.motion.gridHeight);
  gl.uniform2f(location('atlasSize'), atlas.width, atlas.height);
  gl.uniform1f(location('displacementScale'), shot.motion.scale);
  const tile = location('tile');
  gl.viewport(0, 0, canvas.width, canvas.height);
  let current = surface, currentRoom = background;
  function draw(frame) {
    const entry = poses.findLast(p => p.startFrame <= frame);
    const { surface: pose, crop } = entry;
    const room = entry.background ?? background;
    if (room !== currentRoom) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textures[1]);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, room);
      currentRoom = room;
    }
    if (crop !== currentCrop) registerCrop(crop);
    if (pose !== current) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, textures[0]);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, pose);
      current = pose;
    }
    gl.uniform2f(tile, frame % shot.motion.columns, Math.floor(frame / shot.motion.columns));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  function destroy() {
    for (const texture of textures) gl.deleteTexture(texture);
    gl.deleteBuffer(quad);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return { draw, destroy, lost: () => gl.isContextLost() };
}
