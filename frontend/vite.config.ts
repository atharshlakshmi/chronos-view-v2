import { isAbsolute, resolve } from 'node:path';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { panoStorePlugin } from './vite-plugins/panoStore.ts';

const repoRoot = resolve(import.meta.dirname, '..');

export default defineConfig(({ mode }) => {
  // '' prefix: also read non-VITE vars (CHRONOS_DATA_DIR) for the dev plugin; they never reach the bundle.
  const env = loadEnv(mode, repoRoot, '');
  const dataDir = env.CHRONOS_DATA_DIR || './data';
  return {
    // .env lives at the repo root, shared with the backend.
    envDir: repoRoot,
    server: { port: 5173 },
    // Two pages: the app (index.html) and the landing page (landing/index.html, at /landing/).
    build: {
      rollupOptions: {
        input: { app: resolve(import.meta.dirname, 'index.html'), landing: resolve(import.meta.dirname, 'landing/index.html') },
      },
    },
    plugins: [panoStorePlugin(isAbsolute(dataDir) ? dataDir : resolve(repoRoot, dataDir))],
    test: { environment: 'node' },
  };
});
