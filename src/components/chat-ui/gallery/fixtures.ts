import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT, type BrowserHandedBackView, type BrowserRequestView } from '@/lib/browser/request-events';
import type { ChatEventRecord, EmailDraft, EntityVersionRecord, WorkResultRecord } from '@/db/types';
import type { PendingInput } from '@/lib/api/sessions';
import type { ApprovalRequestView } from '@/lib/integrations/approval-describe';
import type { ConnectionRequestView } from '@/lib/integrations/connection-catalog';
import { encodeSource, sourceMarker } from '@/lib/chat-sources/reference';
import type { SourceDescriptor } from '@/lib/chat-sources/types';
import { CHAT_MESSAGE_SENT, AGENT_REQUEST_REPLY_INSTRUCTIONS, AGENT_RESPONSE_INSTRUCTIONS } from '@/lib/sessions/chat-message';

export const CHAT_ID = '019a0000-0000-7000-8000-000000000001';
export const DRAFT_ID = '019a0000-0000-7000-8000-000000000002';
export const RECORD_ID = '019a0000-0000-7000-8000-000000000003';
export const NOW = '2026-10-19T14:00:00.000Z';

export const SENDER_CHAT_ID = '019a0000-0000-7000-8000-000000000004';
export const RECEIVER_CHAT_ID = '019a0000-0000-7000-8000-000000000005';
/** The states that show an answer the work chat returned, with Archive chat beside its link. */
export const isReturnedAnswerState = (state: string) => state === 'reply' || state.startsWith('reply-');

export function chatMessageExample(state: string) {
  const question = 'Please review the date handling in the new runner. Check the boundary at midnight and return your findings before I prepare the handoff.';
  const answer = 'The midnight boundary is correct. I found one missing daylight saving test and added it. All 18 date tests now pass.';
  const reply = isReturnedAnswerState(state);
  const senderId = reply ? RECEIVER_CHAT_ID : SENDER_CHAT_ID;
  const receiverId = reply ? SENDER_CHAT_ID : RECEIVER_CHAT_ID;
  const content = reply
    ? `[Ri agent request gallery-question: response.]\nRequest: ${question}\nResponding chat: ${senderId}\n${answer}\n\n${AGENT_RESPONSE_INSTRUCTIONS}`
    : `[Ri agent question. Request ID: gallery-question. Requesting chat: ${SENDER_CHAT_ID}.]\n${question}\n\n${AGENT_REQUEST_REPLY_INSTRUCTIONS}`;
  // An answer is saved the way Ri saves one now, with its coordination record.
  const raw = reply ? { agentCoordination: { deliveryId: 'gallery-answer-delivery', kind: 'answer', senderKind: 'agent', sourceSessionId: senderId, sourceEventId: 'gallery-answer', requestId: 'gallery-question', content: answer, originalRequest: question } } : null;
  return {
    received: event('user', { id: 'gallery-received', sessionId: receiverId, senderSessionId: senderId, role: 'user', content, raw }),
    sent: event('system', { id: 'gallery-sent', sessionId: senderId, content: CHAT_MESSAGE_SENT, role: 'system', raw: { chatMessageSent: { version: 1, targetSessionId: receiverId, targetEventId: 'gallery-received', preview: reply ? answer : question } } }),
  };
}

/** What archiving the example's work chat would lose, for the uncommitted-files dialog. */
export const GALLERY_UNCOMMITTED_FILES = [{ path: 'notes/date-boundaries.md', change: 'untracked' }, { path: 'src/runner/dates.ts', change: 'changed' }] as const;

export const HTML_DOCUMENT = `<!doctype html><html><head><style>
body{font:16px system-ui;padding:28px;background:light-dark(#f5f6f2,#20241e);color:light-dark(#293026,#e6ebdf)}h1{font-size:26px}p{line-height:1.6}button{font:inherit;padding:10px 16px;border:0;border-radius:8px;background:#516641;color:white;cursor:pointer}output{display:block;margin-top:16px;font-size:20px;font-weight:600}
</style></head><body><p>FRIDAY REVIEW</p><h1>A little more focus</h1><p>Three decisions. One owner for each next step. A review that leaves room to do the work.</p><button id="decision">Record an example decision</button><output id="count">0 decisions recorded</output><script>let count=0;document.getElementById('decision').onclick=()=>{count++;document.getElementById('count').textContent=count+' decisions recorded'};</script></body></html>`;

