import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listener: undefined as ((request: IncomingMessage, response: ServerResponse) => void) | undefined,
  answer: vi.fn(async () => {}),
  maintenance: vi.fn(() => null),
  activity: vi.fn(() => vi.fn()),
  pinnedAtStart: undefined as unknown,
  started: vi.fn(),
}));
vi.mock('./startup', () => ({ startHome: async () => { mocks.pinnedAtStart = globalThis.__riServedRelease; mocks.started(); } }));
vi.mock('./site', () => ({ createSite: () => ({ answer: mocks.answer, connect: () => false }) }));
vi.mock('node:http', () => ({ default: { createServer: (listener: typeof mocks.listener) => {
  mocks.listener = listener;
  return { on: vi.fn(), once: vi.fn(), listen: (_port: number, _host: string, ready: () => void) => ready() };
} } }));
vi.mock('@/lib/service/maintenance', () => ({ readMaintenance: mocks.maintenance, beginActivity: mocks.activity }));
vi.mock('@/lib/runner/live-state', () => ({ listRunningSessions: () => [], listBackgroundTaskSessions: () => [] }));
vi.mock('@/lib/runner/pending', () => ({ listSessionsWithPending: () => [] }));
vi.mock('./watchdog', () => ({}));

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', process.env.NODE_ENV);
  vi.stubEnv('RI_TRPC_WS_HOST', process.env.RI_TRPC_WS_HOST);
  vi.spyOn(process, 'once').mockReturnValue(process);
  if (process.send) vi.spyOn(process, 'send').mockReturnValue(true);
  await import('./http-server');
  await vi.waitFor(() => expect(mocks.listener).toBeTypeOf('function'));
});
beforeEach(() => { mocks.answer.mockClear(); mocks.activity.mockClear(); });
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
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.activity).not.toHaveBeenCalled();
  // The same request boundary still handles subsequent ordinary traffic.
  request('/api/health');
  expect(mocks.answer).toHaveBeenCalledOnce();
});
it('starts the Home before it takes a request, and pins the release it serves first', () => {
  expect(mocks.started).toHaveBeenCalledOnce();
  expect(mocks.pinnedAtStart).toMatchObject({ release: { build: expect.any(String) } });
  expect(globalThis.__riServedRelease).toBe(mocks.pinnedAtStart);
});
