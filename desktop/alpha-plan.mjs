/** Plan nightly previews and manual alpha builds before reserving native runners. */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, readBuilds } from './alpha-release.mjs';

export function planAlpha({ nightly = false, target = 'all', installerRun = '', installerChecks = false, commit = '', builds = {}, checksPassed = false }) {
  target ||= 'all';
  if (nightly && !/^[0-9a-f]{40}$/.test(commit)) throw new Error('A nightly needs one exact commit');
  if (nightly && installerRun) throw new Error('A nightly builds fresh installers');
  if (nightly && target !== 'all') throw new Error('A nightly builds every platform');
  if (installerRun && !installerChecks) throw new Error('Enable installer_checks when reusing installers');
  const selected = PLATFORMS.filter(platform => target === 'all' || platform.target === target);
  if (!selected.length) throw new Error('Choose a supported target');
  const current = nightly && PLATFORMS.every(platform => builds[platform.target]?.commit === commit && builds[platform.target]?.installerChecked === true);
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
  let builds = {}, checksPassed = false;
  if (nightly) {
    const repo = process.env.GITHUB_REPOSITORY;
    if (process.env.GITHUB_REF !== 'refs/heads/main' || !repo || !/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Nightly previews run from main at one exact commit');
    const runs = github(`repos/${repo}/actions/workflows/checks.yml/runs?head_sha=${commit}&event=push&status=success&per_page=1`);
    checksPassed = runs.workflow_runs.some(run => run.head_sha === commit && run.head_branch === 'main' && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success');
    if (checksPassed) builds = readBuilds(github(`repos/${repo}/releases/tags/alpha`, true)?.body);
  }
  const plan = planAlpha({ nightly, commit, builds, checksPassed, target: process.env.TARGET, installerRun: process.env.INSTALLER_RUN, installerChecks: process.env.INSTALLER_CHECKS === 'true' });
  if (!process.env.GITHUB_OUTPUT) throw new Error('Run this from the alpha workflow');
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(plan.matrix)}\nneeded=${plan.needed}\ninstaller_checks=${plan.installerChecks}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Nightly previews\n\n${plan.reason}\n`);
  console.info(plan.reason);
}
