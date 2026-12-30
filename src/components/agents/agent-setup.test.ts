import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import type { UpdateWorkspaceInput, WorkspaceRecord } from '@/db/types';
import { WORK_RESULT_GUIDANCE_MAX } from '@/lib/instructions/preferences';
import { AgentSetup } from './agent-setup';

type SaveCallbacks = { onSuccess: (row: WorkspaceRecord) => void; onError: (error: Error) => void };
const fixtures = vi.hoisted(() => ({
  workspace: {} as WorkspaceRecord,
  write: vi.fn<(input: UpdateWorkspaceInput, callbacks: SaveCallbacks) => void>(),
  success: vi.fn(),
  error: vi.fn(),
  goHome: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
  archive: vi.fn<(id: string) => Promise<unknown>>(),
  scope: { canConfigure: true, personalTools: true, executionChoices: [] },
}));

// These DOM-only behavior fixtures use desktop layout. Real field viewport
// sizing is covered in field.browser.test.tsx and field-surfaces.browser.test.tsx.
vi.mock('@/hooks/use-viewport-tier', () => ({ useViewportTier: () => 'desktop' }));

vi.mock('@/hooks/use-workspaces', () => ({
  useUpdateWorkspace: () => ({ mutate: fixtures.write, isPending: false }),
  useArchiveWorkspace: () => ({ mutateAsync: fixtures.archive }),
}));
vi.mock('@/components/workspaces/agent-placement-controls', () => ({ useAgentConfigurationScope: () => fixtures.scope, AgentPinnedFolder: () => createElement('p', null, 'Pinned approved worker') }));
vi.mock('@/contexts/work-context', () => ({ useWorkNavigation: () => ({ goHome: fixtures.goHome }) }));
vi.mock('@/hooks/use-browser-profiles', () => ({ useBrowsers: () => ({ data: [{ profile: 'agent', name: 'Your browser', kind: 'default' }, { profile: 'p-work', name: 'Work', kind: 'profile' }, { profile: 'incognito', name: 'Incognito', kind: 'incognito' }] }) }));
vi.mock('@/components/browser/profile-name-dialog', () => ({ ProfileNameDialog: ({ open, onDone }: { open: boolean; onDone: (id: string) => void }) => (open ? createElement('button', { id: 'name-profile', onClick: () => onDone('p-new') }) : null) }));
vi.mock('@/hooks/use-areas', () => ({ useAreas: () => ({ data: [] }) }));
vi.mock('@/hooks/use-devices', () => ({ useDevices: () => ({ data: [] }) }));
vi.mock('@/hooks/use-results', () => ({ useResultCapabilities: () => ({ data: { aiReviewEnabled: true } }) }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: null }) }));
vi.mock('@/lib/trpc/client', () => ({ trpc: { gh: { statusGet: { queryKey: () => ['test-gh-status'] } }, worktreesFolder: { settings: { queryOptions: () => ({ queryKey: ['test-worktrees-folder'] }) } } }, trpcClient: { gh: { statusGet: { query: vi.fn() } } } }));
vi.mock('@/lib/attachments/client', () => ({ uploadAttachment: vi.fn() }));
vi.mock('@/components/system/confirm-dialog', () => ({ useConfirm: () => fixtures.confirm }));
vi.mock('@/components/ui/switch', () => ({ Switch: ({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (on: boolean) => void }) => createElement('input', { type: 'checkbox', checked, onChange: () => onCheckedChange(!checked) }) }));
vi.mock('@/components/shared/emoji-picker', () => ({ EmojiPicker: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/chat-ui/handoffs/reviewer-selection', () => ({ ReviewerSelection: () => null }));
vi.mock('@/components/workspaces/workspace-integrations-section', () => ({ WorkspaceIntegrationsSection: () => null }));
vi.mock('@/components/workspaces/workspace-apps-section', () => ({ WorkspaceAppsSection: () => null }));
vi.mock('./agent-folders', () => ({ AgentFoldersSection: () => null }));
vi.mock('./agent-skills-section', () => ({ AgentSkillsSection: () => null }));
vi.mock('@/components/workspaces/worktree-scripts-section', () => ({ WorktreeScriptsSection: () => null }));
vi.mock('@/components/workspaces/files-to-copy-section', () => ({ FilesToCopySection: () => null }));
vi.mock('sonner', () => ({ toast: { success: fixtures.success, error: fixtures.error } }));

let root: Root | undefined;
let container: HTMLElement;

function workspace(overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: 'test-agent', name: 'Test agent', cwd: '/test/agent', isGit: false,
    createdAt: '2026-10-08 12:00:00', updatedAt: '2026-10-08 12:00:00', status: 'active',
    instructions: 'General instructions stay separate.', purpose: null,
    workResultGuidance: 'Original agent handoff preferences.',
    reviewBeforeHandoff: null, reviewDefaults: null,
    attachments: [], emoji: null, areaId: null,
    browserEnabled: true, baseBranch: null, worktreeRoot: null, skipLiveConfirm: false,
    setupCommand: null, startCommand: null, teardownCommand: null, filesToCopy: [],
    ...overrides,
  } as WorkspaceRecord;
}

async function render() {
  await act(async () => root!.render(createElement(AgentSetup, { workspace: fixtures.workspace })));
}

beforeEach(async () => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixtures.workspace = workspace();
  fixtures.scope = { canConfigure: true, personalTools: true, executionChoices: [] };
  fixtures.write.mockReset();
  fixtures.success.mockReset();
  fixtures.error.mockReset();
  fixtures.goHome.mockReset();
  fixtures.confirm.mockReset().mockResolvedValue(true);
  fixtures.archive.mockReset();
  container = document.createElement('div');
  root = createRoot(container);
  await render();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

function guidance() {
  return container.querySelector<HTMLTextAreaElement>('#agent-work-result-guidance')!;
}

function generalInstructions() {
  return container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Run pnpm ts before every commit. Keep changes small."]')!;
}

function saveButton() {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === 'Save');
}

function mountedProps<T>(element: Element): T {
  const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'))!;
  return (element as unknown as Record<string, T>)[key];
}

async function edit(value: string, element: HTMLTextAreaElement = guidance()) {
  await act(async () => {
    mountedProps<{ onChange: (event: { target: { value: string } }) => void }>(element)
      .onChange({ target: { value } });
  });
}

async function save() {
  await act(async () => mountedProps<{ onClick: (event: Event) => void }>(saveButton()!)
    .onClick(new window.Event('click', { cancelable: true })));
}

async function acknowledge(overrides: Partial<WorkspaceRecord> = {}) {
  const [input, callbacks] = fixtures.write.mock.calls.at(-1)!;
  const row = { ...fixtures.workspace, ...input, updatedAt: '2026-10-08 12:00:01', ...overrides } as WorkspaceRecord;
  await act(async () => callbacks.onSuccess(row));
  fixtures.workspace = row;
  await render();
}

describe('Agent handoff and review preferences', () => {
  it('keeps the same setup fields readable to members while preventing configuration and personal discovery controls', async () => {
    fixtures.scope = { canConfigure: false, personalTools: false, executionChoices: [] };
    await render();
    expect(container.querySelector('fieldset')?.hasAttribute('disabled')).toBe(true);
    expect(container.textContent).not.toContain('Pinned approved worker');
    expect(container.textContent).toContain('Only the team owner');
    expect(container.textContent).not.toContain('Let this agent use the browser');
    await edit('A forged configuration change');
    await save();
    expect(fixtures.write).not.toHaveBeenCalled();
  });
  it('puts an agent on another browser profile, or a new one, and only while it may browse', async () => {
    const profile = () => [...container.querySelectorAll('select')].find(select => select.textContent!.includes('Your browser'));
    const choose = (value: string) => act(async () => mountedProps<{ onChange: (event: unknown) => void }>(profile()!).onChange({ target: { value } }));
    await render();
    expect([...profile()!.querySelectorAll('option')].map(option => option.textContent)).toEqual(['Your browser', 'Work', 'New profile…']);
    expect(mountedProps<{ value: string }>(profile()!).value).toBe('');
    await choose('p-work');
    await save();
    expect(fixtures.write.mock.calls.at(-1)![0]).toEqual({ id: 'test-agent', browserProfileId: 'p-work' });
    await acknowledge();
    // Making one picks it, and until it has a name nothing changed.
    await choose('new');
    expect(mountedProps<{ value: string }>(profile()!).value).toBe('p-work');
    await act(async () => mountedProps<{ onClick: () => void }>(container.querySelector('#name-profile')!).onClick());
    expect(mountedProps<{ value: string }>(profile()!).value).toBe('p-new');
    await choose('');
    await save();
    expect(fixtures.write.mock.calls.at(-1)![0]).toEqual({ id: 'test-agent', browserProfileId: null });
    await acknowledge();
    await act(async () => mountedProps<{ onChange: () => void }>([...container.querySelectorAll('label')].find(label => label.textContent!.includes('Let this agent use the browser'))!.querySelector('input')!).onChange());
    expect(profile()).toBeUndefined();
  });
  it('explains scoped inheritance and keeps general instructions separate', async () => {
    fixtures.workspace = workspace({ workResultGuidance: null });
    await render();
    expect(container.querySelector('label[for="agent-work-result-guidance"]')?.textContent)
      .toBe('Handoff and review preferences');
    expect(container.textContent).toContain('Leave blank to inherit shared preferences.');
    expect(container.textContent).toContain('Used only for handoffs and reviews, not ordinary chat.');
    expect(container.textContent).toContain('Using shared preferences');
    expect(guidance().getAttribute('maxLength') ?? guidance().getAttribute('maxlength'))
      .toBe(String(WORK_RESULT_GUIDANCE_MAX));
    expect(mountedProps<{ value: string }>(generalInstructions()).value).toBe('General instructions stay separate.');
    expect(fixtures.write).not.toHaveBeenCalled();
  });

  it('saves only the trimmed guidance change and clears it to inherit shared preferences', async () => {
    await edit('  Include finished-work links.  ');
    expect(fixtures.write).not.toHaveBeenCalled();
    await save();
    expect(fixtures.write.mock.calls[0][0]).toEqual({ id: 'test-agent', workResultGuidance: 'Include finished-work links.' });
    await acknowledge();
    expect(guidance().value).toBe('Include finished-work links.');
    expect(container.textContent).toContain('Preferences saved');
    expect(saveButton()).toBeUndefined();

    await edit(' \n ');
    await save();
    expect(fixtures.write.mock.calls[1][0]).toEqual({ id: 'test-agent', workResultGuidance: null });
    await acknowledge();
    expect(guidance().value).toBe('');
    expect(container.textContent).toContain('Agent preferences cleared. Using shared preferences.');
  });

  it('accepts clean refreshes even when two changes share the same timestamp', async () => {
    fixtures.workspace = workspace({ workResultGuidance: 'Preferences changed elsewhere.' });
    await render();
    expect(guidance().value).toBe('Preferences changed elsewhere.');
    expect(saveButton()).toBeUndefined();
    expect(fixtures.write).not.toHaveBeenCalled();
  });

  it('preserves a dirty draft on refresh without writing refreshed fields back', async () => {
    await edit('My unsaved handoff preferences');
    fixtures.workspace = workspace({ instructions: 'Instructions changed elsewhere.', reviewBeforeHandoff: true, updatedAt: '2026-10-08 12:00:02' });
    await render();
    expect(guidance().value).toBe('My unsaved handoff preferences');
    await save();
    expect(fixtures.write.mock.calls[0][0]).toEqual({ id: 'test-agent', workResultGuidance: 'My unsaved handoff preferences' });
    await acknowledge({ updatedAt: '2026-10-08 12:00:03' });
    expect(mountedProps<{ value: string }>(generalInstructions()).value).toBe('Instructions changed elsewhere.');
    expect(saveButton()).toBeUndefined();
  });

  it('applies the latest deferred workspace when a dirty draft is reverted', async () => {
    await edit('My unsaved handoff preferences');
    fixtures.workspace = workspace({ workResultGuidance: 'First external update' });
    await render();
    fixtures.workspace = workspace({ workResultGuidance: 'Latest external update', instructions: 'Latest general instructions.' });
    await render();
    expect(guidance().value).toBe('My unsaved handoff preferences');

    await edit('  Original agent handoff preferences.  ');
    expect(guidance().value).toBe('Latest external update');
    expect(mountedProps<{ value: string }>(generalInstructions()).value).toBe('Latest general instructions.');
    expect(saveButton()).toBeUndefined();
    expect(fixtures.write).not.toHaveBeenCalled();
  });

  it('keeps new typing in multiple fields while an earlier save finishes', async () => {
    await edit('First submitted preferences');
    await save();
    expect(saveButton()?.disabled).toBe(true);
    await edit('New preferences while saving');
    await edit('New general instructions while saving', generalInstructions());
    fixtures.workspace = workspace({ workResultGuidance: 'First submitted preferences', updatedAt: '2026-10-08 12:00:01' });
    await render();
    await acknowledge();
    expect(guidance().value).toBe('New preferences while saving');
    expect(generalInstructions().value).toBe('New general instructions while saving');
    expect(saveButton()?.disabled).toBe(false);
    await save();
    expect(fixtures.write.mock.calls[1][0]).toEqual({
      id: 'test-agent', workResultGuidance: 'New preferences while saving', instructions: 'New general instructions while saving',
    });
  });

  it('retains a failed save for retry', async () => {
    await edit('Keep my unsaved preferences');
    await save();
    await act(async () => fixtures.write.mock.calls[0][1].onError(new Error('Offline')));
    expect(guidance().value).toBe('Keep my unsaved preferences');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Your changes are still here.');
    expect(saveButton()?.disabled).toBe(false);
    await save();
    expect(fixtures.write).toHaveBeenCalledTimes(2);
    expect(fixtures.write.mock.calls[1][0]).toEqual({ id: 'test-agent', workResultGuidance: 'Keep my unsaved preferences' });
  });

  it('blocks oversized guidance even when an input callback bypasses maxlength', async () => {
    await edit('x'.repeat(WORK_RESULT_GUIDANCE_MAX + 1));
    expect(guidance().getAttribute('aria-invalid')).toBe('true');
    expect(saveButton()?.disabled).toBe(true);
    await save();
    expect(fixtures.write).not.toHaveBeenCalled();
  });
});

describe('Archive agent', () => {
  /** A request that resolves only when the test says so. */
  function heldArchive() {
    let finish!: () => void;
    let fail!: (err: Error) => void;
    fixtures.archive.mockReturnValueOnce(new Promise((resolve, reject) => { finish = () => resolve({}); fail = reject; }));
    return { finish, fail };
  }
  const archiveButton = () => [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Archive agent'))!;
  const clickArchive = () => act(async () => { archiveButton().dispatchEvent(new window.Event('click', { bubbles: true })); });

  it('goes Home on the confirming click, before the request returns, and only toasts when it does', async () => {
    const request = heldArchive();
    await clickArchive();
    expect(fixtures.archive).toHaveBeenCalledExactlyOnceWith('test-agent');
    expect(fixtures.goHome).toHaveBeenCalledOnce();
    expect(fixtures.goHome.mock.invocationCallOrder[0]).toBeLessThan(fixtures.archive.mock.invocationCallOrder[0]!);
    expect(fixtures.success).not.toHaveBeenCalled();
    // Leaving unmounts the view. The toast still comes.
    await act(async () => root!.unmount());
    root = undefined;
    await act(async () => request.finish());
    expect(fixtures.success).toHaveBeenCalledExactlyOnceWith('Test agent archived');
    expect(fixtures.goHome).toHaveBeenCalledOnce();
  });

  it('a failed archive is a toast naming the agent, wherever the person is', async () => {
    const request = heldArchive();
    await clickArchive();
    await act(async () => request.fail(new Error('Offline')));
    expect(fixtures.error).toHaveBeenCalledExactlyOnceWith("Couldn't archive Test agent", { description: 'Offline' });
    expect(fixtures.success).not.toHaveBeenCalled();
    expect(fixtures.goHome).toHaveBeenCalledOnce();
  });

  it('stays put when the confirm is cancelled', async () => {
    fixtures.confirm.mockResolvedValue(false);
    await clickArchive();
    expect(fixtures.archive).not.toHaveBeenCalled();
    expect(fixtures.goHome).not.toHaveBeenCalled();
  });
});
