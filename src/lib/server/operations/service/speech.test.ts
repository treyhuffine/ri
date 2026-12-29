import { beforeEach, expect, it, vi } from 'vitest';
import type { OperationContext } from '@/lib/server/operation';

const mocks = vi.hoisted(() => ({ own: vi.fn(() => true), install: vi.fn(() => ({ phase: 'downloading' })), status: vi.fn(() => ({ phase: 'not-installed' })) }));
vi.mock('@/lib/service/own-device', () => ({ isOwnDevice: mocks.own }));
vi.mock('@/lib/stt/managed/manager', () => ({ managedSpeech: () => ({ install: mocks.install, status: mocks.status }) }));
const { GET, POST } = await import('./speech');
const request = { headers: new Headers() } as OperationContext;
const model = 'local/parakeet-unified-en-0.6b' as const;
beforeEach(() => { vi.clearAllMocks(); mocks.own.mockReturnValue(true); });

it('lets the owner see and download speech models from any device of theirs', async () => {
  expect((await GET({}, request)).status).toBe(200);
  expect((await POST({ body: { action: 'install', model } }, request)).status).toBe(200);
  expect(mocks.install).toHaveBeenCalledWith(model);
});
it('refuses everyone else, before anything happens', async () => {
  mocks.own.mockReturnValue(false);
  expect((await GET({}, request)).status).toBe(403);
  expect((await POST({ body: { action: 'install', model } }, request)).status).toBe(403);
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.status).not.toHaveBeenCalled();
});
