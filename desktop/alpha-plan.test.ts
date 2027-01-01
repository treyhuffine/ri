import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planAlpha } from './alpha-plan.mjs';
import { PLATFORMS } from './alpha-release.mjs';

const COMMIT = 'a'.repeat(40), OLD = 'b'.repeat(40);
const published = () => [...PLATFORMS.flatMap(platform => platform.files.map(([, name]) => name)), 'SHA256SUMS', 'downloads.json'].map(name => ({ name: String(name), size: 5, digest: `sha256:${'c'.repeat(64)}` }));
const qualified = () => Object.fromEntries(PLATFORMS.map(({ target }) => [target, { commit: COMMIT, installerChecked: true, run: 7 }]));

it('keeps manual builds available for all platforms or one target', () => {
  expect(planAlpha({ target: '' })).toMatchObject({ needed: true, installerChecks: false });
  expect(planAlpha({}).matrix.include).toHaveLength(5);
  expect(planAlpha({ target: 'windows-x64' }).matrix.include).toEqual([{ target: 'windows-x64', os: 'windows-2025', platform: 'win32', arch: 'x64' }]);
  expect(() => planAlpha({ target: 'unknown' })).toThrow('Choose a supported target');
});

it('makes every nightly exercise fresh installers on all five native targets', () => {
  const plan = planAlpha({ nightly: true, commit: COMMIT, checksPassed: true });
  expect(plan).toMatchObject({ needed: true, installerChecks: true });
  expect(plan.matrix.include.map(({ target }) => target)).toEqual(PLATFORMS.map(({ target }) => target));
  expect(() => planAlpha({ nightly: true, commit: COMMIT, target: 'linux-x64' })).toThrow('every platform');
  expect(() => planAlpha({ nightly: true, commit: COMMIT, installerRun: '123' })).toThrow('fresh installers');
  expect(() => planAlpha({ nightly: true })).toThrow('exact commit');
});

it('waits for Checks before reserving nightly runners', () => {
  expect(planAlpha({ nightly: true, commit: COMMIT })).toMatchObject({ needed: false, installerChecks: true });
});

it('skips a commit only after every current installer passed its lifecycle checks', () => {
  expect(planAlpha({ nightly: true, commit: COMMIT, checksPassed: true, publicationPassed: true, assets: published(), builds: qualified() }).needed).toBe(false);
});

it.each(['missing', 'older', 'unchecked'])('retries a nightly when one installer is %s', condition => {
  const builds = qualified();
  if (condition === 'missing') delete builds['windows-x64'];
  else if (condition === 'older') builds['windows-x64'].commit = OLD;
  else builds['windows-x64'].installerChecked = false;
  expect(planAlpha({ nightly: true, commit: COMMIT, checksPassed: true, publicationPassed: true, assets: published(), builds }).needed).toBe(true);
});

it.each(['missing installer', 'missing manifest', 'missing digest', 'failed publication'])('repairs a qualified preview after %s', failure => {
  const assets = published();
  if (failure === 'missing installer') assets.shift();
  if (failure === 'missing manifest') assets.pop();
  if (failure === 'missing digest') assets[0].digest = '';
  expect(planAlpha({ nightly: true, commit: COMMIT, checksPassed: true, publicationPassed: failure !== 'failed publication', assets, builds: qualified() }).needed).toBe(true);
});

it('retains the explicit opt-in when manually retesting existing bytes', () => {
  expect(() => planAlpha({ installerRun: '123' })).toThrow('Enable installer_checks');
  expect(planAlpha({ installerRun: '123', installerChecks: true, target: 'macos-arm64' })).toMatchObject({ needed: true, installerChecks: true });
});

