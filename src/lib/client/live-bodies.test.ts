import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { LiveBodies } from './live-bodies';

const same = (text: string) => text;
const KEY = 'notes:n1';
const refused = (body: string, bodyRevision: number) =>
  new ApiError(409, { code: 'body_conflict', details: { id: 'n1', body, bodyRevision } }, '/api/trpc/notes.update');

/** The Home's side of a save: one text, one revision, and a refusal when the revision moved on. */
function home(body: string, revision = 1) {
  const state = { body, revision };
  return {
    state,
    edit(next: string) { state.body = next; state.revision += 1; },
    write: vi.fn(async (next: string, expected: number | undefined) => {
      if (expected !== undefined && expected !== state.revision) {
        throw refused(state.body, state.revision);
      }
      if (next !== state.body) { state.body = next; state.revision += 1; }
      return { body: state.body, bodyRevision: state.revision };
    }),
  };
}

function window_(server: ReturnType<typeof home>) {
  const bodies = new LiveBodies();
  bodies.observe(KEY, { body: server.state.body, revision: server.state.revision });
  bodies.took(KEY, server.state.body, same);
  return bodies;
}

describe('LiveBodies', () => {
  it('keeps both edits when an older window saves over a newer one', async () => {
    const server = home('Plan\n\nFirst\n\nLast');
    const a = window_(server);
    const b = window_(server);

    await a.save(KEY, 'Plan\n\nFirst, from A\n\nLast', server.write);
    // B heard nothing yet. This is the save that used to erase A's line.
    await b.save(KEY, 'Plan\n\nFirst\n\nLast, from B', server.write);

    expect(server.state.body).toBe('Plan\n\nFirst, from A\n\nLast, from B');
    // Both windows end up with it: A once it hears, B from its own save.
    expect(b.stored(KEY)?.body).toBe(server.state.body);
  });

  it('keeps both versions of a line edited in both windows', async () => {
    const server = home('Ship it Monday');
    const a = window_(server);
    const b = window_(server);
    await a.save(KEY, 'Ship it Tuesday', server.write);
    await b.save(KEY, 'Ship it Friday', server.write);
    expect(server.state.body).toBe('Ship it Tuesday\n\nShip it Friday');
  });

  it('keeps what arrived when typing continues before the editor has taken it in', async () => {
    const server = home('One\n\nTwo');
    const a = window_(server);
    server.edit('One, by an agent\n\nTwo');
    a.observe(KEY, { body: server.state.body, revision: server.state.revision });
    // The editor still held the old text when this was typed.
    await a.save(KEY, 'One\n\nTwo, typed', server.write);
    expect(server.state.body).toBe('One, by an agent\n\nTwo, typed');
  });

  it('lets a line be deleted once the editor held the newest text', async () => {
    const server = home('One\n\nTwo');
    const a = window_(server);
    server.edit('One\n\nTwo\n\nThree');
    a.observe(KEY, { body: server.state.body, revision: server.state.revision });
    a.took(KEY, server.state.body, same);
    await a.save(KEY, 'One\n\nTwo', server.write);
    expect(server.state.body).toBe('One\n\nTwo');
  });

  it('merges further typing after a save that took in another edit the editor has not shown yet', async () => {
    const server = home('One\n\nTwo');
    const a = window_(server);
    server.edit('Zero\n\nOne\n\nTwo');
    await a.save(KEY, 'One\n\nTwo!', server.write);
    expect(server.state.body).toBe('Zero\n\nOne\n\nTwo!');
    // Still typing on its own text, which has no Zero line. That isn't a deletion.
    await a.save(KEY, 'One\n\nTwo!!', server.write);
    expect(server.state.body).toBe('Zero\n\nOne\n\nTwo!!');
  });

  it("doesn't mistake the editor's own way of writing markdown for an edit", async () => {
    const canonical = (text: string) => text.replace(/^\* /gm, '- ');
    const server = home('* one\n* two');
    const bodies = new LiveBodies();
    bodies.observe(KEY, { body: '* one\n* two', revision: 1 });
    bodies.took(KEY, '* one\n* two', canonical);
    server.edit('* one\n* two\n* three');
    await bodies.save(KEY, '- one, typed\n- two', server.write);
    expect(server.state.body).toBe('- one, typed\n- two\n- three');
  });

  it('ignores a copy read before the newest one', () => {
    const bodies = new LiveBodies();
    const changed = vi.fn();
    bodies.subscribe(KEY, changed);
    bodies.observe(KEY, { body: 'new', revision: 5 });
    bodies.observe(KEY, { body: 'old', revision: 4 });
    expect(bodies.stored(KEY)).toEqual({ body: 'new', revision: 5 });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('passes other failures on without trying again', async () => {
    const server = home('text');
    const a = window_(server);
    const write = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(a.save(KEY, 'typed', write)).rejects.toThrow('Failed to fetch');
    expect(write).toHaveBeenCalledTimes(1);
    // Nothing was accepted, so the next try still compares with what the editor started from.
    server.edit('text\n\nmore');
    await a.save(KEY, 'typed', server.write);
    expect(server.state.body).toBe('typed\n\nmore');
  });

  describe('when a save is stored but its answer never arrives', () => {
    /** Stores the text, then drops the connection. */
    const lost = (server: ReturnType<typeof home>) => async (next: string, expected: number | undefined) => {
      await server.write(next, expected);
      throw new TypeError('Failed to fetch');
    };

    it("doesn't double what was typed next", async () => {
      const server = home('Plan');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan for the wee', lost(server))).rejects.toThrow();
      await a.save(KEY, 'Plan for the weekend', server.write);
      expect(server.state.body).toBe('Plan for the weekend');
    });

    it("doesn't bring back what was deleted next", async () => {
      const server = home('Title\n\nCall Sam');
      const a = window_(server);
      await expect(a.save(KEY, 'Title\n\nCall Sam about the lease', lost(server))).rejects.toThrow();
      await a.save(KEY, 'Title\n\nCall Sam', server.write);
      expect(server.state.body).toBe('Title\n\nCall Sam');
    });

    it('knows its own text when the Home announces it before the next save', async () => {
      const server = home('Plan');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan for the wee', lost(server))).rejects.toThrow();
      a.observe(KEY, { body: server.state.body, revision: server.state.revision });
      await a.save(KEY, 'Plan for the weekend', server.write);
      expect(server.state.body).toBe('Plan for the weekend');
    });

    it('knows it after more tries that never reached the Home', async () => {
      const server = home('Plan');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan f', lost(server))).rejects.toThrow();
      const offline = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      for (let i = 0; i < 80; i += 1) await expect(a.save(KEY, `Plan f${i}`, offline)).rejects.toThrow();
      await a.save(KEY, 'Plan for the weekend', server.write);
      expect(server.state.body).toBe('Plan for the weekend');
    });

    it('still keeps a line another window wrote in between', async () => {
      const server = home('One\n\nTwo');
      const a = window_(server);
      server.edit('Zero\n\nOne\n\nTwo');
      a.observe(KEY, { body: server.state.body, revision: server.state.revision });
      await expect(a.save(KEY, 'One\n\nTwo, ty', lost(server))).rejects.toThrow();
      await a.save(KEY, 'One\n\nTwo, typed', server.write);
      expect(server.state.body).toBe('Zero\n\nOne\n\nTwo, typed');
    });
  });

  describe('when a save is stored unheard and someone else writes after it', () => {
    const lost = (server: ReturnType<typeof home>) => async (next: string, expected: number | undefined) => {
      await server.write(next, expected);
      throw new TypeError('Failed to fetch');
    };

    it("doesn't double the line being typed", async () => {
      const server = home('Plan\n\nCall Sam');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan for the wee\n\nCall Sam', lost(server))).rejects.toThrow();
      server.edit('Plan for the wee\n\nCall Sam tonight');
      await a.save(KEY, 'Plan for the weekend\n\nCall Sam', server.write);
      expect(server.state.body).toBe('Plan for the weekend\n\nCall Sam tonight');
    });

    it("doesn't bring back what was deleted next", async () => {
      const server = home('Plan\n\nCall Sam');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan\n\nMilk\n\nCall Sam', lost(server))).rejects.toThrow();
      server.edit('Plan\n\nMilk\n\nCall Sam tonight');
      await a.save(KEY, 'Plan\n\nCall Sam', server.write);
      expect(server.state.body).toBe('Plan\n\nCall Sam tonight');
    });

    it('keeps an edit that never got there when someone made the same one elsewhere', async () => {
      const plan = 'Project A\n\nPending\n\nProject B\n\nPending';
      const server = home(plan);
      const a = window_(server);
      const mine = plan.replace('Pending', 'Done');
      await expect(a.save(KEY, mine, vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).rejects.toThrow();
      server.edit(plan.replace(/Pending$/, 'Done'));
      await a.save(KEY, mine, server.write);
      expect(server.state.body).toBe(plan.replaceAll('Pending', 'Done'));
    });

    it('keeps a line that never got there when someone wrote the same one under another heading', async () => {
      const server = home('Project A');
      const a = window_(server);
      await expect(a.save(KEY, 'Project A\n\nPending', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).rejects.toThrow();
      server.edit('Project A\n\nProject B\n\nPending');
      await a.save(KEY, 'Project A\n\nDone', server.write);
      // Project B's own line is as it was written.
      expect(server.state.body).toBe('Project A\n\nProject B\n\nPending\n\nDone');
    });

    it('knows a moved item it saved, and an item someone added after', async () => {
      for (const theirs of ['- B\n- C\n- A', '- B\n- C\n- A\n- D']) {
        const server = home('- A\n- B\n- C');
        const a = window_(server);
        await expect(a.save(KEY, '- B\n- C\n- A', lost(server))).rejects.toThrow();
        if (server.state.body !== theirs) server.edit(theirs);
        await a.save(KEY, '- B\n- C\n- A!', server.write);
        expect(server.state.body).toBe(theirs.replace('- A', '- A!'));
      }
    });

    it('knows which of several tries was the one stored', async () => {
      const server = home('Plan');
      const a = window_(server);
      await expect(a.save(KEY, 'Plan\n\nMilk', lost(server))).rejects.toThrow();
      await expect(a.save(KEY, 'Plan', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).rejects.toThrow();
      server.edit('Plan\n\nMilk\n\nCall Sam');
      await a.save(KEY, 'Plan', server.write);
      // Milk was taken out again here, and that never got there.
      expect(server.state.body).toBe('Plan\n\nCall Sam');
    });

    it("doesn't bring back what was deleted after it was seen stored, whatever someone wrote in front of it", async () => {
      const server = home('Shopping\n\n- Bread');
      const a = window_(server);
      const hears = () => a.observe(KEY, { body: server.state.body, revision: server.state.revision });
      await expect(a.save(KEY, 'Shopping\n\n- Bread\n- Eggs', lost(server))).rejects.toThrow();
      hears();
      server.edit('Shopping\n\n- Bread\n- Milk\n- Eggs');
      hears();
      await a.save(KEY, 'Shopping\n\n- Bread', server.write);
      expect(server.state.body).toBe('Shopping\n\n- Bread\n- Milk');
    });

    it('keeps typing that never got there, even when someone else removed the same lines', async () => {
      const server = home('a\n\nb\n\nc\n\nd');
      const a = window_(server);
      const offline = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      await expect(a.save(KEY, 'a\n\ntyped', offline)).rejects.toThrow();
      server.edit('a');
      await a.save(KEY, 'a\n\ntyped', server.write);
      expect(server.state.body).toContain('typed');
    });
  });

  it('gives up after repeated refusals instead of going round forever', async () => {
    const server = home('text');
    const a = window_(server);
    const write = vi.fn(async () => {
      server.edit(`${server.state.body}.`);
      throw refused(server.state.body, server.state.revision);
    });
    await expect(a.save(KEY, 'typed', write)).rejects.toMatchObject({ status: 409 });
    expect(write.mock.calls.length).toBeLessThan(10);
  });

  it('saves without a check for a document no editor here has open', async () => {
    const write = vi.fn(async () => ({}));
    await new LiveBodies().save(KEY, 'typed', write);
    expect(write).toHaveBeenCalledExactlyOnceWith('typed', undefined);
  });
});
