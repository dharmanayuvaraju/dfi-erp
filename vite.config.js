import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));

// https://vite.dev/config/
export default defineConfig({
  root: resolve(rootDir, 'frontend'),
  envDir: rootDir,
  publicDir: resolve(rootDir, 'frontend/public'),
  plugins: [react()],
  server: {
    fs: {
      allow: [rootDir],
    },
  },
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: true,
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || '0.1.0'),
  },
});
