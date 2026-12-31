import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { ChatAddMenu } from './chat-add-menu';
import type { SendLaterChoice } from '@/components/chat-ui/queue/send-later-repeat';

const h = vi.hoisted(() => ({
  chat: null as Record<string, unknown> | null,
  personal: true,
  plugins: (() => {}) as (() => void) | null,
  agents: [{ kind: 'agent', id: 'other' }] as unknown[],
  apps: 3,
  opened: [] as (string | undefined)[],
  rows: new Map<string, () => void>(),
}));

// The open menu's rows render inline so they can be read, and each row's action is kept.
vi.mock('./composer-add-menu', () => ({
  ComposerAddMenu: ({ mentions, children }: { mentions: ReactNode; children: ReactNode }) => createElement('div', null, mentions, children),
  AddMenuRow: ({ children, onSelect }: { children: ReactNode; onSelect: () => void }) => {
    h.rows.set(String(children), onSelect);
    return createElement('button', null, children);
  },
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { items: [], total: h.apps } }) }));
vi.mock('@/lib/trpc/client', () => ({ trpc: { chatSources: { search: { queryOptions: () => ({}) } } } }));
vi.mock('@/components/system/menu', () => ({ DropdownMenuSeparator: () => createElement('hr') }));
vi.mock('@/components/agents/agent-folders', () => ({ LinkedFolderDefiner: () => null }));
vi.mock('@/components/home/use-personal-services', () => ({ usePersonalServices: () => h.personal }));
vi.mock('@/components/apps/app-companion-rows', () => ({ AppCompanionRows: () => createElement('button', null, 'Example app') }));
vi.mock('@/components/apps/chat-app-tools', () => ({ ChatAppToolsRow: () => null, ChatAppToolsDialog: () => null }));
vi.mock('@/components/settings/settings-destination', () => ({ useSettingsLink: () => h.plugins }));
vi.mock('@/hooks/use-execution', () => ({ useSession: () => ({ data: h.chat }) }));
vi.mock('@/hooks/use-message-queue', () => ({ useMessageQueue: () => ({ data: undefined }) }));
vi.mock('@/hooks/use-workspaces', () => ({
  useWorkspace: () => ({ data: null }),
  useAgentFolders: () => ({ data: null }),
  useMentionAgents: (enabled: boolean) => enabled ? h.agents : [],
}));

const render = (coordination = true, onSendLater?: (choice: SendLaterChoice) => void) => renderToStaticMarkup(createElement(
  ChatCapabilities.Provider,
  { value: { deliveryReceipts: true, coordination } },
  createElement(ChatAddMenu, {
    sessionId: 'chat',
    editor: { current: { openMentionMenu: (prefix?: string) => { h.opened.push(prefix); } } as never },
    onPick: () => {},
    onSendLater,
  }),
));

beforeEach(() => {
  h.personal = true;
  h.plugins = () => {};
  h.agents = [{ kind: 'agent', id: 'other' }];
  h.apps = 3;
  h.opened = [];
  h.rows.clear();
  h.chat = {
    id: 'chat', status: 'active', type: 'execution', surfaceKind: null, externalSessionId: null, surfaceRef: null,
    workspaceId: 'agent', harness: 'claude', prePlanMode: null,
  };
});

it('offers everything an agent chat can do', () => {
  const html = render();
  for (const row of ['Tasks', 'Notes', 'Agents', 'Apps', 'Example app', 'Link a folder', 'Add apps']) expect(html).toContain(row);
});

it('leaves mode changes to the mode chip', () => {
  expect(render()).not.toContain('Plan mode');
});

it('narrows the @ menu to the kind a row names', () => {
  render();
  for (const row of ['Tasks', 'Notes', 'Agents', 'Apps']) h.rows.get(row)?.();
  // Apps lists every app the chat can use, connected services included.
  expect(h.opened).toEqual(['task:', 'note:', 'agent:', 'app:']);
});

it('keeps apps to one row however many apps and accounts there are', () => {
  h.apps = 40;
  expect(render().match(/>Apps</g)).toHaveLength(1);
});

it('leaves out a row with nothing behind it', () => {
  h.apps = 0;
  expect(render()).not.toContain('>Apps<');
  h.agents = [];
  expect(render()).not.toContain('Agents');
  // A shared chat can't reach other agents.
  h.agents = [{ kind: 'agent', id: 'other' }];
  expect(render(false)).not.toContain('Agents');
  // The main chat has no agent to link a folder to.
  h.chat = { ...h.chat, workspaceId: null };
  expect(render()).not.toContain('Link a folder');
  h.plugins = null;
  expect(render()).not.toContain('Add plugins');
});

it('keeps personal rows out of a team Home', () => {
  h.personal = false;
  const html = render();
  expect(html).not.toContain('Link a folder');
  expect(html).not.toContain('Add plugins');
});

it('still names what can be mentioned before the chat has loaded', () => {
  h.chat = null;
  const html = render();
  expect(html).toContain('Tasks');
  expect(html).not.toContain('Link a folder');
});

it('offers Send later, once or on repeat, where the composer can send later, and no separate schedule row', () => {
  expect(render()).not.toContain('Send later');
  const html = render(true, () => {});
  expect(html).toContain('Send later');
  // Repeat lives inside Send later's picker now (docs/send-later.md).
  expect(html).not.toContain('Schedule this chat');
});