export function event(source: string, input: Partial<ChatEventRecord> = {}): ChatEventRecord {
  return { id: `${source}-example`, createdAt: NOW, updatedAt: NOW, sessionId: CHAT_ID, senderSessionId: null, authorMemberId: null, phase: null, role: 'assistant', source, content: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null, externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null, sourcePartIndex: 0, partRevision: null, attachments: [], ...input };
}

export function emailDraft(state: string): EmailDraft {
  return { version: 1, revision: 0, status: state === 'sent' ? 'sent' : state === 'uncertain' ? 'uncertain' : 'draft', connectionId: 'gallery-gmail', to: 'alex@example.com', cc: '', bcc: '', subject: 'A quick project update', body: 'Hi Alex,\n\nThe dashboard is ready for review. Could we walk through it on Friday?\n\nThanks,\nSam', sentAt: state === 'sent' ? NOW : null, fromLabel: state === 'draft' ? null : 'sam@example.com', messageId: state === 'sent' ? 'gallery-message' : null, error: state === 'uncertain' ? 'Delivery could not be confirmed. Check Sent mail before creating another email' : null };
}

export function pendingInput(id: string, state: string): PendingInput[] {
  if (id === 'permissions') return [{ kind: 'permission', requestId: 'gallery-permission', sessionId: CHAT_ID, toolUseId: 'gallery-tool', toolName: 'Bash', input: { command: 'pnpm test --filter=calendar' }, title: 'Run the calendar tests', description: 'Checks the calendar changes before handing them back to you.', createdAt: NOW }];
  if (id !== 'questions') return [];
  const first = { header: 'Meeting format', question: 'How would you like to meet?', options: [{ label: 'Video call', description: 'A quick call from wherever you are.' }, { label: 'In person', description: 'Meet at the office.' }], multiSelect: state === 'multiple' };
  return [{ kind: 'question', requestId: 'gallery-question', sessionId: CHAT_ID, toolUseId: 'gallery-tool', originalInput: {}, questions: state === 'steps' ? [first, { header: 'Timing', question: 'Which day works best?', options: [{ label: 'Thursday', description: 'Morning or afternoon.' }, { label: 'Friday', description: 'A shorter end-of-week review.' }] }] : [first], createdAt: NOW }];
}

export function approvals(state: string): ChatEventRecord[] {
  const view: ApprovalRequestView = { approvalId: 'gallery-approval', actionId: 'google_calendar.create_event', toolName: 'google_calendar__create_event', actionLabel: 'Create event', toolkitName: 'Google Calendar', providerId: 'google', connectionId: 'gallery-google', account: 'sam@example.com', risk: 'medium', outward: true, summary: 'Project review · Fri, Oct 23, 10:00 AM', details: [{ label: 'Attendees', value: 'alex@example.com' }, { label: 'Duration', value: '30 minutes' }] };
  return [event('approval_request', { toolInput: view }), ...(state === 'batch' ? [event('approval_request', { id: 'approval-second', toolInput: { ...view, approvalId: 'gallery-approval-second', summary: 'Team planning · Mon, Oct 26, 9:00 AM' } })] : [])];
}

export const CONNECTION_VIEW: ConnectionRequestView = {
  kind: 'allow_agent', providerId: 'google', providerName: 'Google', toolkitIds: ['gmail'], label: 'Gmail', method: 'oauth2', credentialFields: [], reason: 'I need access to this account to help with your review.', requestedBy: 'agent', onBehalf: false, connectionId: 'gallery-gmail', scopes: null, authConfigId: null, account: 'sam@example.com', requestedAccount: null, agent: { workspaceId: RECORD_ID, name: 'Planning' }, accounts: [{ accountId: 'sam@example.com', connectionId: 'gallery-gmail', authConfigId: null, label: 'sam@example.com' }], preselected: ['sam@example.com'],
};

export function connectionResponse(outcome: string) {
  return event('connection_response', { id: 'connection-answer', toolIsError: outcome === 'declined', toolInput: { requestEventId: 'connection_request-example', outcome, providerId: 'google', label: 'Gmail', account: 'sam@example.com', toolkitIds: ['gmail'] }, content: outcome === 'declined' ? 'Not now' : 'Access granted' });
}

export const browserRequest = () => event('system', { id: 'browser-request-example', role: 'system', content: BROWSER_REQUEST_EVENT, raw: { profile: 'gallery', workspaceId: RECORD_ID, reason: 'Sign in to Northwind', site: 'northwind.example', tabId: null, everywhere: true } satisfies BrowserRequestView });
export const browserHandedBack = (how: BrowserHandedBackView['how'] = 'done') => event('system', { id: 'browser-handed-back', role: 'system', content: BROWSER_HANDED_BACK_EVENT, raw: { requestId: 'browser-request-example', how } satisfies BrowserHandedBackView });

