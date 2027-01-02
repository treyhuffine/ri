import { beforeEach, describe, expect, it } from 'vitest';
import { draftIdentity, scopedDraftKey } from '@/components/chat/editor/draft-storage';
import { closeLauncher, getLauncherState, launcherDraftKey, openLauncher, returnLaunch, type ReturnedLaunch } from './launcher-store';

beforeEach(() => closeLauncher());

describe('openLauncher', () => {
  it('opens on the agent it was given', () => {
    openLauncher('ws-a');
    expect(getLauncherState()).toMatchObject({ open: true, workspaceId: 'ws-a', pickAgent: false });
  });

  it('opens with no agent picked when asked for none (the rail ➕)', () => {
    openLauncher('ws-a');
    closeLauncher();
    openLauncher({ workspaceId: null });
    expect(getLauncherState()).toMatchObject({ open: true, pickAgent: true });
  });

  it('still falls back to the last agent after an agent-less open', () => {
    openLauncher('ws-a');
    closeLauncher();
    openLauncher({ workspaceId: null });
    closeLauncher();
    // "Start with agent" on a task with no agent leaves the workspace out.
    openLauncher({ taskId: 't-1', workspaceId: undefined, contextTitle: 'Fix it' });
    expect(getLauncherState()).toMatchObject({ workspaceId: 'ws-a', pickAgent: false });
  });

  it('starts a fresh draft on every open', () => {
    openLauncher('ws-a');
    const first = getLauncherState().nonce;
    openLauncher({ workspaceId: null });
    expect(getLauncherState().nonce).toBe(first + 1);
  });
});

describe('the draft New chat writes in', () => {
  const home = { homeId: 'home-1', viewerId: 'viewer-1' };
  const pullRequest = { url: 'https://github.com/acme/site/pull/7', repo: 'acme/site', number: 7 };

  it('belongs to what New chat was opened for: nothing yet, an agent, a task, or a pull request', () => {
    expect(launcherDraftKey({ seed: { workspaceId: null }, pickAgent: true, workspaceId: 'ws-a' })).toBe('launcher:new');
    expect(launcherDraftKey({ seed: { workspaceId: 'ws-a' }, pickAgent: false, workspaceId: 'ws-a' })).toBe('launcher:ws-a');
    expect(launcherDraftKey({ seed: null, pickAgent: false, workspaceId: null })).toBe('launcher:new');
    const task = (taskId: string, workspaceId: string) => launcherDraftKey({ seed: { workspaceId, taskId }, pickAgent: false, workspaceId });
    expect(task('t-1', 'ws-a')).not.toBe(task('t-2', 'ws-a'));
    expect(task('t-1', 'ws-a')).toBe(task('t-1', 'ws-b'));
    const other = { ...pullRequest, url: 'https://github.com/acme/site/pull/8', number: 8 };
    const key = (pr: typeof pullRequest) => launcherDraftKey({ seed: { workspaceId: 'ws-a', pullRequest: pr }, pickAgent: false, workspaceId: 'ws-a' });
    expect(key(pullRequest)).not.toBe(key(other));
  });

  it('is found again in the Home it was written in, a pull request’s too', () => {
    for (const seed of [{ workspaceId: null }, { workspaceId: 'ws-a' }, { workspaceId: 'ws-a', taskId: 'team:t-1' }, { workspaceId: 'ws-a', pullRequest }]) {
      const key = launcherDraftKey({ seed, pickAgent: seed.workspaceId === null, workspaceId: 'ws-a' });
      expect(draftIdentity(scopedDraftKey(key, home))).toMatchObject({ scope: home });
      // On its own it names no Home, or its draft would be taken for another's.
      expect(draftIdentity(key).scope).toBeNull();
    }
  });
});

describe('a start that failed', () => {
  const launch = (over: Partial<ReturnedLaunch> = {}): ReturnedLaunch => ({ workspaceId: 'ws-b', chips: [], harnessPick: null, runOnPick: null, attempt: { asked: '', sessionId: 's-1', eventId: 'e-1' }, ...over });

  it('has what it had picked the next time New chat opens on its draft, once', () => {
    returnLaunch('launcher:new', launch());
    openLauncher('ws-a');
    expect(getLauncherState().returned).toBeNull();
    openLauncher({ workspaceId: null });
    expect(getLauncherState().returned).toMatchObject({ workspaceId: 'ws-b' });
    openLauncher({ workspaceId: null });
    expect(getLauncherState().returned).toBeNull();
  });

  it('comes back to its own task, never to another or to its agent', () => {
    returnLaunch('launcher:task-t-1', launch());
    openLauncher({ workspaceId: 'ws-a', taskId: 't-2' });
    expect(getLauncherState().returned).toBeNull();
    openLauncher('ws-a');
    expect(getLauncherState().returned).toBeNull();
    openLauncher({ workspaceId: 'ws-a', taskId: 't-1' });
    expect(getLauncherState().returned).toMatchObject({ workspaceId: 'ws-b' });
  });

  it('is over once its draft has been started', () => {
    returnLaunch('launcher:new', launch());
    returnLaunch('launcher:new', null);
    openLauncher({ workspaceId: null });
    expect(getLauncherState().returned).toBeNull();
  });
});
