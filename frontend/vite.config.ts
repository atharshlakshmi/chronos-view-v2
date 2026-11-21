import { defineConfig } from 'vitest/config';

export default defineConfig({
  // .env lives at the repo root, shared with the backend.
  envDir: '..',
  server: { port: 5173 },
  test: { environment: 'node' },
});