const HANDOFF_BASE = {
  createdAt: NOW, updatedAt: NOW, userId: 'local', actorSource: 'ai', actorUserId: 'local', actorMemberId: null, actorSessionId: CHAT_ID, sourceChatSessionId: CHAT_ID, sourceExecutionId: null, sourceEventId: null, requestHash: 'gallery', attention: null, codeRevision: null, supersedesId: null,
} as const;
const shot = (fileName: string, originalName: string) => ({ fileName, originalName, mimeType: 'image/png', size: 2048, uploadedAt: NOW });

export const HANDOFF_COMMIT = '9ee2b3e4c1d0a7f6b5e4d3c2b1a09f8e7d6c5b4a';

/** A code change handed off the way the guidance asks: where to open it, pictures, the calls it made, the one check only the person can make, the next step. */
export const HANDOFF: WorkResultRecord = {
  ...HANDOFF_BASE, id: RECORD_ID, codeRevision: { commitSha: HANDOFF_COMMIT, workingTreeState: 'clean', capturedAt: NOW },
  title: 'Tasks can repeat weekly, and the next date shows on the card',
  body: 'Repeating tasks now work from the task itself. Set Repeat to Weekly and the next date appears under the due date. Marking it done makes next week\'s copy right away.',
  attachments: [shot('gallery-shot-menu.png', 'Repeat menu.png'), shot('gallery-shot-rail.png', 'Task card on a phone.png')],
  links: [{ kind: 'url', label: 'PR #81', url: 'https://github.com/example/ri/pull/81' }],
  walkthrough: {
    tryIt: [
      { kind: 'url', label: 'Open locally', url: 'http://localhost:42241/?task=example' },
      { kind: 'url', label: 'Open remotely', url: 'https://repeat-sam.beamd.run/?task=example' },
    ],
    calls: [
      { call: 'The next copy counts from the due date, not the day you finish', why: 'Finishing a task late keeps it on the same weekday.' },
      { call: 'Repeat sits under the due date instead of in the ⋯ menu', why: 'It shows on every task, so it takes one more row on a phone.' },
    ],
    steps: [{ step: 'Open a repeating task on your phone', expect: 'The Repeat row fits on one line' }],
    checked: ['Set Repeat to Weekly and marked it done at desktop and phone width', 'All 214 task tests pass, and typecheck and lint are clean'],
    notChecked: ['The Windows desktop app'],
    nextStep: { label: 'Merge PR #81', message: 'Looks good. Merge PR #81.' },
    details: '**Branch** `repeat-weekly` at `9ee2b3e`\n\n**Files changed**\n- `src/components/tasks/repeat-editor.tsx`\n- `src/lib/tasks/recurrence.ts`\n\n**Tests** 214 passed in `src/lib/tasks`',
  },
};

/** The same change when the person has a choice to make before the agent goes on. */
export const HANDOFF_DECISION: WorkResultRecord = {
  ...HANDOFF,
  walkthrough: {
    ...HANDOFF.walkthrough,
    nextStep: undefined,
    decision: {
      question: 'Merge now, or check it on Windows first?',
      options: [
        { label: 'Merge now', detail: 'Nothing about Repeat is specific to Windows, and the tests pass everywhere.', message: 'Merge PR #81 now.', recommended: true },
        { label: 'Check it on Windows first', detail: 'I build the Windows app and click through Repeat, about 20 minutes, then merge.', message: 'Check it on Windows first, then merge if it works.' },
      ],
    },
  },
};

/** A page saved with the findings, opened in the file viewer. */
export const HANDOFF_HTML = { fileName: 'gallery-review-plan.html', originalName: 'Review plan.html', mimeType: 'text/plain', size: HTML_DOCUMENT.length, uploadedAt: NOW };

