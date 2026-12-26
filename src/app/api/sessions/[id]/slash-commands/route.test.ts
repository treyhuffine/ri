import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type {
  SkillCommandDescriptor,
  RuntimeCommandInventory,
  SkillCommandDiagnostic,
} from '@agentex/agent';

/**
 * Verify the slash-commands route's *integration policy* — the things
 * the route decides on top of agentex's primitives:
 *   - 404 on missing session or agent
 *   - Filters out `userInvocable: false`
 *   - Filters out `available: false`
 *   - Passes diagnostics through unchanged
 *   - Reports inventorySource correctly
 *
 * agentex's own behavior (discovery, reconciliation) is mocked — that's
 * tested upstream in `packages/agent/tests/utils/skill-commands.test.ts`.
 */

const discoverSkillCommands = vi.fn();
const reconcileSkillCommands = vi.fn();
const getChatSession = vi.fn();
const getSkillUsageScores = vi.fn();
const getSessionInventory = vi.fn();
const chatPlacement = vi.fn();
const resolveCwd = vi.fn();

vi.mock('@agentex/agent', () => ({
  discoverSkillCommands: (...args: unknown[]) => discoverSkillCommands(...args),
  reconcileSkillCommands: (...args: unknown[]) => reconcileSkillCommands(...args),
}));

vi.mock('@/lib/db/queries', () => ({ getHome: () => null,
  getChatSessionWithExecution: (id: string) => getChatSession(id),
  chatPlacement: (id: string) => chatPlacement(id),
  getSkillUsageScores: () => getSkillUsageScores(),
}));

vi.mock('@/lib/executor/adapter', () => ({
  getSessionInventory: (id: string) => getSessionInventory(id),
  resolveCwd: (session: unknown) => resolveCwd(session),
}));

vi.mock('@/lib/config/paths', () => ({
  getAppRoot: () => '/tmp/test-app-root',
}));

vi.mock('@/lib/executor/skills', () => ({ resolveSkillDirsForSession: () => ['/tmp/ri-skill'] }));
vi.mock('@/lib/skills/exclusions', () => ({ sessionSkillPlan: () => ({ exclude: [], extra: [] }) }));

import { GET } from './route';

const SESSION_ID = 'sess-1';

function descriptor(overrides: Partial<SkillCommandDescriptor> = {}): SkillCommandDescriptor {
  return {
    id: 'claude:coordinator:/path',
    name: 'coordinator',
    description: 'A skill',
    source: 'installed-workspace',
    userInvocable: true,
    available: true,
    execution: {
      kind: 'provider-slash',
      provider: 'claude',
      commandText: '/coordinator',
    },
    ...overrides,
  };
}

function makeRequest(): NextRequest {
  return new Request('http://localhost/api/sessions/sess-1/slash-commands') as unknown as NextRequest;
}

function makeParams(id: string = SESSION_ID) {
  return { params: Promise.resolve({ id }) };
}

/** What discovery found, without the commands Ri adds itself (`/goal`). */
const found = (body: { commands: SkillCommandDescriptor[] }) => body.commands.filter((command) => command.source !== 'app');

beforeEach(() => {
  discoverSkillCommands.mockReset();
  reconcileSkillCommands.mockReset();
  getChatSession.mockReset();
  getSkillUsageScores.mockReset();
  getSessionInventory.mockReset();
  chatPlacement.mockReset().mockReturnValue(null);
  resolveCwd.mockReset().mockImplementation((session: { worktreePath?: string }) => session.worktreePath ?? '/tmp/test-app-root');

  // Sensible defaults: session/agent exist, no inventory, empty discovery,
  // no usage history.
  getChatSession.mockReturnValue({ id: SESSION_ID, harness: 'claude' });
  getSkillUsageScores.mockReturnValue(new Map());
  getSessionInventory.mockReturnValue(null);
  discoverSkillCommands.mockResolvedValue({ commands: [], diagnostics: [] });
  reconcileSkillCommands.mockImplementation(({ discovered }) => discovered);
});

