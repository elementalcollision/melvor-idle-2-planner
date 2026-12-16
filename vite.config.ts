import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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