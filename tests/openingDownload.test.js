import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';
import { openingDownloadMB } from '../src/animation/openingDownload.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import files from '../src/unreal/studyAssets.json' with { type: 'json' };
import { unpackGlb } from '../tools/animation_cast_models.mjs';
import animationCastModels from '../tools/vite_animation_cast.mjs';

const styles = FACIAL_HAIR_STYLES.map(style => style.id).filter(id => id !== 'none');
const assetSize = path => statSync(new URL('../public/' + path, import.meta.url)).size;

function shavedHead(face) {
  const part = id => files[id] ? assetSize('assets/study-cast/' + files[id]) : 0;
  return part('face-' + face) + Math.max(...styles.map(style => part('beard-' + face + '-' + style)));
}

test('the opening size covers the largest cold download including both athletes', () => {
  // Use the same wrappers as the release, without a build or a network server.
  const plugin = animationCastModels();
  const version = JSON.parse(plugin.config().define.__JQ_ANIMATION_CAST_VERSION__);
  let serve;
  plugin.configureServer({ middlewares: { use(handler) { serve = handler; } } });
  const rival = Math.max(...ATHLETE_FACES.map(({ id }) => shavedHead(id)));
  let largest = 0;
  for (const { id } of ATHLETE_FACES) {
    for (const role of ['lead', 'other', 'lead-fitted-rival', 'other-fitted-rival']) {
      const url = `/assets/animation-cast/${version}/${id}/${role}/Bjj/opening.glb`;
      let wrapper;
      serve({ url }, { setHeader() {}, end(bytes) { wrapper = bytes; } }, error => assert.fail(error ?? url));
      const { doc } = unpackGlb(wrapper);
      // External buffers include the shared opening, collar and selected head.
      let bytes = wrapper.length + doc.buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
      // A shaved head uses compressed study parts instead of the GLB beard.
      for (const [index, layer] of doc.extras.jiuquestFacialHair.entries()) {
        const base = new URL('../public' + url, import.meta.url);
        const textureSize = style => statSync(new URL(layer.texture.replace('STYLE', style), base)).size;
        const beard = layer ? layer.bytes + Math.max(...styles.map(textureSize)) : 0;
        bytes += Math.max(index === 0 ? shavedHead(id) : rival, beard);
      }
      largest = Math.max(largest, bytes);
    }
  }
  assert.equal(openingDownloadMB, Math.ceil(largest / 1_000_000), `Largest opening is ${largest} bytes`);
});
