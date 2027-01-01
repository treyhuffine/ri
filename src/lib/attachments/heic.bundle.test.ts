/** The server is one bundled file (`tsup.config.ts`), so what it finds beside itself
 * from source isn't there once it's built. This runs the built code. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { HEIC_PHOTO } from '@/test/fixtures/heic';

const require = createRequire(import.meta.url);
let root: string;
afterEach(() => { vi.unstubAllEnvs(); if (root) fs.rmSync(root, { recursive: true, force: true }); });

it('converts a HEIC photo from the built server, loading libheif from the installation', async () => {
  // Beside the real one, where it finds its packages.
  fs.mkdirSync('dist', { recursive: true });
  root = fs.mkdtempSync(path.resolve('dist/.test-'));
  vi.stubEnv('RI_RUNTIME_REPO', process.cwd());
  await build({ entryPoints: [path.resolve('src/lib/attachments/heic.ts')], outfile: path.join(root, 'server.cjs'),
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', target: 'node22', logLevel: 'error' });
  const { heicToJpeg } = require(path.join(root, 'server.cjs')) as typeof import('./heic');
  expect(await sharp(await heicToJpeg(HEIC_PHOTO)).metadata()).toMatchObject({ format: 'jpeg', width: 64, height: 48 });
}, 30_000);
