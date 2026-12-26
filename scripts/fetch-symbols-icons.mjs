#!/usr/bin/env node
// Vendor the Symbols icon theme (Miguel Solorio, MIT) into
// public/symbols-icons at install time, from one archive of a pinned commit.
//
// One request, asked again when GitHub turns it away: a file at a time was 319
// requests, and GitHub refusing some of them built releases with most icons
// missing. The set goes in whole or not at all, so what's there is complete.

import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as tar from 'tar';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Pin to a known-good commit so the icon set doesn't drift under us.
export const COMMIT = '66465133fff9acfcac18cfa5c02749dca243c62b';
const ARCHIVE = `https://codeload.github.com/miguelsolorio/vscode-symbols/tar.gz/${COMMIT}`;
/** Waits before asking again, about a minute in all. */
const RETRY_MS = [1_000, 4_000, 15_000, 40_000];

const missingIcons = (dir, manifest) =>
  Object.values(manifest.iconDefinitions ?? {}).filter((def) => def.iconPath && !existsSync(join(dir, def.iconPath)));

async function readManifest(dest) {
  try {
    return JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function download({ fetch, sleep, log }) {
  for (let tries = 0; ; tries++) {
    try {
      const res = await fetch(ARCHIVE);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (tries === RETRY_MS.length) throw new Error(`GitHub didn't send the icons after ${tries + 1} tries (${err.message}): ${ARCHIVE}`);
      log(`[symbols-icons] ${err.message}, asking again in ${RETRY_MS[tries] / 1000}s`);
      await sleep(RETRY_MS[tries]);
    }
  }
}

export async function fetchSymbolsIcons({
  dest = resolve(repoRoot, 'public/symbols-icons'),
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  log = console.log,
} = {}) {
  const have = await readManifest(dest);
  if (have?.commit === COMMIT && !missingIcons(dest, have).length) {
    log('[symbols-icons] already here');
    return;
  }

  const work = await mkdtemp(join(tmpdir(), 'symbols-icons-'));
  try {
    const archive = join(work, 'archive.tgz');
    await writeFile(archive, await download({ fetch, sleep, log }));
    await tar.x({ file: archive, cwd: work, strip: 1, filter: (path) => /^[^/]+\/src\/(symbol-icon-theme\.json$|icons\/)/.test(path) });

    const theme = JSON.parse(await readFile(join(work, 'src/symbol-icon-theme.json'), 'utf8'));
    // The page builds each address as `/symbols-icons/<files|folders>/<name>.svg`.
    const manifest = {
      commit: COMMIT,
      file: theme.file ?? 'file',
      folder: theme.folder ?? 'folder',
      folderExpanded: theme.folderExpanded ?? null,
      rootFolder: theme.rootFolder ?? theme.folder ?? 'folder',
      rootFolderExpanded: theme.rootFolderExpanded ?? null,
      iconDefinitions: Object.fromEntries(
        Object.entries(theme.iconDefinitions ?? {}).map(([name, def]) => [name, { iconPath: (def?.iconPath ?? '').replace(/^\.\/icons\//, '') }]),
      ),
      fileNames: theme.fileNames ?? {},
      fileExtensions: theme.fileExtensions ?? {},
      languageIds: theme.languageIds ?? {},
      folderNames: theme.folderNames ?? {},
      folderNamesExpanded: theme.folderNamesExpanded ?? {},
    };
    const icons = join(work, 'src/icons');
    const missing = missingIcons(icons, manifest);
    if (missing.length) throw new Error(`the archive lacks ${missing.length} icons, such as ${missing[0].iconPath}`);
    await writeFile(join(icons, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    // Copied beside it first: the temporary folder can be on another disk.
    const next = `${dest}.next`;
    await rm(next, { recursive: true, force: true });
    await mkdir(dirname(dest), { recursive: true });
    await cp(icons, next, { recursive: true });
    await rm(dest, { recursive: true, force: true });
    await rename(next, dest);
    log(`[symbols-icons] ${Object.keys(manifest.iconDefinitions).length} icons → public/symbols-icons/`);
  } catch (err) {
    // An older set still builds and shows icons. With none, the build can't go on, so say why here.
    if (!have) throw err;
    log(`[symbols-icons] kept the icons already here: ${err.message}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fetchSymbolsIcons().catch((err) => {
    console.error(`[symbols-icons] ${err.message}`);
    process.exit(1);
  });
}
