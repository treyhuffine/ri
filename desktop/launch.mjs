import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { developmentExecutable } from './development-app.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const dev = process.argv.includes('--dev');
const env = { ...process.env, RI_DESKTOP_REPO: repo, RI_DESKTOP_ROOT: process.env.RI_DESKTOP_ROOT || '', RI_DESKTOP_NODE: process.execPath,
  RI_DESKTOP_MODE: dev ? 'development' : 'production' };
delete env.ELECTRON_RUN_AS_NODE;

function run(executable, args, childEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: repo, env: childEnv, stdio: 'inherit' });
    const stop = () => child.kill('SIGTERM');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('error', reject);
    child.once('exit', (code) => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      if (code === 0) resolve();
      else reject(new Error(`Process exited with status ${code ?? 'signal'}.`));
    });
  });
}

try {
  if (!dev && !fs.existsSync(path.join(repo, 'dist/interface/current'))) {
    throw new Error('Run pnpm desktop:demo once to build Ri, or use pnpm desktop:dev.');
  }
  const electronEnv = { ...env };
  delete electronEnv.NODE_OPTIONS;
  const executable = developmentExecutable({ electron, repo });
  await run(executable, [path.join(repo, 'dist/desktop/main.cjs')], electronEnv);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
