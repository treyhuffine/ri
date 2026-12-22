/** Every place that starts a chat from the model menu keeps what was typed. */
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { replacementChat, type ReplacementChat } from './use-replacement-chat';
import { useNewExecutionChat } from './use-execution';
import { useNewMainChat } from './use-main-chat';
import { useScheduleChat } from '@/components/triggers/use-schedule-chat';
import { useSkillChat } from '@/components/skills/use-skill-chat';
import { useDocumentChat } from '@/components/ai-elements/slideout-chat';
import type { TaskRecord } from '@/db/types';

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/components/home/home-context', async original => ({
  ...await original<typeof import('@/components/home/home-context')>(),
  useHomeDocumentScope: () => ({ homeId: 'home', viewerId: 'local' }),
}));
vi.mock('@/lib/trpc/client', async original => {
  const create = { mutate: h.create }, never = { query: () => new Promise(() => {}) };
  return { ...await original<typeof import('@/lib/trpc/client')>(), trpcClient: {
    documentChat: { create, list: never }, coordinatorChat: { create }, workspaces: { chatNewPost: create },
    sessions: { newChatPost: create, runtimeStatusGet: never, get: never },
  } };
});

type Start = (opts?: ReplacementChat) => Promise<unknown>;
const PLACES: [string, () => Start][] = [
  ['a work chat', function useWork() { return useNewExecutionChat('chat').mutateAsync; }],
  ['the main chat', useMain],
  ['an agent’s main chat', function useAgent() { return useNewMainChat('agent').mutateAsync; }],
  ['a schedule’s chat', function useSchedule() { return useScheduleChat('new').newChat.mutateAsync; }],
  ['a skill’s chat', function useSkill() { return useSkillChat('draft:notes', 'build').newChat.mutateAsync; }],
  ['a task’s chat', function useTask() { return useDocumentChat('task', { id: 'task' } as TaskRecord).newChat.mutateAsync; }],
];
function useMain() { return useNewMainChat(null).mutateAsync; }
const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship it' }] }] };
const KEY = 'ri:chat-draft:';
let stored: Map<string, string>;
let stop: () => Promise<void>;

async function mount(usePlace: () => Start): Promise<Start> {
  let start!: Start;
  function Place() { const next = usePlace(); useEffect(() => { start = next; }); return null; }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.querySelector('main')!);
  stop = () => act(async () => {
    root.unmount();
    client.clear();
    // React Query tells its hooks about a change on a timer. Let the last one run while there's still a window.
    await new Promise(resolve => setTimeout(resolve));
  });
  await act(async () => root.render(<QueryClientProvider client={client}><Place /></QueryClientProvider>));
  return start;
}

beforeEach(() => {
  const { window, document } = parseHTML('<html><body><main /></body></html>');
  stored = new Map();
  vi.stubGlobal('window', Object.assign(window, { localStorage: { setItem: (key: string, value: string) => stored.set(key, value) } }));
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  h.create.mockReset().mockResolvedValue({ session: { id: 'fresh' } });
});
afterEach(async () => { await stop(); vi.unstubAllGlobals(); });

it.each(PLACES)('puts the words in the box of the chat that replaces %s', async (_, usePlace) => {
  const start = await mount(usePlace);
  await act(async () => { await start(replacementChat({ harness: 'claude', model: 'opus', effort: 'high' }, { doc })); });
  expect([...stored.keys()]).toEqual([expect.stringMatching(new RegExp(`^${KEY}.*fresh$`))]);
  expect(JSON.parse([...stored.values()][0])).toMatchObject({ doc });
  // The words stay on this device. The Home only hears the pick.
  const { body } = h.create.mock.calls[0][0];
  expect(body).toMatchObject({ providerId: 'claude', model: 'opus', effort: 'high' });
  expect(body).not.toHaveProperty('draft');
});

it('starts a plain new chat with an empty box', async () => {
  const start = await mount(useMain);
  await act(async () => { await start(); });
  expect(h.create).toHaveBeenCalledExactlyOnceWith({ body: {} });
  expect(stored.size).toBe(0);
});

it('still opens the new chat when this device can’t save the words', async () => {
  const start = await mount(useMain);
  window.localStorage.setItem = () => { throw new Error('Full'); };
  let started: unknown;
  await act(async () => { started = await start(replacementChat({ harness: 'claude' }, { doc })); });
  expect(started).toEqual({ session: { id: 'fresh' } });
});