/** Findings take the same shape: the verdict, how to confirm what matters, the evidence folded. */
export const HANDOFF_FINDINGS: WorkResultRecord = {
  ...HANDOFF_BASE, id: RECORD_ID,
  title: 'Hold today\'s release: one checkout bug',
  body: 'Everything else is ready to ship. A coupon applied at checkout still charges the full price, so the release should wait for that fix.',
  attachments: [{ fileName: 'gallery-report.pdf', originalName: 'Release audit.pdf', mimeType: 'application/pdf', size: 48_000, uploadedAt: NOW }, HANDOFF_HTML],
  links: [{ kind: 'url', label: 'Staging', url: 'https://staging.example.com/checkout' }],
  walkthrough: {
    steps: [
      { step: 'On staging, check out a membership with the coupon FRIDAY10', expect: 'The total shows $18. Today it shows $20' },
      { step: 'Read the second page of the audit', expect: 'The other eleven changes are marked ready' },
    ],
    calls: [{ call: 'Counted the coupon bug as blocking', why: 'It charges people more than the price they see.' }],
    checked: ['Read all 12 changes since the last release', 'Ran checkout on staging with three coupons'],
    notChecked: ['Checkout with live payments'],
    nextStep: { label: 'Fix the coupon price', message: 'Fix the coupon price first, then hand it back.' },
    details: 'Staging runs `305cdcb` (develop). Production runs `97a779b`. The coupon path skips `applyDiscount` when the price ID is a legacy one.',
  },
};

/** What another agent found in the example change. Opens on the handoff it reviewed. */
export const HANDOFF_REVIEW: WorkResultRecord = {
  ...HANDOFF_BASE, id: 'gallery-handoff-review',
  title: 'Review of the weekly repeat',
  body: 'Verdict: ready to merge after one small fix.\n\n1. A task due on the 31st skips the months that don\'t have one. It should land on the last day instead.\n2. The new menu has no label for a screen reader.\n\nThe date math and the saved handoff match the request.',
  attachments: [], links: [], walkthrough: null,
};

/** The same review where it came back to the chat that asked for it, or why it didn't happen. */
export const returnedReview = (failed: boolean) => event('error', {
  id: 'gallery-returned-review', role: 'system', content: 'What Ri tells the agent stays with the agent.',
  raw: { agentCoordination: { deliveryId: 'gallery-returned-review', kind: 'message', senderKind: 'system',
    content: failed ? 'The review stopped when Ri restarted' : HANDOFF_REVIEW.body,
    review: { reviewId: 'gallery-review', by: 'Claude Code · opus · high effort', outcome: failed ? 'failed' : 'completed' } } },
});

/** The handoff a newer one replaced, as it folds in the chat. */
export const HANDOFF_EARLIER_ID = 'gallery-handoff-earlier';
export const HANDOFF_EARLIER: WorkResultRecord = {
  ...HANDOFF_BASE, id: HANDOFF_EARLIER_ID,
  title: 'Tasks can repeat weekly',
  body: 'Weekly repeat works. The next date isn\'t shown on the card yet.',
  attachments: [], links: [], walkthrough: null,
};

export const VERSIONS: EntityVersionRecord[] = [
  { id: 'version-agent', createdAt: NOW, updatedAt: NOW, entityType: 'note', entityId: RECORD_ID, source: 'ai', summary: 'Clarified the review agenda', actorSessionId: CHAT_ID, actorMemberId: null, revertedFromVersionId: null, snapshot: { title: 'Friday review', body: '## Friday review\n\n1. Review the dashboard\n2. Decide what ships next\n3. Assign the follow-ups' } },
  { id: 'version-human', createdAt: '2026-10-19T13:00:00.000Z', updatedAt: '2026-10-19T13:00:00.000Z', entityType: 'note', entityId: RECORD_ID, source: 'human', summary: null, actorSessionId: null, actorMemberId: null, revertedFromVersionId: null, snapshot: { title: 'Friday review', body: '## Friday review\n\nLook at the dashboard and talk about next steps.' } },
];

/** Self-contained image, so opening this example never loads an account or attachment. */
export const IMAGE_URL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="400" viewBox="0 0 720 400"><rect width="720" height="400" fill="#e8eee9"/><path d="M0 320 210 105 410 310 550 180 720 340V400H0Z" fill="#57715f"/><path d="m210 105 70 73-45-8-32 24-24-24-46 15Z" fill="#fff"/><circle cx="565" cy="90" r="35" fill="#d6b770"/><text x="32" y="365" fill="#fff" font-family="system-ui" font-size="24">A little room to think</text></svg>')}`;

