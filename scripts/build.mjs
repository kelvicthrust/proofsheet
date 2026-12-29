import { build } from 'vite';
import { resolve } from 'node:path';
import { cpSync, chmodSync } from 'node:fs';
cpSync('packages/contracts/src/generated/validate.cjs', 'dist/contracts/src/generated/validate.cjs');
chmodSync('dist/cli/src/index.js', 0o755);
process.env.NODE_ENV = 'production';
await build({
  mode: 'production',
  root: resolve('packages/shell'),
  build: { outDir: resolve('dist/web'), emptyOutDir: true, assetsInlineLimit: 0 },
});

cpSync('node_modules/@excalidraw/excalidraw/dist/prod/fonts', 'dist/web/excalidraw/fonts', {
  recursive: true,
});
