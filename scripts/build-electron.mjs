import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

/** @type {import('esbuild').BuildOptions} */
const sharedOptions = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  tsconfig: path.join(rootDir, 'tsconfig.node.json'),
  logLevel: 'info',
};

async function run() {
  await Promise.all([
    build({
      ...sharedOptions,
      entryPoints: [path.join(rootDir, 'electron/main.ts')],
      outfile: path.join(rootDir, 'dist-electron/main.cjs'),
      external: ['electron', 'sql.js', 'chokidar', 'undici'],
    }),
    build({
      ...sharedOptions,
      entryPoints: [path.join(rootDir, 'electron/preload.ts')],
      outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
      external: ['electron'],
    }),
  ]);
}

run().catch((err) => {
  console.error('[build-electron] Failed:', err);
  process.exit(1);
});
