import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { localSavePlugin } from './scripts/local-save-plugin';

/**
 * public/game-data/ holds what `npm run ingest` read from the player's own install: the game's data and its art.
 * The dev server serves it, but it must never ship: Vite copies public/ into every build, and the Tauri app bundles
 * the build. So it is taken back out of the build output.
 */
function keepGameDataLocal(): Plugin {
  let outDir = 'dist';
  return {
    name: 'keep-game-data-local',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    async closeBundle() { await rm(join(outDir, 'game-data'), { recursive: true, force: true }); },
  };
}

export default defineConfig({
  // localSavePlugin lets the planner follow the game's autosaves while it runs on this computer.
  plugins: [react(), tailwindcss(), localSavePlugin(), keepGameDataLocal()],
  // brotli-wasm locates its .wasm file relative to its own module; pre-bundling would break that.
  optimizeDeps: {
    exclude: ['brotli-wasm'],
  },
  server: {
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  test: {
    environment: 'node',
  },
});