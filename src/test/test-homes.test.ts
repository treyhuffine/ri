import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginRun, endRun, endStoppedRuns, makeTestHome } from './test-homes';

describe('the Homes tests make', () => {
  let temp: string;
  beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-homes-')); vi.stubEnv('TMPDIR', temp).stubEnv('TEMP', temp).stubEnv('TMP', temp); });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  const makeOne = (run: string) => { vi.stubEnv('RI_VITEST_RUN', run); const home = makeTestHome(); fs.writeFileSync(path.join(home, 'data.db'), 'x'); return home; };

  it('go when their run ends, and nobody else\'s do', () => {
    const [mine, other] = [beginRun(), beginRun()];
    const homes = [makeOne(mine), makeOne(mine)];
    const kept = makeOne(other);
    vi.stubEnv('RI_VITEST_RUN', undefined);
    const unknown = makeTestHome();
    endRun(mine);
    expect([mine, ...homes].filter(fs.existsSync)).toEqual([]);
    expect([other, kept, unknown].every(fs.existsSync)).toBe(true);
  });

  it('go with the next run when theirs was stopped halfway', () => {
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    const [stopped, going] = [beginRun(pid), beginRun()];
    const left = makeOne(stopped);
    const used = makeOne(going);
    endStoppedRuns();
    expect([stopped, left].filter(fs.existsSync)).toEqual([]);
    expect([going, used].every(fs.existsSync)).toBe(true);
  });
});
