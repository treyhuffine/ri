import { afterEach, describe, expect, it, vi } from 'vitest';
import { importProgress, trackImport } from './progress';

const result = (importedSessions: number, failed = 0) => ({ importedSessions, syncedSessions: 0, failures: Array.from({ length: failed }) });

afterEach(() => vi.resetModules());

describe('how an import is going', () => {
  it('counts each chat, then says how it ended', async () => {
    const work = trackImport(3, async (step) => {
      expect(importProgress().running).toEqual({ done: 0, total: 3 });
      step();
      step();
      expect(importProgress().running).toEqual({ done: 2, total: 3 });
      step();
      return result(2, 1);
    });
    await work;
    expect(importProgress()).toEqual({ running: null, last: { imported: 2, missed: 1 } });
  });

  it('adds up two at once, and is going on until both are done', async () => {
    let finishFirst = () => {};
    const first = trackImport(2, (step) => new Promise<ReturnType<typeof result>>((resolve) => {
      step();
      finishFirst = () => resolve(result(2));
    }));
    await trackImport(5, async (step) => { step(); return result(5); });
    expect(importProgress().running).toEqual({ done: 1, total: 2 });
    finishFirst();
    await first;
    expect(importProgress().running).toBeNull();
  });

  it('says none came in when it never got to them', async () => {
    await expect(trackImport(4, async () => { throw new Error('The scan failed'); })).rejects.toThrow('The scan failed');
    expect(importProgress()).toEqual({ running: null, last: { imported: 0, missed: 4 } });
  });
});
