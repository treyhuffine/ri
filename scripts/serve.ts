/**
 * Runs the server from this checkout's source: the same one a release runs
 * (`src/service/http-server.ts`), as it is now.
 *
 *   tsx scripts/serve.ts [--port 4224] [--hostname 0.0.0.0]       (pnpm start)
 *   tsx scripts/serve.ts dev …                                    (under pnpm dev)
 *
 * With `dev`, a saved change shows by itself. The screens come from Vite
 * (`dev-interface.mjs`), which puts an edit into the open page. The server
 * starts again when a file it has loaded changes. Whoever starts `dev` holds
 * the Home's lock: `pnpm dev`, `ri start --dev` or the desktop app.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, DEV_PORT } from '../src/lib/auth/port';
import { acquireServiceOwner } from '../src/lib/service/owner';
import { writeApiRoutes } from './api-routes';

const args = process.argv.slice(2);
const dev = args[0] === 'dev';
if (dev) args.shift();
process.env.RI_DESKTOP_MODE = dev ? 'development' : 'production';
process.env.PORT ||= String(dev ? DEV_PORT : DEFAULT_PORT);
// A direct launch can be reached from the network. Supervised launches keep
// the service's loopback default behind their public gateway.
process.env.RI_HTTP_HOST ||= '0.0.0.0';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' || args[i] === '-p') process.env.PORT = args[++i];
  else if (args[i] === '--hostname' || args[i] === '-H') process.env.RI_HTTP_HOST = args[++i];
  else throw new Error(`Unsupported server argument: ${args[i]}`);
}
if (!/^\d+$/.test(process.env.PORT ?? '') || Number(process.env.PORT) < 1 || Number(process.env.PORT) > 65535) throw new Error('Invalid server port');

const scripts = path.dirname(fileURLToPath(import.meta.url));

async function develop() {
  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    const running = children.filter(child => child.exitCode === null && child.signalCode === null);
    for (const child of running) child.kill('SIGTERM');
    void Promise.all(running.map(child => once(child, 'exit'))).then(() => process.exit(code));
  };
  // Neither is any use without the other.
  const run = (command: string[], stdio: 'inherit' | ['ignore', 'inherit', 'inherit', 'ipc']) => {
    const child = spawn(process.execPath, command, { stdio });
    child.once('exit', code => stop(code ?? 1));
    children.push(child);
    return child;
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop());
  // The desktop app's controller is our parent, and can go away without a signal.
  process.once('disconnect', () => stop());
  process.on('message', message => { if ((message as { type?: string }).type === 'ri:stop') stop(); });

  // A new route file is answered once it's saved, and a removed one no more.
  writeApiRoutes();
  fs.watch(path.join(scripts, '../src/app'), { recursive: true }, (_event, file) => { if (file?.endsWith('route.ts')) writeApiRoutes(); });
  const screens = run([path.join(scripts, 'dev-interface.mjs'), '--screens'], ['ignore', 'inherit', 'inherit', 'ipc']);
  // The first page can ask for them straight away.
  await once(screens, 'message');
  run([createRequire(import.meta.url).resolve('tsx/cli'), 'watch', '--clear-screen=false', path.join(scripts, '../src/service/http-server.ts')], 'inherit');
}

if (dev) void develop();
else {
  // A direct production launcher owns its own lease.
  process.once('exit', acquireServiceOwner());
  void import('../src/service/http-server');
}
