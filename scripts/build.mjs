import { build } from 'vite';
import { resolve } from 'node:path';
import { cpSync, chmodSync } from 'node:fs';
import {
  pruneExcalidrawLocalesPlugin,
  pruneMermaidBundlePlugin,
  shouldCopyExcalidrawFont,
  stripExcalidrawXiaolaiPlugin,
} from './bundle-plugins.mjs';

cpSync('packages/contracts/src/generated/validate.cjs', 'dist/contracts/src/generated/validate.cjs');
chmodSync('dist/cli/src/index.js', 0o755);
process.env.NODE_ENV = 'production';
await build({
  mode: 'production',
  root: resolve('packages/shell'),
  plugins: [stripExcalidrawXiaolaiPlugin(), pruneExcalidrawLocalesPlugin(), pruneMermaidBundlePlugin()],
  build: { outDir: resolve('dist/web'), emptyOutDir: true, assetsInlineLimit: 0 },
});

const fontsRoot = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts');
cpSync(fontsRoot, resolve('dist/web/excalidraw/fonts'), {
  recursive: true,
  filter: (sourcePath) => shouldCopyExcalidrawFont(fontsRoot, sourcePath),
});
