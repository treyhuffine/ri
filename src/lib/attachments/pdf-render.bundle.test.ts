/** The server is one bundled file (`tsup.config.ts`), so what it finds beside itself
 * from source isn't there once it's built. This runs the built code. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { makePdf } from '@/test/fixtures/pdf';

const require = createRequire(import.meta.url);
let root: string;
afterEach(() => { vi.unstubAllEnvs(); if (root) fs.rmSync(root, { recursive: true, force: true }); });

it('renders a PDF from the built server, loading its reader from the installation', async () => {
  // Beside the real one, where it finds its packages.
  fs.mkdirSync('dist', { recursive: true });
  root = fs.mkdtempSync(path.resolve('dist/.test-'));
  vi.stubEnv('RI_ROOT', path.join(root, 'home'));
  vi.stubEnv('RI_CONFIG_DIR', '');
  vi.stubEnv('RI_WORK_DIR', '');
  vi.stubEnv('RI_RUNTIME_REPO', process.cwd());
  await build({ entryPoints: [path.resolve('src/lib/attachments/pdf-render.ts')], outfile: path.join(root, 'server.cjs'),
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', target: 'node22', logLevel: 'error' });
  const { renderPdfPage, pdfVersion, PDF_THUMBNAIL_WIDTH } = require(path.join(root, 'server.cjs')) as typeof import('./pdf-render');
  const file = path.join(root, 'sample.pdf');
  fs.writeFileSync(file, makePdf(['The bundled resolver works']));
  const rendered = await renderPdfPage(file, await pdfVersion(file), { page: 1, width: PDF_THUMBNAIL_WIDTH });
  expect(rendered.pages).toBe(1);
  expect(rendered.bytes.length).toBeGreaterThan(100);
}, 30_000);
