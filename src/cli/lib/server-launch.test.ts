import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
const processTools = vi.hoisted(() => ({ spawn: vi.fn(() => ({})), spawnSync: vi.fn() }));
vi.mock('node:child_process', () => processTools);
import { startServer } from './server';
beforeEach(() => processTools.spawn.mockClear());

it('runs the built server, and the source of the checkout in development', () => {
  startServer({ port: 41234, repo: '/runtime', node: '/node', dev: true });
  expect(processTools.spawn).toHaveBeenCalledWith('/node', ['--import', 'tsx', '/runtime/scripts/serve.ts', 'dev'], expect.objectContaining({
    cwd: '/runtime', env: expect.objectContaining({ PORT: '41234', RI_DESKTOP_MODE: 'development', NODE_ENV: 'development', RI_HTTP_HOST: '0.0.0.0' }),
  }));
  startServer({ port: 41235, repo: '/runtime', dev: false, hostname: '127.0.0.1' });
  expect(processTools.spawn).toHaveBeenLastCalledWith(process.execPath, ['/runtime/dist/service/http-server.cjs'], expect.objectContaining({
    env: expect.objectContaining({ PORT: '41235', RI_DESKTOP_MODE: 'production', NODE_ENV: 'production', RI_HTTP_HOST: '127.0.0.1' }),
  }));
});

it('keeps the supervised backend private and preserves controller credentials and validation', () => {
  startServer({ port: 41236, repo: '/runtime', supervised: true, env: { NODE_ENV: 'production', RI_SERVICE_CONTROL_TOKEN: 'fixture', RI_SERVICE_VALIDATING: '1', RI_HTTP_HOST: '0.0.0.0' } });
  expect(processTools.spawn).toHaveBeenCalledWith(process.execPath, ['/runtime/dist/service/http-server.cjs'], expect.objectContaining({
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: expect.objectContaining({ RI_HTTP_HOST: '127.0.0.1', RI_SERVICE_VALIDATING: '1', RI_SERVICE_CONTROL_TOKEN: 'fixture' }),
  }));
});

it('lets portless allocate the port while running the source', () => {
  startServer({ port: 41234, repo: '/runtime', dev: true, portlessName: 'ri-test' });
  const [, args, options] = processTools.spawn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
  expect(args).toEqual(['ri-test', process.execPath, '--import', 'tsx', '/runtime/scripts/serve.ts', 'dev']);
  expect(args).not.toContain('41234');
  expect(options.env.PORT).toBe(process.env.PORT);
  expect(options.env.RI_DESKTOP_MODE).toBe('development');
});

it('launches the checkout the CLI was built in, not the current folder', () => {
  const checkout = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-launch-repo-')));
  const argv = process.argv;
  vi.stubEnv('RI_RUNTIME_REPO', undefined);
  try {
    process.argv = [process.execPath, path.join(checkout, 'dist/cli/index.mjs')];
    fs.mkdirSync(path.join(checkout, 'dist/cli'), { recursive: true });
    startServer({ port: 41237 });
    expect(processTools.spawn).toHaveBeenCalledWith(process.execPath, [path.join(checkout, 'dist/service/http-server.cjs')], expect.objectContaining({ cwd: checkout }));
  } finally {
    process.argv = argv;
    vi.unstubAllEnvs();
    fs.rmSync(checkout, { recursive: true, force: true });
  }
});
