/** The page `sideways.browser.test.ts` measures: a chat with every kind of row,
 *  a note and a task holding everything the editor can, and what an agent writes
 *  outside a chat: a brief and a handoff on its own page. `?text=` picks the long
 *  text all of it is written in. */
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatEventRecord, ChatEventSource, TaskRecord, WorkResultDetail, WorkResultRecord } from '@/db/types';
import { toChatEventDTOs } from '@/lib/api/dto/chat-event';
import { TipProvider } from '@/components/ui/tip';
import { ArtifactPreviewProvider } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { ChatTranscript } from '@/components/chat-ui/chat-transcript';
import { ResultRenderer } from '@/components/chat-ui/handoffs/result-renderer';
import { EntityBriefCard } from '@/components/entities/entity-brief-card';
import { NoteEditor } from '@/components/editor/rich-editor';
import { PersonalTaskDocument } from '@/components/tasks/personal-task-document';
import { WorkContext, type WorkActivity, type WorkNavigation } from '@/contexts/work-context';
import type { EntityBriefHandle } from '@/hooks/use-entity-brief';
import { resultKey } from '@/hooks/use-results';
import { trpc } from '@/lib/trpc/client';
import { LONG_PATH, LONG_WORDS } from './sideways';

const long = new URLSearchParams(location.search).get('text') === 'path' ? LONG_PATH : LONG_WORDS;
const PR = 'https://github.com/example/an-organization-with-a-long-name/pull/12345';

const at = '2026-12-01T10:00:00.000Z';
let n = 0;
const row = (source: ChatEventSource, input: Partial<ChatEventRecord> = {}): ChatEventRecord => ({
  id: `${source}-${n++}`, createdAt: at, updatedAt: at, sessionId: 'chat', senderSessionId: null, authorMemberId: null, phase: null,
  role: source === 'user' ? 'user' : 'assistant', source, content: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null,
  externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null,
  sourcePartIndex: 0, partRevision: null, attachments: [], revision: 0, ...input,
} as unknown as ChatEventRecord);
const call = (id: string, toolName: string, toolInput: unknown, result?: string, parent?: string) => [
  row('tool_call', { toolName, toolInput, externalToolCallId: id, externalParentToolCallId: parent ?? null } as never),
  ...(result ? [row('tool_result', { role: 'tool', content: result, externalToolCallId: id, externalParentToolCallId: parent ?? null } as never)] : []),
];

const markdown = [
  `# ${long}`, long, `**${long}** and \`${long}\` and [${long}](https://example.com/${long})`, `https://example.com${LONG_PATH}?${LONG_PATH}`,
  `- ${long}\n  - ${long}\n    - ${long}\n      1. ${long}`, `> ${long}`,
  '```ts\nconst line = "' + long + long + '";\n```',
  `| File | What changed | Who | When |\n|---|---|---|---|\n| ${long} | ${long} | Sam | Friday |`,
  `The sum $$a^2 + b^2 = c^2$$ holds, and so does $$\\int_0^1 ${'x + '.repeat(80)} y$$`, `$$\n\\sum_{i=1}^{n} ${'x_i + '.repeat(60)} y\n$$`,
].join('\n\n');

/** Every kind of row, so a new one doesn't typecheck until it's here. An empty
 *  one draws nothing, or is a card the gallery's own check covers. */
const rows: Record<ChatEventSource, ChatEventRecord[]> = {
  user: [
    row('user', {
      content: `${long}\n${LONG_PATH} [[file:plan.pdf]] [[file:notes.txt]] [[task:019a0000-0000-7000-8000-000000000001]] [[note:019a0000-0000-7000-8000-000000000002]]`,
      attachments: [
        { fileName: 'plan.pdf', originalName: `${long}.pdf`, mimeType: 'application/pdf', size: 48_000, uploadedAt: at },
        { fileName: 'notes.txt', originalName: `${long}.txt`, mimeType: 'text/plain', size: 4_000, uploadedAt: at },
      ],
    }),
    row('user', { content: `[from trigger ${long} (019a0000-0000-7000-8000-000000000004)]\n\n${long}` }),
  ],
  agent: [row('agent', { content: markdown })],
  thinking: [row('thinking', { content: long })],
  tool_call: [
    ...call('described', 'Bash', { command: `cd ${LONG_PATH} && gh pr create`, description: long }, PR),
    ...call('plain', 'Bash', { command: `cd ${LONG_PATH}` }, `${LONG_PATH}\n${long}`),
    ...call('edit', 'Edit', { file_path: LONG_PATH, old_string: long, new_string: `${long} ${long}` }, 'ok'),
    ...call('read', 'Read', { file_path: LONG_PATH }, 'one\ntwo'),
    ...call('mcp', `mcp__${long.replace(/\W+/g, '_')}__create_branch`, { repository_full_name: long }, PR),
    ...call('search', 'Grep', { pattern: long, path: LONG_PATH }, long),
    ...call('web', 'WebFetch', { url: `https://example.com${LONG_PATH}` }, long),
    ...call('agent', 'Agent', { description: long, prompt: long, subagent_type: 'Explore' }, long),
    ...call('nested', 'Bash', { command: `cd ${LONG_PATH}`, description: long }, PR, 'agent'),
  ],
  tool_result: [row('tool_result', { role: 'tool', content: long })],
  system: [],
  result: [],
  cron: [],
  unknown: [],
  rate_limit: [row('rate_limit', { content: long })],
  error: [row('error', { content: long })],
  recap: [row('recap', { content: long })],
  background_task: [row('background_task', { content: long, raw: { type: 'background_task', phase: 'completed', taskId: 't', taskType: 'local_bash', status: 'failed', description: long, summary: long } } as never)],
  email_draft: [],
  permission_request: [row('permission_request', { toolName: 'Bash', toolInput: { command: long }, content: long })],
  permission_response: [row('permission_response', { content: long })],
  question_request: [row('question_request', { toolInput: { questions: [{ question: long }] } })],
  question_response: [row('question_response', { content: long })],
  approval_request: [],
  approval_response: [row('approval_response', { content: long })],
  connection_request: [],
  connection_response: [row('connection_response', { content: long })],
  auth_required: [row('auth_required', { content: long, toolInput: { providerType: 'opencode', loginCommand: long } })],
};
const events = Object.values(rows).flat().map((e, i) => ({ ...e, createdAt: new Date(Date.parse(at) + i * 1000).toISOString() }));

