import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import manifest from '../../public/symbols-icons/manifest.json';
import { fileIconUrl, folderIconUrl } from './file-icons';

it('has every icon the manifest names', () => {
  const missing = Object.values(manifest.iconDefinitions).filter(({ iconPath }) => !fs.existsSync(path.join('public/symbols-icons', iconPath)));
  expect(missing).toEqual([]);
});

it('finds a file by its name, then its longest extension, then falls back', () => {
  expect(fileIconUrl('page.tsx')).toMatch(/^\/symbols-icons\/files\/.+\.svg$/);
  expect(fileIconUrl('page.tsx')).not.toBe(fileIconUrl('no-such-kind.zzz'));
  expect(folderIconUrl('anything', false)).toMatch(/^\/symbols-icons\/folders\/.+\.svg$/);
});
