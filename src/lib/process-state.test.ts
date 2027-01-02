import { describe, expect, it, vi } from 'vitest';

describe('processState', () => {
  it('returns one value per process to every copy of a module', async () => {
    const first = await import('./process-state');
    const a = first.processState('test.shared', () => ({ hits: 0 }));
    a.hits++;
    vi.resetModules();
    const second = await import('./process-state');
    expect(second).not.toBe(first);
    expect(second.processState('test.shared', () => ({ hits: 0 })).hits).toBe(1);
  });

  it('initializes each name once', async () => {
    const { processState } = await import('./process-state');
    const init = vi.fn(() => new Map<string, number>());
    expect(processState('test.once', init)).toBe(processState('test.once', init));
    expect(init).toHaveBeenCalledTimes(1);
  });
});