/** Two fictional screenshots of menus, as a person pastes them into a message. */
export const SCREENSHOTS: Record<string, string> = Object.fromEntries([
  ['gallery-shot-menu.png', ['Board', 'Calendar', 'Schedules']],
  ['gallery-shot-rail.png', ['New chat', 'Search chats']],
].map(([fileName, rows]) => [fileName as string, `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480" viewBox="0 0 720 480"><rect width="720" height="480" fill="#1b1c1f"/><rect x="40" y="70" width="640" height="${(rows as string[]).length * 70 + 40}" rx="16" fill="#0c0c0e"/>${(rows as string[]).map((row, index) => `<text x="80" y="${135 + index * 70}" fill="#d9d9de" font-family="system-ui" font-size="30">${row}</text>`).join('')}</svg>`]));

/** Two fictional PDF pages, as the Home's renderer would draw them. */
export const PDF_PAGES = [
  ['Friday review', 'Decisions to make', 'What ships next', 'Who owns the follow-ups'],
  ['Follow-ups', 'Alex drafts the release note', 'Sam books the demo', 'Everyone reviews the dashboard'],
].map(([title, ...lines]) => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="1656" viewBox="0 0 612 792"><rect width="612" height="792" fill="#fff"/><text x="64" y="110" font-family="system-ui" font-size="34" font-weight="600" fill="#111">${title}</text>${lines.map((line, i) => `<rect x="64" y="${170 + i * 64}" width="10" height="10" rx="5" fill="#57715f"/><text x="88" y="${180 + i * 64}" font-family="system-ui" font-size="20" fill="#333">${line}</text>`).join('')}</svg>`);

/** Fictional connected accounts, as the source adapter describes them. */
function source(toolkitId: string, providerId: string, service: string, account: string, several: boolean, over: Partial<SourceDescriptor> = {}): SourceDescriptor {
  const sourceRef = encodeSource({ v: 1, kind: 'integration', toolkitId, account: { accountId: `${toolkitId}:${account}`, authConfigId: null } });
  return { sourceRef, label: `${service} · ${account}`, chipLabel: several ? `${service} · ${account}` : service, service, accountLabel: account, mark: { kind: 'provider', providerId, toolkitId }, groupId: toolkitId, keywords: [], status: 'ready', chat: true, view: 'none', ...over };
}
export function mentionExample(state: string): { message: string; sources: SourceDescriptor[] } {
  if (state === 'several') {
    const sources = [source('gmail', 'google', 'Gmail', 'Work', true), source('gmail', 'google', 'Gmail', 'Personal', true)];
    return { sources, message: `Find the conference receipt in ${sourceMarker(sources[0].sourceRef)} and forward it from ${sourceMarker(sources[1].sourceRef)} to Alex.` };
  }
  if (state === 'attention') {
    const sources = [source('linear', 'linear', 'Linear', 'sam@example.com', false, { status: 'needs_access' }), source('magicpath', 'magicpath', 'MagicPath', 'sam@example.com', false)];
    return { sources, message: `File the onboarding bug in ${sourceMarker(sources[0].sourceRef)} and sketch the fix in ${sourceMarker(sources[1].sourceRef)}.` };
  }
  const sources = [source('todoist', 'todoist', 'Todoist', 'sam@example.com', false, { view: 'available', openPath: '/apps/~connected/gallery-todoist' })];
  return { sources, message: `${sourceMarker(sources[0].sourceRef)} What’s on my list today?` };
}

/** A service asks for a small review, through the same schema as a real MCP form. */
export const GALLERY_FORM_SCHEMA = {
  type: 'object', properties: {
    project: { type: 'string', title: 'Project name', minLength: 1, maxLength: 120 },
    priority: { type: 'string', title: 'Priority', enum: ['normal', 'high'], default: 'normal' },
    ready: { type: 'boolean', title: 'Ready for review', default: false },
  }, required: ['project'], additionalProperties: false,
};

export function coordinationDeliveryExample(state: string): import('@/db/types').AgentDeliveryRecord {
  const content = state === 'long' ? 'Review the complete implementation, including retry behavior and human control.\n'.repeat(80) : 'Review the date boundary handling before we ship.';
  return { id: 'gallery-coordination-send', createdAt: NOW, updatedAt: NOW, requestId: state === 'forward-failed' ? null : 'gallery-coordination-request', kind: state === 'forward-failed' ? 'message' : 'request', senderKind: state === 'forward-failed' ? 'human' : 'agent', sourceSessionId: CHAT_ID, sourceRunId: null, targetAddress: `session:${SENDER_CHAT_ID}`, targetSessionId: SENDER_CHAT_ID, eventId: 'gallery-coordination-event', sourceEventId: null,
    payload: { version: 1, content, prompt: content, attachments: [] }, status: state === 'forward-failed' ? 'failed' : state === 'approved' ? 'queued' : state === 'denied' ? 'denied' : 'awaiting_approval', acceptedByRunId: null, continuationRunId: null, attempts: 0, nextAttemptAt: null, error: state === 'forward-failed' ? 'The receiving chat was closed before this message could be supplied.' : null };
}

/**
 * A chat that left work running: a dev server and a review subagent still
 * going, a test run that finished and a lint run that failed. Timestamps are
 * relative to now, so the background list's elapsed times read true.
 */
/** Running tasks in a background-work fixture: what the gallery's runtime reports live. */
export function liveTaskIds(events: readonly ChatEventRecord[]): string[] {
  const state = new Map<string, boolean>();
  for (const row of events) {
    const raw = row.raw as { type?: string; taskId?: string; phase?: string } | null;
    if (raw?.type === 'background_task' && raw.taskId) state.set(raw.taskId, raw.phase !== 'completed');
  }
  return [...state].filter(([, live]) => live).map(([id]) => id);
}

/** The plan box's states in the gallery: what the agent is doing in each, as its chat would report it. */
export const PLAN_STATES = {
  plan: { running: false, needsYou: false },
  'plan-working': { running: true, needsYou: null },
  'plan-needs-you': { running: false, needsYou: true },
  'plan-stopped': { running: false, needsYou: null },
  background: { running: false, needsYou: false },
  timer: { running: false, needsYou: false },
} as const satisfies Record<string, { running: boolean; needsYou: boolean | null }>;

export function planState(example: string, state: string): { running: boolean; needsYou: boolean | null } | null {
  return example === 'activity' && Object.hasOwn(PLAN_STATES, state) ? PLAN_STATES[state as keyof typeof PLAN_STATES] : null;
}

/** Progress on its own, before the agent starts any background work. */
export function planInProgress(state: string): ChatEventRecord[] {
  const kept = planWork().filter((row) => ['plan-ask', 'plan-1', 'plan-found', 'plan-2', 'plan-3'].includes(row.id));
  if (state === 'plan-working') return kept;
  const when = new Date(Date.now() - 2 * 60_000).toISOString();
  const content = state === 'plan-needs-you'
    ? 'Should all-day events stay on their original date when you change time zones?'
    : 'I hit the usage limit before I could run the tests. I can pick this up after 6 PM.';
  return [...kept, event('agent', { id: 'plan-paused', content, createdAt: when, updatedAt: when })];
}

/** An agent that set itself a timer and comes back when it ends. */
export function timerWork(): ChatEventRecord[] {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const at = (minutes: number, source: string, input: Partial<ChatEventRecord>) => event(source, { createdAt: ago(minutes), updatedAt: ago(minutes), ...input });
  const description = 'Wait about 9 minutes, then check staging';
  return [
    at(5, 'user', { id: 'timer-ask', role: 'user', content: 'Deploy it to staging and make sure it comes up.' }),
    at(3, 'tool_call', { id: 'timer-call', toolName: 'Bash', externalToolCallId: 'timer-call-id', toolInput: { command: 'sleep 540', description, run_in_background: true } }),
    at(3, 'tool_result', { id: 'timer-result', role: 'tool', externalToolCallId: 'timer-call-id', content: 'Command running in background with ID: timer' }),
    at(3, 'system', { id: 'timer-start', role: 'system', content: 'background_task', raw: { type: 'background_task', phase: 'started', taskId: 'timer', taskType: 'process', toolUseId: 'timer-call-id', description, status: 'running', parentTaskId: null, backgrounded: true } }),
    at(2, 'agent', { id: 'timer-reply', content: 'The deploy is running. I\'ll check staging when it should be up.' }),
  ];
}

/**
 * The plan box's own example: the agent fixed a bug, opened a PR, and ended
 * its turn while two review subagents and the preview server keep running.
 */
export function planWork(): ChatEventRecord[] {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const at = (minutes: number, source: string, input: Partial<ChatEventRecord>) => {
    const when = ago(minutes);
    return event(source, { createdAt: when, updatedAt: when, ...input });
  };
  const titles = ['Find why late events land on the next day', 'Group events by your local day', 'Run the calendar tests and open the PR', 'Review the fix', 'Fold in what the reviews find', 'Hand PR #412 to you'];
  const plan = (id: string, minutes: number, under: number) => at(minutes, 'system', {
    id, role: 'system', content: 'plan',
    raw: { type: 'plan', explanation: null, steps: titles.map((title, i) => ({ id: String(i + 1), title, activeTitle: null, status: i < under ? 'completed' : i === under ? 'in_progress' : 'pending' })) },
  });
  const started = (id: string, minutes: number, taskId: string, callId: string, description: string) => at(minutes, 'system', {
    id, role: 'system', content: 'background_task',
    raw: { type: 'background_task', phase: 'started', taskId, taskType: 'subagent', toolUseId: callId, description, status: 'running', parentTaskId: null, backgrounded: true },
  });
  const progress = (id: string, minutes: number, taskId: string, description: string) => at(minutes, 'system', {
    id, role: 'system', content: 'background_task',
    raw: { type: 'background_task', phase: 'progress', taskId, taskType: 'subagent', description, status: 'running', parentTaskId: null, backgrounded: true },
  });
  return [
    at(9, 'user', { id: 'plan-ask', role: 'user', content: 'Events after 7pm show up on the next day in the calendar. Fix it and get a PR up.' }),
    plan('plan-1', 9, 0),
    at(8, 'agent', { id: 'plan-found', content: 'Found it. The calendar turned each event time into a UTC date before grouping by day, so anything after 7pm Eastern landed on the next day. Fixing it to group by your local day.' }),
    plan('plan-2', 7, 1),
    plan('plan-3', 6, 2),
    at(5, 'tool_call', { id: 'plan-server', toolName: 'Bash', externalToolCallId: 'plan-server-call', toolInput: { command: 'pnpm dev --port 3123', description: 'Preview server', run_in_background: true } }),
    at(5, 'tool_result', { id: 'plan-server-result', role: 'tool', externalToolCallId: 'plan-server-call', content: 'Command running in background with ID: plan-server-call' }),
    at(5, 'system', { id: 'plan-server-start', role: 'system', content: 'background_task', raw: { type: 'background_task', phase: 'started', taskId: 'preview', taskType: 'process', toolUseId: 'plan-server-call', description: 'Preview server', status: 'running', parentTaskId: null, backgrounded: true } }),
    plan('plan-4', 4, 3),
    at(4, 'tool_call', { id: 'plan-bugs', toolName: 'Agent', externalToolCallId: 'plan-bugs-call', toolInput: { description: 'Review the diff for bugs', prompt: 'Review the diff on PR #412 for bugs. Check every view that groups by day.', run_in_background: true } }),
    started('plan-bugs-start', 4, 'bugs', 'plan-bugs-call', 'Review the diff for bugs'),
    at(4, 'tool_call', { id: 'plan-spec', toolName: 'Agent', externalToolCallId: 'plan-spec-call', toolInput: { description: 'Check the date math against the spec', prompt: 'Check the date math in PR #412 against the date spec, including daylight saving.', run_in_background: true } }),
    started('plan-spec-start', 4, 'spec', 'plan-spec-call', 'Check the date math against the spec'),
    at(3, 'agent', { id: 'plan-handoff', content: 'PR #412 is up and the calendar tests pass. Two reviewers are checking it now, one for bugs and one against the date spec, and the preview server is running at localhost:3123. I\'ll fold in what they find, then hand it to you.' }),
    at(2, 'tool_call', { id: 'plan-bugs-read', toolName: 'Read', toolInput: { file_path: 'src/components/calendar/week-view.tsx' }, externalToolCallId: 'plan-bugs-read-call', externalParentToolCallId: 'plan-bugs-call' }),
    progress('plan-bugs-now', 2, 'bugs', 'Reading week-view.tsx'),
    progress('plan-spec-now', 2, 'spec', 'Searching the spec for daylight saving'),
  ];
}

export function backgroundWork(): ChatEventRecord[] {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const at = (minutes: number, source: string, input: Partial<ChatEventRecord>) => {
    const when = ago(minutes);
    return event(source, { createdAt: when, updatedAt: when, ...input });
  };
  const lifecycle = (id: string, minutes: number, fields: Record<string, unknown>, done = false) => at(minutes, done ? 'background_task' : 'system', {
    id, role: 'system', content: done ? String(fields.summary ?? '') : 'background_task',
    raw: { type: 'background_task', phase: done ? 'completed' : 'started', ...fields, ...(done ? { report: { summary: fields.summary ?? null, outputFile: null, usage: null } } : {}) },
  });
  const bash = (id: string, minutes: number, callId: string, command: string, description: string) => [
    at(minutes, 'tool_call', { id, toolName: 'Bash', externalToolCallId: callId, toolInput: { command, description, run_in_background: true } }),
    at(minutes, 'tool_result', { id: `${id}-result`, role: 'tool', externalToolCallId: callId, content: `Command running in background with ID: ${callId}` }),
  ];
  return [
    at(24, 'user', { id: 'bg-ask', role: 'user', content: 'Fix the calendar date bug, then check it.' }),
    at(23, 'agent', { id: 'bg-plan', content: 'Fixed. Starting a dev server for the preview, running the tests and lint, and asking a subagent to review the diff.' }),
    ...bash('bg-server', 22, 'gallery-server', 'pnpm dev --port 3123', 'Start the dev server on port 3123'),
    lifecycle('bg-server-start', 22, { taskId: 'server', taskType: 'process', toolUseId: 'gallery-server', description: 'Start the dev server on port 3123', status: 'running' }),
    ...bash('bg-tests', 21, 'gallery-tests', 'pnpm test calendar', 'Run the calendar tests'),
    lifecycle('bg-tests-start', 21, { taskId: 'tests', taskType: 'process', toolUseId: 'gallery-tests', description: 'Run the calendar tests', status: 'running' }),
    ...bash('bg-lint', 21, 'gallery-lint', 'pnpm lint src/calendar', 'Lint the calendar module'),
    lifecycle('bg-lint-start', 21, { taskId: 'lint', taskType: 'process', toolUseId: 'gallery-lint', description: 'Lint the calendar module', status: 'running' }),
    at(20, 'tool_call', { id: 'bg-review', toolName: 'Agent', externalToolCallId: 'gallery-review', toolInput: { description: 'Review the calendar diff', prompt: 'Review the diff for date handling mistakes.', run_in_background: true } }),
    at(20, 'tool_result', { id: 'bg-review-result', role: 'tool', externalToolCallId: 'gallery-review', content: 'Async agent launched successfully.' }),
    lifecycle('bg-review-start', 20, { taskId: 'review', taskType: 'subagent', toolUseId: 'gallery-review', description: 'Review the calendar diff', status: 'running' }),
    at(19, 'agent', { id: 'bg-review-note', content: 'Reading the date helpers first.', externalParentToolCallId: 'gallery-review' }),
    at(19, 'tool_call', { id: 'bg-review-read', toolName: 'Read', toolInput: { file_path: 'src/calendar/dates.ts' }, externalToolCallId: 'gallery-review-read', externalParentToolCallId: 'gallery-review' }),
    at(19, 'tool_result', { id: 'bg-review-read-result', role: 'tool', content: 'export function weekStart(date: Date) {', externalToolCallId: 'gallery-review-read', externalParentToolCallId: 'gallery-review' }),
    at(19, 'tool_call', { id: 'bg-review-grep', toolName: 'Grep', toolInput: { pattern: 'weekStart\\(', path: 'src' }, externalToolCallId: 'gallery-review-grep', externalParentToolCallId: 'gallery-review' }),
    at(19, 'tool_result', { id: 'bg-review-grep-result', role: 'tool', content: 'src/calendar/week.ts\nsrc/calendar/dates.ts\nsrc/calendar/dates.test.ts', externalToolCallId: 'gallery-review-grep', externalParentToolCallId: 'gallery-review' }),
    at(18, 'agent', { id: 'bg-review-note-2', content: 'weekStart is called from three places. The week view passes a local date, so the fix has to keep the time zone. Checking the tests cover that.', externalParentToolCallId: 'gallery-review' }),
    at(18, 'tool_call', { id: 'bg-review-read-2', toolName: 'Read', toolInput: { file_path: 'src/calendar/dates.test.ts' }, externalToolCallId: 'gallery-review-read-2', externalParentToolCallId: 'gallery-review' }),
    at(18, 'tool_result', { id: 'bg-review-read-2-result', role: 'tool', content: 'describe(\'weekStart\', () => {', externalToolCallId: 'gallery-review-read-2', externalParentToolCallId: 'gallery-review' }),
    lifecycle('bg-lint-done', 18, { taskId: 'lint', taskType: 'process', toolUseId: 'gallery-lint', description: 'Lint the calendar module', status: 'failed', summary: 'Two problems in dates.ts.' }, true),
    lifecycle('bg-tests-done', 17, { taskId: 'tests', taskType: 'process', toolUseId: 'gallery-tests', description: 'Run the calendar tests', status: 'completed', summary: 'All 48 tests passed.' }, true),
    at(16, 'agent', { id: 'bg-update', content: 'The tests pass. Lint found two problems in dates.ts, so I fixed them. The review is still going, and I will report back when it finishes.' }),
  ];
}
