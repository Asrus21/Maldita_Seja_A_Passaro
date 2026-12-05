import { build } from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
const comum = { bundle: true, sourcemap: false, logLevel: 'warning', target: 'es2022' };
await Promise.all([
  build({ ...comum, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.js', platform: 'node', format: 'cjs', packages: 'external' }),
  build({ ...comum, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...comum, entryPoints: ['src/renderer/renderer.ts'], outfile: 'dist/renderer/renderer.js', platform: 'browser', format: 'iife' }),
  build({ ...comum, entryPoints: ['src/renderer/tema.ts'], outfile: 'dist/renderer/tema.js', platform: 'browser', format: 'iife' }),
]);
for (const f of ['index.html', 'styles.css']) fs.copyFileSync(`src/renderer/${f}`, `dist/renderer/${f}`);
console.log('build ok');
