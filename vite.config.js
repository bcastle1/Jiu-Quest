import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import animationCastModels from './tools/vite_animation_cast.mjs';
import fontPreload from "./tools/vite_font_preload.mjs";
import licensedMusic from "./tools/vite_licensed_music.mjs";
import { standingMediaVersion } from "./tools/standing_media_version.mjs";
import { unityModelPreload } from "./tools/unity_release.mjs";
import { viteOutputStorage } from "./tools/output_storage.mjs";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// Pages records the same checkout and workflow run in release.json.
const releaseMarker = {
  name: 'jiuquest-release',
  apply: 'build',
  // The Unreal lobby needs a narrowly scoped isolation worker. Serve the
  // same versioned app there so accounts and matchmaking stay in sync.
  writeBundle({ dir }) {
    mkdirSync(join(dir, 'lobby'), { recursive: true });
    copyFileSync(join(dir, 'index.html'), join(dir, 'lobby/index.html'));
  },
  transformIndexHtml() {
    const { VITE_JQ_BUILD: commit, GITHUB_RUN_ID: run } = process.env;
    if (commit && run) return [{ tag: 'meta', attrs: { name: 'jq-build', content: commit, 'data-run': run } }];
  },
};

export default defineConfig({
  // fontPreload adds the heading typeface to the built index.html, so a first
  // visit starts downloading it with the page. It does nothing in the dev server.
  // licensedMusic tells the app which licensed tracks this build carries (docs/music.md).
  plugins: [react(), releaseMarker, fontPreload(), licensedMusic(), animationCastModels(), viteOutputStorage(fileURLToPath(new URL('./', import.meta.url)))],
  define: {
    __JQ_STANDING_MEDIA_VERSION__: JSON.stringify(standingMediaVersion(fileURLToPath(new URL('./public/', import.meta.url)))),
    __JQ_UNITY_MODEL_PRELOAD__: JSON.stringify(unityModelPreload()),
  },
  base: "/",
  // The app has one HTML entry. Do not scan ignored vendor/demo HTML trees.
  optimizeDeps: { entries: ["index.html"] },
  // Both Editors lock their caches and crash dumps. Their generated assets are
  // served separately; neither Editor internals nor the local SDK need HMR.
  server: { watch: { ignored: ["**/unity/JiuQuestCombat/**", "**/unreal/JiuQuestCharacters/**", "**/tmp/**"] } },
});
