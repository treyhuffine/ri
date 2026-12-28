import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ list: vi.fn(), open: vi.fn(), close: vi.fn() }));
vi.mock('./cli', () => ({ beamdList: mocks.list, beamdOpen: mocks.open, beamdClose: mocks.close, BeamdCliError: class extends Error { constructor(public code: string, message: string) { super(message); } } }));
import { openOwnedTunnel, closeOwnedTunnel } from './ownership';
afterEach(() => vi.clearAllMocks());
it('refuses to reuse or retarget another backend', async () => {
  mocks.list.mockResolvedValue([{ name: 'ri', port: 4000, healthy: true, url: 'https://ri.example' }]);
  await expect(openOwnedTunnel(5000, 'ri')).rejects.toThrow('another'); expect(mocks.open).not.toHaveBeenCalled();
});
it('reuses only the matching healthy destination', async () => {
  mocks.list.mockResolvedValue([{ name: 'ri', port: 5000, healthy: true, url: 'https://ri.example' }]);
  expect((await openOwnedTunnel(5000, 'ri')).url).toBe('https://ri.example'); expect(mocks.open).not.toHaveBeenCalled();
});
it('does not close a tunnel whose destination changed', async () => {
  mocks.list.mockResolvedValue([{ name: 'ri', port: 4000 }]); await closeOwnedTunnel(5000, 'ri'); expect(mocks.close).not.toHaveBeenCalled();
  mocks.list.mockResolvedValue([{ name: 'ri', port: 5000 }]); await closeOwnedTunnel(5000, 'ri'); expect(mocks.close).toHaveBeenCalledWith('ri', { cwd: undefined });
});

it('waits for a concurrent open before checking the current destination on cleanup', async () => {
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  mocks.list.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: 'second', port: 5001 }]);
  mocks.open.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return { name: 'first', port: 5000 };
  });
  const opening = openOwnedTunnel(5000, 'first');
  await entered.promise;
  const cleanup = closeOwnedTunnel(5001, 'second');
  expect(mocks.list).toHaveBeenCalledTimes(1);
  release.resolve();
  await Promise.all([opening, cleanup]);
  expect(mocks.close).toHaveBeenCalledWith('second', { cwd: undefined });
});
