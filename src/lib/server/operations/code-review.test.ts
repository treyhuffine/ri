import { expect, it, vi } from 'vitest';

vi.mock('@/lib/home/authority', () => ({ assertPersonalCapability: vi.fn() }));
vi.mock('@/lib/github/review/github', () => ({ account: async () => 'second' }));
vi.mock('@/lib/db/queries', () => ({ cachedPull: vi.fn() }));
import { cachedPull } from '@/lib/db/queries';
import { files, file, comments } from './code-review';
it('checks the active GitHub account before a cached file or comment read', async () => {
  const target = { viewer: 'first', repo: 'org/project', number: 8, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
  for (const read of [files(target), file({ ...target, path: 'src/index.ts' }), comments(target)]) {
    await expect(read).rejects.toThrow('account changed');
  }
  expect(cachedPull).not.toHaveBeenCalled();
});
