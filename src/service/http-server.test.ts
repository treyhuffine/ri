import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listener: undefined as ((request: IncomingMessage, response: ServerResponse) => void) | undefined,
  handle: vi.fn(async () => {}),
  maintenance: vi.fn(() => null),
  activity: vi.fn(() => vi.fn()),
  pinnedBeforePrepare: undefined as unknown,
}));
vi.mock('next', () => ({ default: () => ({ prepare: async () => { mocks.pinnedBeforePrepare = globalThis.__riServedRelease; }, getRequestHandler: () => mocks.handle, close: async () => {} }) }));
vi.mock('node:http', () => ({ default: { createServer: (listener: typeof mocks.listener) => {
  if (!listener) return new EventEmitter();
  mocks.listener = listener;
  return { on: vi.fn(), once: vi.fn(), listen: (_port: number, _host: string, ready: () => void) => ready() };
} } }));
vi.mock('@/lib/service/maintenance', () => ({ readMaintenance: mocks.maintenance, beginActivity: mocks.activity }));
vi.mock('@/lib/executor/status-snapshot', () => ({ listRunningSessions: () => [], listBackgroundTaskSessions: () => [], listSessionsWithPending: () => [] }));
vi.mock('./watchdog', () => ({}));

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', process.env.NODE_ENV);
  vi.stubEnv('RI_TRPC_WS_HOST', process.env.RI_TRPC_WS_HOST);
  vi.spyOn(process, 'once').mockReturnValue(process);
  if (process.send) vi.spyOn(process, 'send').mockReturnValue(true);
  await import('./http-server');
  await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
});
beforeEach(() => { mocks.handle.mockClear(); mocks.activity.mockClear(); });
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function request(url: string) {
  const response = Object.assign(new EventEmitter(), { writeHead: vi.fn().mockReturnThis(), end: vi.fn().mockReturnThis() });
  mocks.listener!({ url, method: 'GET', headers: {} } as IncomingMessage, response as unknown as ServerResponse);
  return response;
}
it.each(['//', '//[', 'http://['])('rejects malformed request target %s without crashing the service', target => {
  const response = request(target);
  expect(response.writeHead).toHaveBeenCalledWith(400, expect.objectContaining({ 'Cache-Control': 'no-store' }));
  expect(response.end).toHaveBeenCalled();
  expect(mocks.handle).not.toHaveBeenCalled();
  expect(mocks.activity).not.toHaveBeenCalled();
  // The same request boundary still handles subsequent ordinary traffic.
  request('/api/health');
  expect(mocks.handle).toHaveBeenCalledOnce();
});
it('pins the served release before Next reads its build', () => {
  expect(mocks.pinnedBeforePrepare).toMatchObject({ release: { build: expect.any(String) } });
  expect(globalThis.__riServedRelease).toBe(mocks.pinnedBeforePrepare);
});

it.each([
  ['a page reading live events', 'GET', {}, true],
  ['an MCP client listening for changes', 'POST', { 'mcp-method': 'subscriptions/listen' }, true],
  ['a tool call streaming its answer', 'POST', { 'mcp-method': 'tools/call' }, false],
  ['a POST that names no method', 'POST', {}, false],
] as const)('lets an update go ahead while %s is open: %s %o -> %s', async (_who, method, headers, letsGo) => {
  const release = vi.fn();
  mocks.activity.mockReturnValueOnce(release);
  const response = Object.assign(new EventEmitter(), {
    writeHead: vi.fn().mockReturnThis(), end: vi.fn().mockReturnThis(), getHeader: () => 'text/event-stream; charset=utf-8',
  });
  mocks.listener!({ url: '/api/home/mcp', method, headers } as unknown as IncomingMessage, response as unknown as ServerResponse);
  expect(release).not.toHaveBeenCalled();
  response.writeHead(200);
  expect(release).toHaveBeenCalledTimes(letsGo ? 1 : 0);
  // The stream ends: whatever was still held is let go, and only once.
  await Promise.resolve();
  response.emit('close');
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
});
