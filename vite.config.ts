import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { localSavePlugin } from './scripts/local-save-plugin';

export default defineConfig({
  // localSavePlugin lets the planner follow the game's autosaves while it runs on this computer.
  plugins: [react(), tailwindcss(), localSavePlugin()],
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