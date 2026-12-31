/** Plan nightly previews and manual alpha builds before reserving native runners. */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, readBuilds } from './alpha-release.mjs';
import { nightlyVersion } from './nightly-version.mjs';

function currentPreview(commit, builds, assets) {
  const names = [...PLATFORMS.flatMap(platform => platform.files.map(([, name]) => name)), 'SHA256SUMS', 'downloads.json'];
  return PLATFORMS.every(platform => builds[platform.target]?.commit === commit && builds[platform.target]?.installerChecked === true)
    && names.every(name => assets.some(asset => asset.name === name && Number.isSafeInteger(asset.size) && asset.size > 0 && /^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '')));
}

export function planAlpha({ nightly = false, target = 'all', installerRun = '', installerChecks = false, commit = '', builds = {}, assets = /** @type {{ name: string, size: number, digest?: string | null }[]} */ ([]), checksPassed = false, publicationPassed = false }) {
  target ||= 'all';
  if (nightly && !/^[0-9a-f]{40}$/.test(commit)) throw new Error('A nightly needs one exact commit');
  if (nightly && installerRun) throw new Error('A nightly builds fresh installers');
  if (nightly && target !== 'all') throw new Error('A nightly builds every platform');
  if (installerRun && !installerChecks) throw new Error('Enable installer_checks when reusing installers');
  const selected = PLATFORMS.filter(platform => target === 'all' || platform.target === target);
  if (!selected.length) throw new Error('Choose a supported target');
  const current = nightly && publicationPassed && currentPreview(commit, builds, assets);
  const needed = !nightly || (checksPassed && !current);
  const reason = !nightly ? 'Manual alpha build requested.'
    : !checksPassed ? 'Checks have not passed for this commit. Keeping the previous preview.'
    : current ? 'Every installer for this commit has already passed. Keeping the current preview.'
    : 'Building all five nightly previews with installer checks.';
  return {
    matrix: { include: selected.map(({ target, os, platform, arch }) => ({ target, os, platform, arch })) },
    needed, installerChecks: nightly || installerChecks, reason,
  };
}

function github(endpoint, optional = false) {
  try { return JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); }
  catch (error) {
    if (optional && /HTTP 404/.test(String(error.stderr))) return null;
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const nightly = process.env.GITHUB_EVENT_NAME === 'schedule';
  const commit = process.env.GITHUB_SHA;
  let builds = {}, assets = /** @type {{ name: string, size: number, digest?: string | null }[]} */ ([]), checksPassed = false, publicationPassed = false;
  if (nightly) {
    const repo = process.env.GITHUB_REPOSITORY;
    if (process.env.GITHUB_REF !== 'refs/heads/main' || !repo || !/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Nightly previews run from main at one exact commit');
    const runs = github(`repos/${repo}/actions/workflows/checks.yml/runs?head_sha=${commit}&event=push&status=success&per_page=1`);
    checksPassed = runs.workflow_runs.some(run => run.head_sha === commit && run.head_branch === 'main' && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success');
    if (checksPassed) {
      const release = github(`repos/${repo}/releases/tags/nightly`, true);
      builds = readBuilds(release?.body);
      assets = release?.assets ?? [];
      const runs = [...new Set(PLATFORMS.map(platform => builds[platform.target]?.run))];
      if (currentPreview(commit, builds, assets) && runs.length === 1 && Number.isSafeInteger(runs[0]) && runs[0] > 0) {
        const prior = github(`repos/${repo}/actions/runs/${runs[0]}`, true);
        publicationPassed = prior?.head_sha === commit && prior.head_branch === 'main' && typeof prior.path === 'string' && prior.path.split('@')[0] === '.github/workflows/alpha.yml' && prior.status === 'completed' && prior.conclusion === 'success';
      }
    }
  }
  const plan = planAlpha({ nightly, commit, builds, assets, checksPassed, publicationPassed, target: process.env.TARGET, installerRun: process.env.INSTALLER_RUN, installerChecks: process.env.INSTALLER_CHECKS === 'true' });
  if (!process.env.GITHUB_OUTPUT) throw new Error('Run this from the alpha workflow');
  const version = nightly ? nightlyVersion(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, new Date().toISOString().slice(0, 10), process.env.GITHUB_RUN_NUMBER) : '';
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(plan.matrix)}\nneeded=${plan.needed}\ninstaller_checks=${plan.installerChecks}\nnightly_version=${version}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Nightly previews\n\n${plan.reason}\n`);
  console.info(plan.reason);
}
