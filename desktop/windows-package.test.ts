import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// desktop/windows-package.sh, with a stand-in pnpm that prints what packaging printed and exits
// as it did, including the release runs Node aborted after the installer was written.
const script = path.resolve(__dirname, 'windows-package.sh');
const ABORT = 'Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94';
const DONE = ['Desktop output: D:\\a\\ri\\ri\\release\\desktop\\Ri-Setup-0.1.5-x64.exe', 'Local unsigned build. This is not a published release.'];
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

function packageWith(lines: string[], code: number, args: string[] = ['--share']) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-windows-package-'));
  folders.push(folder);
  const pnpm = path.join(folder, 'pnpm');
  fs.writeFileSync(path.join(folder, 'output.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(pnpm, `#!/usr/bin/env bash\necho "args: $*" > "${folder}/args.txt"\ncat "${folder}/output.txt"\nexit ${code}\n`);
  fs.chmodSync(pnpm, 0o755);
  const result = spawnSync('bash', [script, ...args], { env: { ...process.env, PATH: `${folder}${path.delimiter}${process.env.PATH}`, RUNNER_TEMP: folder }, encoding: 'utf8' });
  const leftover = fs.readdirSync(folder).filter(name => name.startsWith('desktop-package.'));
  return { code: result.status, out: result.stdout, args: fs.readFileSync(path.join(folder, 'args.txt'), 'utf8').trim(), leftover };
}

describe('packaging on Windows', () => {
  it('passes the arguments through and passes when packaging does', () => {
    const run = packageWith(DONE, 0, ['--share', '--upgrade-test']);
    expect(run).toMatchObject({ code: 0, args: 'args: desktop:package --share --upgrade-test', leftover: [] });
    expect(run.out).toContain(DONE[0]);
    expect(run.out).not.toContain('::warning::');
  });

  it('lets Node abort on exit through once packaging printed its last lines, and says so', () => {
    const run = packageWith([...DONE, ABORT, '[ELIFECYCLE] Command failed with exit code -1073740791.'], 127);
    expect(run.code).toBe(0);
    expect(run.out).toContain('::warning::Node aborted while exiting, after packaging finished (nodejs/node#56645).');
    expect(run.leftover).toEqual([]);
  });

  it('fails on that abort before packaging finished', () => {
    expect(packageWith(['Runtime manifest: 24de22', ABORT], 127).code).toBe(127);
    expect(packageWith([DONE[0], ABORT], 127).code).toBe(127);
    // The closing line alone isn't enough: a build with no installer prints it too.
    expect(packageWith([DONE[1], ABORT], 127).code).toBe(127);
  });

  it('fails on any other failure, even after the last lines', () => {
    const run = packageWith([...DONE, 'Error: EBUSY: resource busy or locked'], 1);
    expect(run.code).toBe(1);
    expect(run.out).not.toContain('::warning::');
  });
});