describe('GET /api/sessions/[id]/slash-commands', () => {
  it('does not discover host skills for a chat on another device, where Ri’s own commands still work', async () => {
    chatPlacement.mockReturnValue({ isHome: false });
    const body = await (await GET(makeRequest(), makeParams())).json();
    expect(body.commands.map((c: SkillCommandDescriptor) => c.name)).toEqual(['goal']);
    expect(discoverSkillCommands).not.toHaveBeenCalled();
    expect(resolveCwd).not.toHaveBeenCalled();
  });

  it('waits for a resolvable chat folder instead of discovering from the source checkout', async () => {
    resolveCwd.mockReturnValue(null);
    const body = await (await GET(makeRequest(), makeParams())).json();
    expect(body.commands).toEqual([]);
    expect(discoverSkillCommands).not.toHaveBeenCalled();
  });

  it('discovers project and attached skills from the chat worktree', async () => {
    getChatSession.mockReturnValue({ id: SESSION_ID, harness: 'claude', worktreePath: '/tmp/chat-worktree' });
    await GET(makeRequest(), makeParams());
    expect(discoverSkillCommands).toHaveBeenCalledWith({
      cwd: '/tmp/chat-worktree', skillDirs: ['/tmp/ri-skill'], includeInstalled: 'all', runtime: 'claude',
    });
  });

  it('returns 404 when the chat session is missing', async () => {
    getChatSession.mockReturnValue(undefined);

    const res = await GET(makeRequest(), makeParams());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'session not found' });
  });

  it('filters out commands with userInvocable: false', async () => {
    const visible = descriptor({ name: 'visible' });
    const hidden = descriptor({ name: 'hidden', userInvocable: false });
    discoverSkillCommands.mockResolvedValue({ commands: [visible, hidden], diagnostics: [] });

    const res = await GET(makeRequest(), makeParams());

    const body = await res.json();
    expect(found(body).map((command) => command.name)).toEqual(['visible']);
  });

  it('filters out commands with available: false', async () => {
    const visible = descriptor({ name: 'visible' });
    const gated = descriptor({ name: 'gated', available: false });
    discoverSkillCommands.mockResolvedValue({ commands: [visible, gated], diagnostics: [] });

    const res = await GET(makeRequest(), makeParams());

    const body = await res.json();
    expect(found(body).map((command) => command.name)).toEqual(['visible']);
  });

  it('passes diagnostics through unchanged', async () => {
    const diagnostics: SkillCommandDiagnostic[] = [
      { level: 'warning', path: '/skills/bad', message: 'Malformed YAML' },
    ];
    discoverSkillCommands.mockResolvedValue({ commands: [], diagnostics });

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(body.diagnostics).toEqual(diagnostics);
  });

  it('reports inventorySource="none" when no inventory was captured', async () => {
    getSessionInventory.mockReturnValue(null);

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(body.inventorySource).toBe('none');
  });

  it('reports inventorySource from the captured inventory', async () => {
    const inventory: RuntimeCommandInventory = {
      provider: 'claude',
      sessionId: 'claude-abc',
      slashCommands: [],
      skills: ['coordinator'],
      source: 'provider-init',
    };
    getSessionInventory.mockReturnValue(inventory);

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(body.inventorySource).toBe('provider-init');
  });

  it('passes the captured inventory into reconcileSkillCommands', async () => {
    const inventory: RuntimeCommandInventory = {
      provider: 'claude',
      sessionId: null,
      slashCommands: [],
      skills: ['coordinator'],
      source: 'provider-init',
    };
    getSessionInventory.mockReturnValue(inventory);

    await GET(makeRequest(), makeParams());

    expect(reconcileSkillCommands).toHaveBeenCalledWith(
      expect.objectContaining({ inventory, provider: 'claude' }),
    );
  });

  it('discovers commands for the session\'s harness', async () => {
    getChatSession.mockReturnValue({ id: SESSION_ID, harness: 'codex' });

    await GET(makeRequest(), makeParams());

    expect(discoverSkillCommands).toHaveBeenCalledWith(
      expect.objectContaining({ runtime: 'codex' }),
    );
    expect(reconcileSkillCommands).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'codex' }),
    );
  });

  it('keeps undefined userInvocable as visible (default is true)', async () => {
    // agentex's parser defaults user-invocable to true. A descriptor
    // with `userInvocable: undefined` should be treated the same.
    const cmd = descriptor({ name: 'default-visible' });
    delete (cmd as Partial<SkillCommandDescriptor>).userInvocable;
    discoverSkillCommands.mockResolvedValue({ commands: [cmd], diagnostics: [] });

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(found(body)).toHaveLength(1);
  });

  it('joins the decayed usage score onto each descriptor', async () => {
    discoverSkillCommands.mockResolvedValue({
      commands: [descriptor({ name: 'ship' }), descriptor({ id: 'x', name: 'qa' })],
      diagnostics: [],
    });
    getSkillUsageScores.mockReturnValue(new Map([['ship', 4.25]]));

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(body.commands.find((c: { name: string }) => c.name === 'ship').frecency).toBe(4.25);
    // Never-used commands carry no frecency at all, so ranking falls back to
    // match quality — the fresh-install case.
    expect(body.commands.find((c: { name: string }) => c.name === 'qa').frecency).toBeUndefined();
  });

  it('matches usage case-insensitively', async () => {
    discoverSkillCommands.mockResolvedValue({
      commands: [descriptor({ name: 'Ship' })],
      diagnostics: [],
    });
    getSkillUsageScores.mockReturnValue(new Map([['ship', 2]]));

    const body = await (await GET(makeRequest(), makeParams())).json();

    expect(found(body)[0]).toMatchObject({ frecency: 2 });
  });
});
