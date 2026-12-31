import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { alphaDownloads, PLATFORMS, passedPlatforms, readBuild, readBuilds, releaseNotes, stage } from './alpha-release.mjs';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-alpha-release-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const VERSION = '0.1.12-nightly.20270101.9';
const NEW = '242ea131f970aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OLD = '52f52c33bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const built = (commit: string, date: string, run: number) => ({ commit, date, run, number: run % 100 });
const notesFor = (builds: Record<string, ReturnType<typeof built> & { installerChecked?: boolean; notarized?: boolean }>) =>
  releaseNotes({ builds, commit: NEW, server: 'https://github.com', repo: 'dynamismlabs/ri', tag: 'nightly' });

// The names each build writes today (docs/nightly-builds.md), beside files that must stay out.
const ARTIFACTS: Record<string, string[]> = {
  'ri-alpha-darwin-arm64': ['Ri-0.1.0-arm64.dmg'],
  'ri-alpha-darwin-x64': ['Ri-0.1.0.dmg'],
  'ri-alpha-win32-x64': ['Ri-Setup-0.1.0-x64.exe'],
  'ri-alpha-linux-x64': ['Ri-0.1.0.AppImage', 'ri-desktop_0.1.0_amd64.deb'],
  'ri-alpha-linux-arm64': ['Ri-0.1.0-arm64.AppImage', 'ri-desktop_0.1.0_arm64.deb'],
};
function download(name: string, files: string[]) {
  fs.mkdirSync(path.join(root, name, 'desktop'), { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(root, name, 'desktop', file), file);
  fs.writeFileSync(path.join(root, name, 'ri-runtime-0.1.0.tar.gz'), 'runtime');
}

it('publishes every platform whose build job passed, and only those', () => {
  const jobs = [
    { name: 'targets', conclusion: 'success' },
    { name: 'Nightly macos-arm64', conclusion: 'success' },
    { name: 'Nightly macos-x64', conclusion: 'success' },
    { name: 'Nightly linux-x64', conclusion: 'success' },
    { name: 'Nightly linux-arm64', conclusion: 'cancelled' },
    { name: 'Nightly windows-x64', conclusion: 'failure' },
    { name: 'Publish the alpha release', conclusion: null },
  ];
  expect(passedPlatforms(jobs).map(platform => platform.target)).toEqual(['macos-arm64', 'macos-x64', 'linux-x64']);
});

it('renames each installer to its fixed name and leaves runtimes and fixtures behind', () => {
  for (const [name, files] of Object.entries(ARTIFACTS)) download(name, files);
  download('ri-alpha-win32-x64-upgrade-fixture', ['Ri-Setup-0.1.1-x64.exe']);
  const out = fs.mkdtempSync(path.join(root, 'publish-'));
  const staged = PLATFORMS.flatMap(platform => stage(platform, root, out)).map(file => path.basename(file));
  expect(staged).toEqual([
    'Ri-Nightly-mac-arm64.dmg', 'Ri-Nightly-mac-x64.dmg', 'Ri-Nightly-Setup-x64.exe',
    'Ri-Nightly-linux-x64.AppImage', 'Ri-Nightly-linux-x64.deb', 'Ri-Nightly-linux-arm64.AppImage', 'Ri-Nightly-linux-arm64.deb',
  ]);
  expect(fs.readdirSync(out).sort()).toEqual([...staged].sort());
  expect(fs.readFileSync(path.join(out, 'Ri-Nightly-Setup-x64.exe'), 'utf8')).toBe('Ri-Setup-0.1.0-x64.exe');
  expect(fs.readFileSync(path.join(out, 'Ri-Nightly-linux-arm64.deb'), 'utf8')).toBe('ri-desktop_0.1.0_arm64.deb');
});

it('refuses a build that is missing an installer before anything moves', () => {
  download('ri-alpha-linux-x64', ['Ri-0.1.0.AppImage']);
  const linux = PLATFORMS.find(platform => platform.target === 'linux-x64')!;
  expect(() => stage(linux, root, root)).toThrow(/linux-x64 needs one installer matching .*deb.*found none/);
  expect(fs.existsSync(path.join(root, 'ri-alpha-linux-x64', 'desktop', 'Ri-0.1.0.AppImage'))).toBe(true);
});

it('links every fixed file and says which build it came from', () => {
  const builds = Object.fromEntries(PLATFORMS.map(platform => [platform.target, built(NEW, '2026-11-16', 43990000123)]));
  const notes = notesFor(builds);
  for (const name of PLATFORMS.flatMap(platform => platform.files.map(([, file]) => file))) {
    expect(notes).toContain(`[${name}](https://github.com/dynamismlabs/ri/releases/download/nightly/${name})`);
  }
  expect(notes).toContain('built from [242ea13](https://github.com/dynamismlabs/ri/commit/242ea131f970aaaaaaaaaaaaaaaaaaaaaaaaaaaa) on November 16, 2026.');
  expect(notes).toContain('| Windows x64 | [Ri-Nightly-Setup-x64.exe](https://github.com/dynamismlabs/ri/releases/download/nightly/Ri-Nightly-Setup-x64.exe) | [242ea13](https://github.com/dynamismlabs/ri/commit/242ea131f970aaaaaaaaaaaaaaaaaaaaaaaaaaaa) | November 16, 2026 | [#23](https://github.com/dynamismlabs/ri/actions/runs/43990000123) |');
  expect(notes).not.toContain('is older');
  expect(notes).toMatch(/More info, then Run anyway/);
  expect(notes).toMatch(/Privacy & Security, and choose Open Anyway/);
  expect(notes).toMatch(/chmod \+x Ri-Nightly-linux-x64\.AppImage/);
  expect(readBuilds(notes)).toEqual(builds);
});

it('says which platform kept an older file, and shows one never built as missing', () => {
  const builds = {
    'macos-arm64': built(NEW, '2026-11-16', 2),
    'macos-x64': built(NEW, '2026-11-16', 2),
    'windows-x64': built(OLD, '2026-11-09', 1),
    'linux-x64': built(NEW, '2026-11-16', 2),
  };
  const notes = notesFor(builds);
  expect(notes).toContain('**Windows x64 is older.** No newer build of it has passed, so its file is still from [52f52c3](https://github.com/dynamismlabs/ri/commit/52f52c33bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) on November 9, 2026.');
  expect(notes.match(/is older/g)).toHaveLength(1);
  expect(notes).toContain('| Linux arm64 | Not built yet | | | |');
  expect(notes).not.toContain('releases/download/nightly/Ri-Nightly-linux-arm64');
});

it('writes public copy without long dashes or semicolons, and starts fresh without notes', () => {
  const notes = notesFor({ 'windows-x64': built(OLD, '2026-11-09', 1) });
  const visible = notes.replace(/<!--[\s\S]*?-->/g, '');
  expect(visible).not.toMatch(/[—–;]/);
  expect(readBuilds(null)).toEqual({});
  expect(readBuilds('Notes someone wrote by hand')).toEqual({});
});

it('shows installer qualification separately from an untested or older recorded file', () => {
  const notes = notesFor({
    'macos-arm64': { ...built(NEW, '2026-11-19', 3), installerChecked: true },
    'windows-x64': { ...built(NEW, '2026-11-19', 3), installerChecked: false },
    'linux-x64': built(OLD, '2026-11-09', 1),
  });
  expect(notes).toContain('| Installer checks |');
  expect(notes.split('\n').find(line => line.startsWith('| Mac, Apple silicon |'))).toMatch(/\| Passed \|$/);
  expect(notes.split('\n').find(line => line.startsWith('| Windows x64 |'))).toMatch(/\| Not run \|$/);
  expect(notes.split('\n').find(line => line.startsWith('| Linux x64 |'))).toMatch(/\| Not recorded \|$/);
});

describe('publishing command with a local GitHub stand-in', () => {
  beforeEach(() => {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    for (const [name, files] of Object.entries(ARTIFACTS)) {
      download(name, files);
      fs.writeFileSync(path.join(root, name, 'build.json'), JSON.stringify({ commit: NEW, version: VERSION, builtAt: '2026-11-19T10:00:00Z', notarized: true }));
    }
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ body: '', assets: [] }));
    fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const args=process.argv.slice(2),file=process.env.MOCK_RELEASE;
fs.appendFileSync(process.env.API_LOG,JSON.stringify(args)+'\\n');
if(args[0]==='api'&&args[1].includes('/checks.yml/runs?'))console.log(process.env.MOCK_CHECKS);
else if(args[0]==='api'&&args[1].includes('/jobs?'))console.log(process.env.MOCK_JOBS);
else if(args[0]==='api'&&args[1].endsWith('/releases/tags/nightly'))console.log(fs.readFileSync(file,'utf8'));
else if(args[0]==='api'&&args.includes('PATCH'))console.log('{}');
else if(args[0]==='release'&&args[2]==='nightly'){
 const release=JSON.parse(fs.readFileSync(file,'utf8'));
 if(args[1]==='upload')for(const name of args.slice(args.indexOf('--clobber')+1)){
  const bytes=fs.readFileSync(name);release.assets.push({name:path.basename(name),size:bytes.length,digest:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')});
 }
 else if(args[1]==='edit')release.body=fs.readFileSync(args[args.indexOf('--notes-file')+1],'utf8');
 else process.exit(2);
 fs.writeFileSync(file,JSON.stringify(release));
}else process.exit(3);
`, { mode: 0o700 });
  });
  const run = (env: Record<string, string> = {}, failed?: string) => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, 'alpha-release.mjs'), root], {
      encoding: 'utf8', env: { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, GH_TOKEN: 'test',
        GITHUB_REPOSITORY: 'example/ri', GITHUB_SERVER_URL: 'https://github.com', GITHUB_SHA: NEW, GITHUB_RUN_ID: '9', GITHUB_RUN_NUMBER: '9', GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', RI_NIGHTLY_VERSION: VERSION,
        GITHUB_OUTPUT: path.join(root, 'output'), RI_ALPHA_INSTALLER_CHECKS: 'true', MOCK_RELEASE: path.join(root, 'release.json'), API_LOG: path.join(root, 'api'),
        MOCK_CHECKS: JSON.stringify({ workflow_runs: [{ head_sha: NEW, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }] }),
        MOCK_JOBS: JSON.stringify({ jobs: PLATFORMS.map(({ target }) => ({ name: `Nightly ${target}`, conclusion: target === failed ? 'failure' : 'success' })) }), ...env },
    });
    const calls = fs.readFileSync(path.join(root, 'api'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]);
    return { ...result, calls, release: JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8')) };
  };

  it('publishes a checked nightly as a prerelease with checksums and qualified per-platform records', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.filter(args => args[0] === 'release').every(args => args[2] === 'nightly')).toBe(true);
    const edit = result.calls.find(args => args[0] === 'release' && args[1] === 'edit')!;
    expect(edit).toEqual(expect.arrayContaining(['--prerelease', '--latest=false', '--title', 'Ri Nightly']));
    expect(result.release.assets.map((asset: { name: string }) => asset.name)).toEqual(expect.arrayContaining(['SHA256SUMS', 'downloads.json']));
    const records = readBuilds(result.release.body);
    expect(Object.keys(records)).toHaveLength(5);
    expect(Object.values(records).every((record: unknown) => (record as { installerChecked: boolean }).installerChecked)).toBe(true);
    expect(fs.readFileSync(path.join(root, 'output'), 'utf8')).toContain('published=true');
    const work = fs.readdirSync(root).find(name => name.startsWith('publish-'))!;
    expect(JSON.parse(fs.readFileSync(path.join(root, work, 'downloads.json'), 'utf8'))).toMatchObject({ channel: 'nightly', version: VERSION });
    expect(result.calls.some(args => args.some(arg => /(?:tags|download)\/alpha/.test(arg)))).toBe(false);
    expect(result.release.body).toContain('replaces your normal Ri and uses your real data');
  });

  it.each(['failed installer', 'disabled checks', 'wrong commit', 'wrong version', 'manual run', 'branch', 'unpassed Checks'])('leaves the existing release untouched for a nightly with %s', failure => {
    if (failure === 'wrong commit') fs.writeFileSync(path.join(root, PLATFORMS[0].artifact, 'build.json'), JSON.stringify({ commit: OLD, builtAt: '2026-11-19T10:00:00Z' }));
    if (failure === 'wrong version') fs.writeFileSync(path.join(root, PLATFORMS[0].artifact, 'build.json'), JSON.stringify({ commit: NEW, version: '0.1.11' }));
    const overrides: Record<string, Record<string, string>> = {
      'disabled checks': { RI_ALPHA_INSTALLER_CHECKS: 'false' }, 'manual run': { GITHUB_EVENT_NAME: 'workflow_dispatch' },
      branch: { GITHUB_REF: 'refs/heads/feature' }, 'unpassed Checks': { MOCK_CHECKS: JSON.stringify({ workflow_runs: [] }) },
    };
    const result = run(overrides[failure] ?? {}, failure === 'failed installer' ? 'windows-x64' : undefined);
    expect(result.status).not.toBe(0);
    expect(result.calls.every(args => args[0] === 'api' && !args.includes('PATCH'))).toBe(true);
    expect(result.calls[0][0]).toBe('api');
    expect(result.release).toEqual({ body: '', assets: [] });
    expect(fs.existsSync(path.join(root, 'output'))).toBe(false);
  });
});

it('names each platform as the website lists it', () => {
  expect(PLATFORMS.map(platform => `${platform.target}=${platform.platform}-${platform.arch}`)).toEqual([
    'macos-arm64=darwin-arm64', 'macos-x64=darwin-x64', 'windows-x64=win32-x64', 'linux-x64=linux-x64', 'linux-arm64=linux-arm64',
  ]);
  for (const platform of PLATFORMS) expect(platform.artifact).toBe(`ri-alpha-${platform.platform}-${platform.arch}`);
});

it('reads what each build recorded, and refuses a build that recorded nothing', () => {
  download('ri-alpha-linux-x64', ARTIFACTS['ri-alpha-linux-x64']);
  const linux = PLATFORMS.find(platform => platform.target === 'linux-x64')!;
  expect(() => readBuild(linux, root)).toThrow(/linux-x64 has no build\.json/);
  fs.writeFileSync(path.join(root, 'ri-alpha-linux-x64', 'build.json'), JSON.stringify({ commit: NEW, version: VERSION, builtAt: '2026-11-19T10:00:00Z', notarized: false }));
  expect(readBuild(linux, root)).toMatchObject({ builtAt: '2026-11-19T10:00:00Z', notarized: false });
});

describe('downloads.json and SHA256SUMS', () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const asset = (name: string, updated: string) => ({ name, size: 1000, digest: `sha256:${sha(`old ${name}`)}`, updated_at: updated });
  // The release as an earlier run left it: every file, with the digests GitHub recorded.
  const assets = [
    ...['Ri-Nightly-mac-arm64.dmg', 'Ri-Nightly-mac-x64.dmg', 'Ri-Nightly-Setup-x64.exe', 'Ri-Nightly-linux-x64.AppImage', 'Ri-Nightly-linux-x64.deb'].map(name => asset(name, '2026-11-17T23:29:02Z')),
    { name: 'Ri-Nightly-linux-arm64.deb', size: 5, digest: null, updated_at: '2026-11-17T23:28:52Z' },
    { name: 'SHA256SUMS', size: 10, digest: `sha256:${sha('sums')}`, updated_at: '2026-11-17T23:29:02Z' },
  ];
  const describeFor = (builds: Record<string, object>, local: Map<string, { sha256: string, size: number }>) => alphaDownloads({
    builds, local, assets, version: '0.1.0', commit: NEW, publishedAt: Date.parse('2026-11-19T12:00:00.789Z'),
    server: 'https://github.com', repo: 'dynamismlabs/ri', tag: 'nightly',
  });

  it('describes this run\'s files from their bytes and kept ones from the release', () => {
    const builds = {
      'macos-arm64': { ...built(NEW, '2026-11-19', 3), builtAt: '2026-11-19T11:00:00Z', notarized: true },
      'macos-x64': built(OLD, '2026-11-17', 2),
      'windows-x64': built(OLD, '2026-11-17', 2),
      'linux-x64': built(OLD, '2026-11-17', 2),
      'linux-arm64': built(OLD, '2026-11-17', 2),
    };
    const local = new Map([['Ri-Nightly-mac-arm64.dmg', { sha256: sha('new dmg'), size: 42 }]]);
    const { downloads, sums } = describeFor(builds, local);
    expect(Object.keys(downloads)).toEqual(['format', 'channel', 'version', 'commit', 'publishedAt', 'notesUrl', 'files']);
    expect(downloads).toMatchObject({ format: 1, channel: 'nightly', version: '0.1.0', commit: '242ea13', publishedAt: '2026-11-19T12:00:00Z', notesUrl: 'https://github.com/dynamismlabs/ri/releases/tag/nightly' });
    expect(downloads.files.map((file: { name: string }) => file.name)).toEqual([
      'Ri-Nightly-mac-arm64.dmg', 'Ri-Nightly-mac-x64.dmg', 'Ri-Nightly-Setup-x64.exe', 'Ri-Nightly-linux-x64.AppImage', 'Ri-Nightly-linux-x64.deb',
    ]);
    expect(downloads.files[0]).toEqual({
      platform: 'mac', arch: 'arm64', kind: 'dmg', name: 'Ri-Nightly-mac-arm64.dmg', url: 'https://github.com/dynamismlabs/ri/releases/download/nightly/Ri-Nightly-mac-arm64.dmg',
      sha256: sha('new dmg'), size: 42, commit: '242ea13', builtAt: '2026-11-19T11:00:00Z',
    });
    // A file from before build.json existed is dated by its upload.
    expect(downloads.files[2]).toMatchObject({ platform: 'windows', arch: 'x64', kind: 'exe', sha256: sha('old Ri-Nightly-Setup-x64.exe'), size: 1000, commit: '52f52c3', builtAt: '2026-11-17T23:29:02Z' });
    // A file GitHub has no digest for, or a platform never built, isn't offered.
    expect(sums.trim().split('\n')).toEqual(downloads.files.map((file: { name: string, sha256: string }) => `${file.sha256}  ${file.name}`).sort((a: string, b: string) => (a.split('  ')[1] < b.split('  ')[1] ? -1 : 1)));
    expect(sums).not.toContain('SHA256SUMS');
  });

  it('starts the first release from this run\'s files alone', () => {
    const local = new Map([['Ri-Nightly-Setup-x64.exe', { sha256: sha('exe'), size: 7 }]]);
    const { downloads } = alphaDownloads({
      builds: { 'windows-x64': { ...built(NEW, '2026-11-19', 3), builtAt: '2026-11-19T10:50:00Z' } }, local, assets: [], version: '0.1.0', commit: NEW,
      publishedAt: Date.parse('2026-11-19T12:00:00Z'), server: 'https://github.com', repo: 'dynamismlabs/ri', tag: 'nightly',
    });
    expect(downloads.files).toHaveLength(1);
    expect(downloads.files[0]).toMatchObject({ platform: 'windows', kind: 'exe', size: 7, builtAt: '2026-11-19T10:50:00Z' });
  });
});

it('tells Mac users to approve the first launch only while a Mac build isn\'t notarized', () => {
  const notarized = { ...built(NEW, '2026-11-19', 3), notarized: true };
  const signedNotes = notesFor({ 'macos-arm64': notarized, 'macos-x64': notarized });
  expect(signedNotes).toContain('**Mac.** Open the DMG and drag Ri into Applications, then open Ri. Ri needs macOS 13.5 or newer.');
  expect(signedNotes).not.toContain('Open Anyway');
  const mixed = notesFor({ 'macos-arm64': notarized, 'macos-x64': built(OLD, '2026-11-09', 1) });
  expect(mixed).toContain('The Mac, Intel build is not notarized by Apple, so macOS blocks the first launch.');
  expect(notesFor({ 'macos-x64': built(OLD, '2026-11-09', 1) })).toContain('Nightly builds are not notarized by Apple');
  expect(signedNotes).toContain('compare it with `SHA256SUMS`, or run `gh attestation verify <file> --repo dynamismlabs/ri`');
});