describe('workflow command', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-alpha-plan-'));
    // The command gets only read APIs. This stand-in never contacts GitHub.
    const mock = `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);fs.appendFileSync(process.env.API_LOG,JSON.stringify(args)+'\\n');
if(process.env.API_ERROR){console.error(process.env.API_ERROR);process.exit(1)}
if(args[0]!=='api')process.exit(2);
if(args[1].includes('/checks.yml/runs?'))console.log(process.env.CHECKS_RESPONSE);
else if(args[1].endsWith('/actions/runs/7'))console.log(process.env.PUBLICATION_RESPONSE);
else if(args[1].endsWith('/releases/tags/nightly')){if(process.env.RELEASE_RESPONSE)console.log(process.env.RELEASE_RESPONSE);else{console.error('gh: Not Found (HTTP 404)');process.exit(1)}}
else process.exit(3);
`;
    fs.writeFileSync(path.join(root, 'gh'), mock, { mode: 0o700 });
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const run = (env: Record<string, string> = {}) => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, 'alpha-plan.mjs')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}`, GH_TOKEN: 'test', NIGHTLY: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'example/ri', GITHUB_SHA: COMMIT, GITHUB_RUN_NUMBER: '9',
        GITHUB_OUTPUT: path.join(root, 'output'), GITHUB_STEP_SUMMARY: path.join(root, 'summary'), API_LOG: path.join(root, 'api'),
        CHECKS_RESPONSE: JSON.stringify({ workflow_runs: [{ head_sha: COMMIT, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }] }),
        PUBLICATION_RESPONSE: JSON.stringify({ head_sha: COMMIT, head_branch: 'main', path: '.github/workflows/alpha.yml', status: 'completed', conclusion: 'success' }),
        TARGET: '', INSTALLER_RUN: '', INSTALLER_CHECKS: '', ...env },
    });
    const output = fs.existsSync(path.join(root, 'output')) ? fs.readFileSync(path.join(root, 'output'), 'utf8') : '';
    const calls = fs.existsSync(path.join(root, 'api')) ? fs.readFileSync(path.join(root, 'api'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]) : [];
    return { ...result, output, calls };
  };

  it('plans the first nightly when no alpha release exists, without writing to GitHub', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toContain('needed=true\ninstaller_checks=true\n');
    expect(result.calls).toEqual([
      ['api', `repos/example/ri/actions/workflows/checks.yml/runs?head_sha=${COMMIT}&event=push&status=success&per_page=1`],
      ['api', 'repos/example/ri/releases/tags/nightly'],
    ]);
  });

  it.each([
    { head_sha: OLD }, { head_branch: 'feature' }, { event: 'pull_request' }, { conclusion: 'failure' }, { status: 'in_progress' },
  ])('does not accept another commit or an unpassed main run: %j', override => {
    const result = run({ CHECKS_RESPONSE: JSON.stringify({ workflow_runs: [{ head_sha: COMMIT, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', ...override }] }) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toContain('needed=false');
    expect(result.calls).toHaveLength(1);
  });

  it('skips already qualified unchanged installers, preserving their existing downloads', () => {
    const result = run({ RELEASE_RESPONSE: JSON.stringify({ body: `<!-- nightly-builds ${JSON.stringify(qualified())} -->`, assets: published() }) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toContain('needed=false');
    expect(fs.readFileSync(path.join(root, 'summary'), 'utf8')).toContain('already passed');
  });

  it('retries if the earlier publication failed after recording its installer results', () => {
    const result = run({ RELEASE_RESPONSE: JSON.stringify({ body: `<!-- nightly-builds ${JSON.stringify(qualified())} -->`, assets: published() }),
      PUBLICATION_RESPONSE: JSON.stringify({ head_sha: COMMIT, head_branch: 'main', path: '.github/workflows/alpha.yml', status: 'completed', conclusion: 'failure' }) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toContain('needed=true');
    expect(result.calls).toHaveLength(3);
  });

  it('fails on an API permission or network error instead of treating it as a missing release', () => {
    const result = run({ API_ERROR: 'gh: Resource not accessible (HTTP 403)' });
    expect(result.status).not.toBe(0);
    expect(result.output).toBe('');
  });

  it('requires main for a nightly and makes no API calls for manual branch previews', () => {
    const rejected = run({ GITHUB_REF: 'refs/heads/feature' });
    expect(rejected.status).not.toBe(0);
    expect(rejected.calls).toEqual([]);
    const manual = run({ NIGHTLY: 'false', GITHUB_REF: 'refs/heads/feature' });
    expect(manual.status, manual.stderr).toBe(0);
    expect(manual.output).toContain('needed=true\ninstaller_checks=false');
    expect(manual.calls).toEqual([]);
  });

  it('gives only a nightly a nightly version, which is what publishing goes by', () => {
    expect(run().output).toMatch(/^nightly_version=\d+\.\d+\.\d+-nightly\.\d{8}\.9$/m);
    fs.rmSync(path.join(root, 'output'));
    expect(run({ NIGHTLY: 'false' }).output).toMatch(/^nightly_version=$/m);
  });

  it.each<Record<string, string>>([{ TARGET: 'macos-x64' }, { INSTALLER_RUN: '123' }])('refuses a nightly started by hand with %j, before building anything', env => {
    const result = run({ TARGET: 'all', ...env });
    expect(result.status).not.toBe(0);
    expect(result.output).toBe('');
  });
});
