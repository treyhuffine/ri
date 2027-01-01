import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { getSupervisor } from './supervisor';
import { allocatePort, isPortListening } from './net';

// Keep the pid-store writes off the real brain dir during tests.
let tmpRoot: string;
beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-sup-test-'));
  process.env.RI_ROOT = tmpRoot;
});

const startedKeys: string[] = [];
afterEach(async () => {
  const sup = getSupervisor();
  await Promise.all(startedKeys.splice(0).map((k) => sup.stop(k)));
  delete process.env.RI_ROOT;
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

/** A one-liner Node HTTP server that honors $PORT — stands in for a dev server. */
const PORT_RESPECTING = 'node -e "require(\'http\').createServer((q,s)=>s.end(\'ok\')).listen(process.env.PORT)"';
/** Honors a hardcoded port, ignoring $PORT — exercises the detector fallback. */
function portIgnoring(hardPort: number) {
  return `node -e "const p=${hardPort}; const s=require('http').createServer((q,s)=>s.end('ok')); s.listen(p,()=>console.log('listening on http://localhost:'+p))"`;
}

describe('supervisor', () => {
  it('bounds shared output by bytes as well as lines and retains cursor order', async () => {
    const key = `test-${Date.now()}-bounded`;
    startedKeys.push(key);
    const sup = getSupervisor();
    await sup.start({ key, command: `node -e "for(let i=0;i<1000;i++)console.log('a'.repeat(4096));console.log('end')"`, cwd: process.cwd(), port: await allocatePort() });
    await sup.awaitListening(key, 10_000);
    const logs = sup.logsSince(key, 0);
    expect(logs.at(-1)?.line).toBe('end');
    expect(logs.reduce((bytes, item) => bytes + Buffer.byteLength(item.line), 0)).toBeLessThanOrEqual(512 * 1024);
    expect(logs[0].seq).toBeGreaterThan(1);
    expect(sup.logsSince(key, logs.at(-1)!.seq - 1).map(item => item.line)).toEqual(['end']);
  }, 15_000);
  it('injects PORT, confirms listening, and reports the assigned port', async () => {
    const key = `test-${Date.now()}-a`;
    startedKeys.push(key);
    const port = await allocatePort();

    const sup = getSupervisor();
    const rec = await sup.start({ key, command: PORT_RESPECTING, cwd: process.cwd(), port });
    expect(rec.status).toBe('starting');
    expect(rec.assignedPort).toBe(port);

    const settled = await sup.awaitListening(key, 10_000);
    expect(settled?.status).toBe('running');
    expect(settled?.port).toBe(port);
    expect(await isPortListening(port, 500)).toBe(true);
  }, 15_000);

  it('falls back to the stdout detector when the app ignores PORT', async () => {
    const key = `test-${Date.now()}-b`;
    startedKeys.push(key);
    const assigned = await allocatePort();
    const actual = await allocatePort();

    const sup = getSupervisor();
    await sup.start({ key, command: portIgnoring(actual), cwd: process.cwd(), port: assigned });
    const settled = await sup.awaitListening(key, 10_000);
    expect(settled?.status).toBe('running');
    expect(settled?.port).toBe(actual);
  }, 15_000);

  it('marks crashed when the command exits immediately', async () => {
    const key = `test-${Date.now()}-c`;
    startedKeys.push(key);
    const port = await allocatePort();

    const sup = getSupervisor();
    await sup.start({ key, command: 'node -e "process.exit(1)"', cwd: process.cwd(), port });
    const settled = await sup.awaitListening(key, 8_000);
    expect(settled?.status).toBe('crashed');
    expect(settled?.exitCode).toBe(1);
  }, 12_000);

  it('is idempotent — a second start returns the existing record', async () => {
    const key = `test-${Date.now()}-d`;
    startedKeys.push(key);
    const port = await allocatePort();

    const sup = getSupervisor();
    const first = await sup.start({ key, command: PORT_RESPECTING, cwd: process.cwd(), port });
    const second = await sup.start({ key, command: PORT_RESPECTING, cwd: process.cwd(), port });
    expect(second.pid).toBe(first.pid);
  }, 12_000);

  it('stop tears the process down', async () => {
    const key = `test-${Date.now()}-e`;
    startedKeys.push(key);
    const port = await allocatePort();

    const sup = getSupervisor();
    await sup.start({ key, command: PORT_RESPECTING, cwd: process.cwd(), port });
    await sup.awaitListening(key, 10_000);
    const stopped = await sup.stop(key);
    expect(stopped?.status).toBe('stopped');
    // Port should free up shortly after teardown.
    await vi.waitFor(async () => {
      expect(await isPortListening(port, 300)).toBe(false);
    }, { timeout: 5_000, interval: 200 });
  }, 18_000);

  // Linux's shell is a process of its own beside the server, and ends first.
  it('never takes the old server, still closing, for the one it just started', async () => {
    const key = `test-${Date.now()}-restart`;
    startedKeys.push(key);
    const port = await allocatePort();
    const sup = getSupervisor();
    const script = path.join(tmpRoot, 'slow-to-close.js');
    fs.writeFileSync(script, `process.on('SIGTERM', () => setTimeout(() => process.exit(0), 600));
      require('http').createServer((q, s) => s.end(String(process.pid))).listen(process.env.PORT);`);
    const input = { key, command: `node ${script} & wait`, cwd: tmpRoot, port };
    const who = async () => (await fetch(`http://127.0.0.1:${port}`)).text();
    const open = async () => { await sup.start(input); expect((await sup.awaitListening(key, 10_000))?.status).toBe('running'); return who(); };

    const first = await open();
    await sup.stop(key);
    expect(await isPortListening(port, 300)).toBe(false);
    const second = await open();
    expect(second).not.toBe(first);

    const stopped = sup.stop(key);
    const third = await open();
    await stopped;
    expect(third).not.toBe(second);
    expect(await who()).toBe(third);
  }, 30_000);
});