const body = [
  `# ${long}`, `## ${long}`, long, `**${long}** \`${long}\` [${long}](https://example.com${LONG_PATH})`, `https://example.com${LONG_PATH}`,
  `- ${long}\n  - ${long}\n    - ${long}`, `1. ${long}`, `- [ ] ${long}\n- [x] ${long}`, `> ${long}`, '```ts\nconst line = "' + long + '";\n```',
  `[[file:${LONG_PATH.split('/').at(-1)}]] [[task:019a0000-0000-7000-8000-000000000003]]`,
].join('\n\n');

/** Every field the page shows, and a subtask, a link and a result below. */
const task = {
  id: 'task', createdAt: at, updatedAt: at, parentId: 'parent', areaId: null, title: long, body, status: 'todo', completedAt: null, hardDeadline: '2026-12-04', resurfaceAfter: '2026-12-02',
  energy: 'deep', effort: 'large', recurrence: long, nextRecurrenceAt: '2026-12-07', blockedOn: long, blockedSince: at,
} as unknown as TaskRecord;

const brief: EntityBriefHandle = {
  state: {
    status: 'fresh', contentHash: '',
    brief: { version: 1, entityType: 'task', entityId: 'task', contentHash: '', generatedAt: at, provider: 'codex', model: null, summary: long, points: [long], open: [long], suggestions: [long] },
  },
  isLoading: false, isGenerating: false, loadError: null, generateError: null, refresh: () => {},
};
const handoff = {
  result: {
    id: 'handoff', createdAt: at, updatedAt: at, title: long, body: long, attention: long, links: [{ kind: 'url', label: long, url: `https://example.com${LONG_PATH}` }], attachments: [], sourceChatSessionId: null,
    walkthrough: {
      calls: [{ call: long, why: long }], steps: [{ step: long, expect: long }], checked: [long], notChecked: [long], details: long,
      decision: { question: long, options: [{ label: long, detail: long, message: long, recommended: true }, { label: 'Wait', message: 'Wait' }] },
    },
  },
  taskIds: [], reviews: [], aiReviews: [], supersedes: null, successor: null, successorId: 'newer', reviewTargetId: null,
} as unknown as WorkResultDetail;

// Only what's put here: nothing on this page has a Home to ask.
window.fetch = () => new Promise(() => {});
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
client.setQueryData(trpc.tasks.list.queryKey({ parentId: task.id }), [{ ...task, id: 'subtask', parentId: task.id }] as never);
client.setQueryData(trpc.entities.backlinksTypeGet.queryKey({ params: { type: 'task', id: task.id } }), { backlinks: [{ sourceType: 'note', sourceId: 'note', title: long }], outgoing: [] });
client.setQueryData(['results', 'list', { taskId: task.id, limit: 5 }], [{ id: 'result', createdAt: at, title: long, content: long, attachments: [] } as unknown as WorkResultRecord]);
client.setQueryData(resultKey('handoff'), handoff);

const stay = () => {};
const navigation: WorkNavigation = { openAgent: stay, openExecution: stay, openTask: stay, openNote: stay, goHome: stay };
const activity: WorkActivity = { activeSessionId: 'chat', streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(), setActiveExecutionId: stay, setSessionStreaming: stay };
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><WorkContext navigation={navigation} activity={activity}><TipProvider><ArtifactPreviewProvider>
    <div className="flex h-[700px] flex-col bg-background text-foreground">
      <ChatTranscript session={{ id: 'chat', startedAt: at }} events={toChatEventDTOs(events)} isLoading={false} isRunning hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} />
    </div>
    <div data-body="note" className="h-[600px] scrolls-down"><div className="px-6"><NoteEditor title={long} body={body} onBodyChange={stay} /></div></div>
    <div data-body="task" className="h-[600px] scrolls-down"><PersonalTaskDocument task={task} parentTask={{ ...task, id: 'parent' }} openTask={stay} save={stay} autosave={stay} bodyEditor={{ content: body, onChange: stay }} /></div>
    <div data-body="brief" className="h-[600px] scrolls-down"><div className="px-4"><EntityBriefCard entityType="task" body={body} brief={brief} onSuggestion={stay} onOpenDocument={stay} canSend /></div></div>
    <div data-body="handoff" className="h-[600px] scrolls-down"><div className="px-4"><ResultRenderer resultId="handoff" exact /></div></div>
  </ArtifactPreviewProvider></TipProvider></WorkContext></QueryClientProvider>,
);
