import { Card } from '@/components/system/card';


import { Field } from '@/components/system/field';
import { ChipButton } from '@/components/system/chip-button';
import { Button } from '@/components/system/button';
/** Bundled independently for the opaque gallery iframe. Never imported by the app shell. */
import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { Tip, TipProvider } from '@/components/ui/tip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { CoordinationControls } from '@/components/chat-ui/coordination/controls';
import { ChatMenu } from '@/components/chat-ui/chat-menu';
import { CoordinationApproval } from '@/components/chat-ui/coordination/approval-card';
import { EmailComposer } from '@/components/chat-ui/email/email-composer';
import { PendingInputArea } from '@/components/chat-ui/pending-input-area';
import { IntegrationApprovalCard } from '@/components/chat-ui/approvals/integration-approval-card';
import { BrowserRequestCard } from '@/components/chat-ui/approvals/browser-request-card';
import { useWorkbenchViewRequests } from '@/components/executions/workbench/view-request';
import { ConnectionRequestCard } from '@/components/chat-ui/approvals/connection-request-card';
import { MessageEntityChip, TeamRecordChip } from '@/components/chat-ui/references/message-entity-chip';
import { SourceChip, SourceMetadataProvider } from '@/components/chat-ui/references/source-chip';
import { parseSourceMarkers } from '@/lib/chat-sources/reference';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { ArtifactList, type ArtifactListItem } from '@/components/chat-ui/artifacts/artifact-list';
import { ArtifactPreviewProvider, useBesidePreview, useBesideRegion } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { PREVIEW_HOST_ATTRIBUTE } from '@/components/chat-ui/artifacts/artifact-preview-store';
import { BesideFileTab, BesideFileView } from '@/components/chat-ui/artifacts/artifact-beside';
import { HtmlPreviewLink } from '@/components/chat-ui/artifacts/html-preview-link';
import { EntityEditChip } from '@/components/chat-ui/edits/entity-edit-chip';
import { ResultRenderer } from '@/components/chat-ui/handoffs/result-renderer';
import { ExecutionEvent } from '@/components/chat-ui/activity/execution-event';
import { PlanBox } from '@/components/chat-ui/activity/plan-box';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import { ForkContext, type ForkControls } from '@/components/chat-ui/forks/fork-actions';
import { FORK_CHAT_ID } from './turn-changes-home';
import { ForkOrigin } from '@/components/chat-ui/forks/fork-origin';
import { useSessionEvents } from '@/hooks/use-execution';
import { useForkChat } from '@/hooks/use-fork-chat';
import { ChatTranscript } from '@/components/chat-ui/chat-transcript';
import { ChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { MessagePullLinks } from '@/components/chat-ui/references/message-pull-links';
import { ChatComposer } from '@/components/chat-ui/chat-composer';
import { ChatAddMenu } from '@/components/chat-ui/add-menu/chat-add-menu';
import { ComposerAddMenu } from '@/components/chat-ui/add-menu/composer-add-menu';
import { ComposerMentionRows } from '@/components/chat-ui/add-menu/composer-mention-rows';
import { ConfirmProvider } from '@/components/system/confirm-dialog';
import { WorkContext, type WorkActivity, type WorkNavigation } from '@/contexts/work-context';
import { focusModelPickerOnOpen, ModelChipLabel } from '@/components/chat-ui/model-picker/model-chip';
import { ModelPicker } from '@/components/chat-ui/model-picker/model-picker';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { ChatInputEditor, type ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import { textToDocJSON } from '@/components/chat/editor/history-recall';
import { MessageQueueStrip, queuedMessagePreview, type QueueStripMessage, type UpNextSchedule } from '@/components/chat-ui/queue/message-queue-strip';
import { describeRepeat, type SendLaterChoice } from '@/components/chat-ui/queue/send-later-repeat';
import { LimitLine } from '@/components/chat-ui/activity/limit-line';
import { ComposerSendControl } from '@/components/executions/composer-send-control';
import { useMessageQueue, useRescheduleQueued, type QueuedMessage } from '@/hooks/use-message-queue';
import { whenSentence } from '@/components/chat-ui/queue/send-later-time';
import { GALLERY_LIMIT_EVENT_ID } from './runtime';
import { StartedChatsList } from '@/components/chat-ui/coordination/started-chats-list';
import type { StartedChatRow } from '@/lib/db/coordination-queries';
import { limitPlaceholder, PERSISTENT_PLACEHOLDER, queuePlaceholder } from '@/components/executions/composer-send-route';
import { WaitingState } from '@/components/executions/waiting-state';
import { GoalStrip } from '@/components/chat-ui/goal/goal-strip';
import { MobileStatusShelf } from '@/components/chat-ui/mobile-status-shelf';
import { editGoalMessage, goalActiveMs, type ChatGoal } from '@/lib/goals/goal';
import { MCP_FORM_EVENT, MCP_FORM_RESPONSE_EVENT } from '@/lib/mcp-apps/form-events';
import { toChatEventDTO } from '@/lib/api/dto/chat-event';
import { AgentResponse } from '@/components/chat-ui/messages/agent-response';
import { ConnectedView } from '@/components/mcp-apps/view';
import { ConnectedCompanion } from '@/components/mcp-apps/companion';
import { AppContextStrip, type AppContextGroupView } from '@/components/chat-ui/references/app-context-strip';
import { AppPromptDialog } from '@/components/chat-ui/app-prompts/app-prompt-dialog';
import { appPromptCommand } from '@/hooks/use-app-prompts';
import type { ChatAppPrompt } from '@/lib/integrations/app-prompts';
import { ModelPickerPreview } from './model-picker-preview';
import { galleryExample, type ChatUiExampleId } from './catalog';

declare const __GALLERY_EXAMPLE__: ChatUiExampleId;
import { CHAT_ID, DRAFT_ID, event, HANDOFF_EARLIER_ID, returnedReview, IMAGE_URL, mentionExample, NOW, PDF_PAGES, RECORD_ID, SCREENSHOTS, chatMessageExample, isReturnedAnswerState, planState } from './fixtures';
import { fixtureConfig as config, fixtureQueryClient as client, fixtureRuntime as runtime } from './fixture-client';

document.documentElement.classList.toggle('dark', config.theme === 'dark');
document.documentElement.dataset.theme = config.theme;

// Native components expect browser storage. Give this opaque document its
// own disposable maps, with no connection to the viewer's real storage.
for (const name of ['localStorage', 'sessionStorage']) {
  const values = new Map<string, string>();
  Object.defineProperty(window, name, { configurable: true, value: { get length() { return values.size; }, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, String(value)); }, removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear(), key: (index: number) => [...values.keys()][index] ?? null } });
}

// No fallback to the browser's real fetch. tRPC uses the memory link, and
// attachment previews can only read this explicitly named fictional file.
window.fetch = async input => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
  if (url.pathname === '/api/attachments/gallery-agenda.txt') return new Response('Friday review\n\n1. Look at the new dashboard\n2. Decide what ships next\n3. Assign the follow-ups', { headers: { 'content-type': 'text/plain' } });
  // The PDF's thumbnail and pages, as the Home draws them. A sandboxed page
  // can't host the browser's PDF viewer, so the preview shows these pages.
  const pdfPage = url.pathname === '/api/attachments/gallery-report.pdf' ? (url.searchParams.get('thumbnail') === '1' ? 1 : Number(url.searchParams.get('page'))) : 0;
  if (PDF_PAGES[pdfPage - 1]) return new Response(PDF_PAGES[pdfPage - 1], { headers: { 'content-type': 'image/svg+xml', 'x-pdf-pages': String(PDF_PAGES.length) } });
  const screenshot = SCREENSHOTS[url.pathname.replace('/api/attachments/', '')];
  if (screenshot) return new Response(screenshot, { headers: { 'content-type': 'image/svg+xml' } });
  throw new Error(`The gallery blocked a network request to ${url.pathname}`);
};
document.addEventListener('click', event => {
  const anchor = (event.target as Element).closest?.('a');
  if (anchor && !anchor.getAttribute('href')?.startsWith('#')) event.preventDefault();
}, true);

runtime.subscribe(() => { void client.invalidateQueries({ refetchType: 'active' }); });

const TEAM_RECORD_STATES = [
  { state: 'found', teamName: 'Acme', title: 'Fix the login loop', status: 'todo' },
  { state: 'found', teamName: 'Acme', title: 'Ship the invite page', status: 'done' },
  { state: 'found', teamName: 'Acme', title: 'Old pricing work', status: 'archived' },
  { state: 'unreachable', teamName: 'Acme', title: null, status: null },
  { state: 'outdated', teamName: 'Acme', title: null, status: null },
  { state: 'no_access', teamName: 'Acme', title: null, status: null },
  { state: 'gone', teamName: 'Acme', title: null, status: null },
  { state: 'unknown_home', teamName: null, title: null, status: null },
] as const;

function BrowserRequest() {
  useWorkbenchViewRequests(CHAT_ID, runtime.browserOpened);
  return <BrowserRequestCard event={runtime.events[0]} sessionId={CHAT_ID} />;
}

function References() {
  const [opened, setOpened] = useState<string | null>(null);
  const lookup = { tasksById: new Map(config.state === 'missing' ? [] : [[RECORD_ID, { id: RECORD_ID, title: 'Prepare the Friday review', status: 'todo' }]]), notesById: new Map([[RECORD_ID, { id: RECORD_ID, title: 'Project review notes' }]]), agentsById: new Map(config.state === 'missing' ? [] : [[RECORD_ID, { id: RECORD_ID, name: 'Research', emoji: '🔎', attachments: [], areaId: null, purpose: 'Finds and summarizes sources for the review.', status: 'active' as const }]]), scratchpad: 'Alex prefers a short video call.\n\nKeep the agenda focused on decisions.' };
  return <div className="space-y-5 text-sm leading-8">
    <p>The next step is <MessageEntityChip marker={{ kind: 'task', id: RECORD_ID }} lookup={lookup} onOpen={() => setOpened('Prepare the Friday review')} />.</p>
    <p>I kept the context in <MessageEntityChip marker={{ kind: 'note', id: RECORD_ID }} lookup={lookup} onOpen={() => setOpened('Project review notes')} />.</p>
    <p>I asked <MessageEntityChip marker={{ kind: 'agent', id: RECORD_ID }} lookup={lookup} /> for the sources.</p>
    <p><MessageEntityChip marker={{ kind: 'scratchpad' }} lookup={lookup} onOpen={() => setOpened('Scratchpad')} /></p>
    <section aria-label="Records in a connected team" className="border-t border-border pt-4"><p className="text-xs text-muted-foreground">In a connected team</p>
      <p>{TEAM_RECORD_STATES.map(view => <TeamRecordChip key={view.state + (view.status ?? '')} kind="task" id={RECORD_ID} view={{ homeId: 'example-team', localId: null, ...view }} />)}</p>
    </section>
    <Dialog open={!!opened} onOpenChange={open => { if (!open) setOpened(null); }}><DialogContent><DialogHeader><DialogTitle>{opened}</DialogTitle></DialogHeader><p className="whitespace-pre-wrap text-sm text-muted-foreground">{opened === 'Scratchpad' ? lookup.scratchpad : 'This is a fictional record. In your chat, this reference opens the corresponding task or note.'}</p></DialogContent></Dialog>
  </div>;
}

/** The composer's chips (removable, in the page's colors) and the same message once sent, through the real transcript. */
function Mentions() {
  const { message, sources } = mentionExample(config.state);
  const [removed, setRemoved] = useState<string[]>([]);
  const segments = parseSourceMarkers(message);
  return <div className="space-y-6 text-sm">
    <section aria-label="Composer"><p className="mb-2 text-xs text-muted-foreground">In the composer</p>
      <div className="rounded-2xl border border-border bg-background px-4 py-3 text-[12.5px] leading-7">
        <SourceMetadataProvider chatId={CHAT_ID} refs={sources.map(source => source.sourceRef)}>
          {segments.map((segment, index) => segment.type === 'text' ? <span key={index}>{segment.text}</span>
            : removed.includes(segment.encoded) ? null : <SourceChip key={index} sourceRef={segment.encoded} onRemove={() => setRemoved(current => [...current, segment.encoded])} />)}
        </SourceMetadataProvider>
      </div>
    </section>
    <section aria-label="Sent message"><p className="mb-2 text-xs text-muted-foreground">Once sent</p>
      <ExecutionEvent event={event('user', { id: 'mention-message', role: 'user', content: message })} sessionId={CHAT_ID} />
    </section>
  </div>;
}

function SharedConversation() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [model, setModel] = useState('example-balanced');
  const [favoriteModels, setFavoriteModels] = useState<string[]>([]);
  const [events, setEvents] = useState(() => [
    event('user', { id: 'shared-maya', role: 'user', authorMemberId: 'maya', content: 'What is ready for the Friday review?' }),
    event('tool_call', { id: 'shared-read', toolName: 'mcp__ri_team__list_tasks', toolInput: { status: 'todo', limit: 20 } }),
    event('agent', { id: 'shared-answer', content: 'The dashboard is ready. The release note still needs a reviewer.' }),
    event('user', { id: 'shared-sam', role: 'user', authorMemberId: 'sam', content: 'I can review the release note.' }),
    event('agent', { id: 'shared-finish', content: 'I recorded that next step on the shared task.' }),
  ].map(toChatEventDTO));
  const off = config.state === 'off';
  const models = [{ id: 'example-balanced', label: 'Balanced example' }, { id: 'example-fast', label: 'Fast example' }];
  const send = () => {
    const text = editor.current?.getMarkerOutput().text.trim();
    if (!text || off) return;
    setEvents(current => [...current, toChatEventDTO(event('user', { id: `shared-maya-${current.length}`, role: 'user', authorMemberId: 'maya', content: text }))]);
    editor.current?.clear();
  };
  return <ChatCapabilities.Provider value={{ deliveryReceipts: false }}>
    <div className="flex h-[460px] flex-col rounded-xl border border-border">
      <p className="border-b px-4 py-2 text-xs text-muted-foreground">Everyone in Acme can read this chat.{config.state === 'off' ? ' AI is off. Saved history remains readable.' : ''}</p>
      <ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={false} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} eventHeader={item => item.source === 'user' ? <p className="mb-1 text-xs font-semibold">{item.id.startsWith('shared-maya') ? 'Maya' : 'Sam'}</p> : null} />
      <ChatComposer disabled={off} status={off ? 'AI is off. Saved history stays readable.' : 'This example saves messages only in this preview.'}>
        <ChatInputEditor ref={editor} ariaLabel="Example shared message" placeholder="Write an example message" disabled={off} attachmentsEnabled={false} onContentChange={setHasContent} onSubmit={send} />
        <div className="flex items-center gap-2 px-1.5 pb-1.5">
          <Popover open={modelMenuOpen} onOpenChange={setModelMenuOpen}>
            <PopoverTrigger asChild><Tip label="Choose an example model"><Button
              type="button"
              disabled={off}
              aria-label={`Model and settings: ${models.find(option => option.id === model)!.label}`}
              variant="secondary"
              size="xs"
              className="inline-flex items-center gap-1.5"
            ><HarnessMark id="claude" /><ModelChipLabel model={models.find(option => option.id === model)!.label} /></Button></Tip></PopoverTrigger>
            <PopoverContent padding="none" className="w-[min(640px,calc(100vw-1rem))] overflow-hidden" align="start" onOpenAutoFocus={focusModelPickerOnOpen}>
              <ModelPicker providers={['claude']} onClose={() => setModelMenuOpen(false)}
                rows={models.map(option => ({ harness: 'claude', model: option, listed: true, usedAt: null, current: option.id === model, disabled: off }))}
                favorites={favoriteModels.map(modelId => ({ harness: 'claude', modelId }))}
                onFavorite={(row, favorite) => setFavoriteModels(current => favorite ? [...current, row.model.id] : current.filter(id => id !== row.model.id))}
                selection={{ harness: 'claude', label: models.find(option => option.id === model)!.label, efforts: [], effort: null }}
                onPick={row => { setModel(row.model.id); setModelMenuOpen(false); return false; }} onEffort={() => false} />
            </PopoverContent>
          </Popover>
          <Button
            type="button"
            onClick={send}
            disabled={off || !hasContent}
            variant="primary"
            size="xs"
            className="ml-auto"
          >Send example</Button>
        </div>
      </ChatComposer>
    </div>
  </ChatCapabilities.Provider>;
}

/** A composer with two apps' context, removable, and a message an app sent, through the real transcript. */
function AppContext() {
  const [groups, setGroups] = useState<AppContextGroupView[]>([
    { viewId: 'parts', app: 'Parts Library', items: [
      { kind: 'text', title: 'M6 hex bolt', text: 'Selected: M6 hex bolt, zinc plated, 30 mm' },
      { kind: 'link', title: 'M6 washer', uri: 'parts://library/washer' },
    ] },
    { viewId: 'board', app: 'Planning Board', items: [{ kind: 'text', text: 'Column: This week, 4 cards' }] },
  ]);
  return <Card as="section" padding="none" aria-label="Composer" >
    <AppContextStrip groups={groups} onRemove={viewId => setGroups(current => current.filter(group => group.viewId !== viewId))} />
    <p className="px-3 pb-3 pt-2 text-[13px] text-muted-foreground">Ask about the selected part</p>
  </Card>;
}

function ServerForm() {
  const closed = config.state !== 'open';
  const events = [toChatEventDTO(event('system', { id: DRAFT_ID, role: 'system', content: MCP_FORM_EVENT }))];
  if (closed) events.push(toChatEventDTO(event('system', { id: 'form-outcome', role: 'system', content: MCP_FORM_RESPONSE_EVENT, raw: { app: 'Review Board', outcome: config.state } })));
  return <div className="flex h-[520px] flex-col rounded-xl border border-border"><ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={false} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} /></div>;
}

function FileChips() {
  return <div className="space-y-5 text-sm"><p>Here are the review materials:</p><MessageFileChip attachment={{ fileName: 'gallery-agenda.txt', originalName: 'friday-agenda.txt', mimeType: 'text/plain', size: 99, uploadedAt: NOW }} variant="block" /><MessageFileChip attachment={{ fileName: 'gallery-image.svg', originalName: 'a-little-room-to-think.svg', mimeType: 'image/svg+xml', size: 720, uploadedAt: NOW }} fileUrl={() => IMAGE_URL} variant="block" /><MessageFileChip attachment={{ fileName: 'gallery-report.pdf', originalName: 'friday-review.pdf', mimeType: 'application/pdf', size: 48210, uploadedAt: NOW }} variant="block" /></div>;
}

/** A person's messages with pictures: names stay in the words, thumbnails along the bottom. */
function SentFiles() {
  const shot = (fileName: string, originalName: string) => ({ fileName, originalName, mimeType: 'image/png', size: 48210, uploadedAt: NOW });
  const menu = shot('gallery-shot-menu.png', 'Screenshot of the menu.png');
  const rail = shot('gallery-shot-rail.png', 'Screenshot of the rail.png');
  const report = { fileName: 'gallery-report.pdf', originalName: 'friday-review.pdf', mimeType: 'application/pdf', size: 48210, uploadedAt: NOW };
  const events = [
    event('user', { id: 'sent-between', role: 'user', content: `These rows feel tight and the hover doesn't fill them [[file:${menu.fileName}]] These too? Or maybe they have a little more [[file:${rail.fileName}]]`, attachments: [menu, rail] }),
    event('agent', { id: 'sent-reply', content: 'I gave both the same row height, so the hover fills each row.' }),
    event('user', { id: 'sent-end', role: 'user', content: `Here is the review for Friday\n\n[[file:${report.fileName}]]`, attachments: [report] }),
  ].map(toChatEventDTO);
  return <div className="flex h-[560px] flex-col rounded-xl border border-border"><ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={false} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} /></div>;
}

/**
 * Coming back to a chat: the New line sits above what came after the last
 * read. The person's own message stays above it, and the folded steps that
 * started the new part sit under it.
 */
function NewMessagesExample() {
  const at = (minutes: number) => new Date(Date.parse(NOW) - (60 - minutes) * 60_000).toISOString();
  const events = [
    event('user', { id: 'new-ask', role: 'user', createdAt: at(0), content: 'Move the Friday review to the afternoon and tell the team.' }),
    event('agent', { id: 'new-first', createdAt: at(1), content: 'Moved it to 2 pm. Drafting a note to the team next.' }),
    event('user', { id: 'new-follow', role: 'user', createdAt: at(5), content: 'Check everyone can make 2 pm before it goes out.' }),
    event('tool_call', { id: 'new-call', createdAt: at(6), toolName: 'Bash', toolInput: { command: 'ri calendar free --day friday' }, externalToolCallId: 'new-tool' }),
    event('tool_result', { id: 'new-result', createdAt: at(7), content: 'Two of five are busy at 2 pm. Everyone is free at 3 pm.', externalToolCallId: 'new-tool' }),
    event('agent', { id: 'new-reply', createdAt: at(8), content: 'Two people are busy at 2 pm, so I moved the review to 3 pm, when everyone is free. The note to the team says 3 pm and is ready to send.' }),
  ].map(toChatEventDTO);
  // Read right after the first reply. Sending the follow-up didn't read it again, since it was already read.
  const since = config.state === 'read' ? null : at(2);
  return <div className="flex h-[560px] flex-col rounded-xl border border-border"><ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={false} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} newSince={since} /></div>;
}

/** A chat with a panel beside it, as Home's second panel or an execution's tools: its files open there as a tab. */
function FilesBeside({ children }: { children?: ReactNode } = {}) {
  const host = 'gallery';
  const [fileShown, setFileShown] = useState(false);
  const file = useBesidePreview(host);
  const shown = fileShown && !!file;
  useBesideRegion(host, { available: true, side: 'right', showing: shown, show: () => setFileShown(true) });
  return (
    <div className="flex h-[580px] overflow-hidden rounded-lg border border-border">
      <div
        {...{ [PREVIEW_HOST_ATTRIBUTE]: host }}
        role="log"
        aria-label="Chat"
        className="min-w-0 flex-1 overflow-y-auto p-4"
      >
        {children ?? <FileChips />}
      </div>
      <aside aria-label="Beside the chat" className="flex w-[55%] min-w-0 flex-col border-l border-border">
        <div className="flex h-9 shrink-0 items-stretch border-b border-border">
          <ChipButton
            variant="ghost"
            className="self-center"
            pressed={!shown}
            onClick={() => setFileShown(false)}
          >
            Deck
          </ChipButton>
          <BesideFileTab
            host={host}
            active={shown}
            onSelect={() => setFileShown(true)}
            className={`border-b-2 px-3 text-[11px] font-medium ${shown ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          />
        </div>
        <div className="relative min-h-0 flex-1">
          <div inert={shown} className="space-y-2 p-4 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">Today</p>
            <p>Prepare the Friday review</p>
            <p>Reply to Alex about the agenda</p>
          </div>
          {file && (
            <div
              inert={!shown}
              className={`absolute inset-0 ${shown ? '' : 'pointer-events-none opacity-0'}`}
            >
              <BesideFileView host={host} />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

/** Where a chat link or Archive chat would go in the app. The example stays on the receiving chat. */
const GALLERY_NAVIGATION: WorkNavigation = { openAgent() {}, openExecution() {}, openTask() {}, openNote() {}, goHome() {} };

function ChatMessages() {
  const { received, sent } = chatMessageExample(config.state);
  const activity: WorkActivity = { activeSessionId: received.sessionId, activeExecutionId: null, streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(), setActiveExecutionId() {}, setSessionStreaming() {} };
  return <WorkContext navigation={GALLERY_NAVIGATION} activity={activity}><div className="space-y-7">
    <section aria-label="Receiving chat" className="space-y-3">
      <p className="text-xs text-muted-foreground">In the receiving chat</p>
      <ExecutionEvent event={received} />
      <p className="text-[12.5px] leading-relaxed">{isReturnedAnswerState(config.state) ? 'I’ll include these findings in the handoff.' : 'I’ll check the boundary cases and report back with the results.'}</p>
    </section>
    <section aria-label="Sending chat" className="space-y-3">
      <p className="text-xs text-muted-foreground">In the sending chat</p>
      <p className="text-[12.5px] leading-relaxed">{isReturnedAnswerState(config.state) ? 'The review is complete. I’m sending the findings back.' : 'I’m asking the date handling chat to review this before the handoff.'}</p>
      <ExecutionEvent event={sent} />
    </section>
  </div></WorkContext>;
}

function TextFiles() {
  const links = <AgentResponse sessionId={CHAT_ID} text={config.state === 'errors'
    ? 'Open [the missing file](missing.md), [a large file](large.md), or [a binary file](binary.txt).'
    : 'Read [the review document](friday-review.md) or inspect [the example source](example.ts).'} />;
  return config.state === 'beside' ? <FilesBeside>{links}</FilesBeside> : <section role="log" aria-label="Chat">{links}</section>;
}

function RichFiles() {
  const text = config.state === 'media' ? 'Play [the demo](demo.webm), listen to [the voice memo](memo.wav), or try [an unsupported clip](broken.mov).'
    : config.state === 'office' ? 'Read [the document](review.docx) or [the slide content](review.pptx).'
      : config.state === 'archives' ? 'Inspect [the ZIP archive](files.zip) or [the TAR archive](files.tgz).'
        : config.state === 'fallback' ? 'Open [the generated file](output.bin).'
          : 'Browse [the workbook](budget.xlsx) or [the CSV](data.csv).';
  const links = <AgentResponse sessionId={CHAT_ID} text={text} />;
  return config.state === 'beside' ? <FilesBeside>{links}</FilesBeside> : <section role="log" aria-label="Chat">{links}</section>;
}

function ArtifactCollection() {
  const [query, setQuery] = useState('');
  const items: ArtifactListItem[] = config.state === 'empty' ? [] : ['budget.xlsx', 'review.docx', 'files.zip'].map((name, index) => ({
    key: name, name, source: { kind: 'session', sessionId: CHAT_ID, path: name }, mimeType: null,
    sessionId: CHAT_ID, eventId: `artifact-${index}`, createdAt: NOW, chatLabel: index ? 'Prepare the handoff' : 'Research the options',
  }));
  return <div className="rounded-lg border border-border p-2">
    <label className="mb-2 block px-3 text-xs text-muted-foreground">Files from every chat<Field
      aria-label="Filter artifacts"
      placeholder="Filter by filename, path or chat"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      className="mt-2 block w-full"
    /></label>
    <ArtifactList items={items} query={query} />
  </div>;
}

/**
 * A finished turn as a person meets it: the agent's short answer, its handoff
 * under it, and the message box a step's "Didn't work" writes into.
 */
function Handoffs() {
  if (config.state === 'page') return <ResultRenderer resultId={RECORD_ID} exact />;
  // The final message stands on its own, so the card folds its summary into the details.
  const answer = config.state === 'findings'
    ? 'Hold today\'s release for one bug. A coupon applied at checkout still charges the full price, so a member using FRIDAY10 pays $20 instead of $18. The other eleven changes are ready to ship. I\'ll fix the coupon price once you say go.'
    : config.state === 'decision'
      ? 'Tasks can now repeat weekly. Set Repeat to Weekly and the next date appears under the due date, and marking a task done makes next week\'s copy right away. Before I merge, one choice: merge now, or check it on the Windows app first. I recommend merging now.'
      : 'Tasks can now repeat weekly. Set Repeat to Weekly and the next date appears under the due date, and marking a task done makes next week\'s copy right away. All the task tests pass, and it\'s ready to merge.';
  const placement = { replaced: false, actionable: true, summarized: true, answerLength: answer.length };
  const asked = config.state === 'returned' || config.state === 'review-failed';
  return <div className="space-y-4">
    {config.state === 'replaced' && <ResultRenderer resultId={HANDOFF_EARLIER_ID} placement={{ ...placement, replaced: true }} sessionId={CHAT_ID} />}
    <ExecutionEvent event={event('agent', { content: answer })} sessionId={CHAT_ID} />
    <ResultRenderer resultId={RECORD_ID} placement={{ ...placement, actionable: !asked }} sessionId={CHAT_ID} />
    {asked && <>
      <ExecutionEvent event={event('user', { id: 'gallery-review-ask', role: 'user', content: 'Have another agent review this first.' })} sessionId={CHAT_ID} />
      <ExecutionEvent event={event('agent', { id: 'gallery-review-started', content: 'The review is running. I\'ll tell you what it finds.' })} sessionId={CHAT_ID} />
      <ExecutionEvent event={returnedReview(config.state === 'review-failed')} sessionId={CHAT_ID} />
      <ExecutionEvent event={event('agent', { id: 'gallery-review-answer', content: config.state === 'review-failed'
        ? 'Ri restarted while the review was running, so nobody has checked this yet. I\'ve asked for the review again.'
        : 'The review found two real problems, and I agree with both. A task due on the 31st skips the months that don\'t have one, and the new menu has no label for a screen reader. Each is a small fix. Shall I make them before I merge?' })} sessionId={CHAT_ID} />
    </>}
    <HandoffComposer />
  </div>;
}

function PullExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const mentions = ['Keep the selected day', 'Restore scroll position', 'Preserve focus'].map((title, i) => ({
    chatRepo: 'example/calendar', number: i + 7, title, state: 'OPEN' as const, isDraft: i === 1, headRefName: 'fix-' + i,
    baseRefName: 'main', url: 'https://github.com/example/calendar/pull/' + (i + 7), updatedAt: NOW,
  }));
  const [message, setMessage] = useState('Compare ' + mentions[0].url + ' with ' + mentions[1].url);
  const send = () => {
    const text = editor.current?.getMarkerOutput().text.trim();
    if (!text) return;
    setMessage(text);
    editor.current?.clear();
  };
  const [opened, setOpened] = useState('');
  return <div onClick={event => {
    const link = event.target instanceof Element && event.target.closest('a');
    if (link) { event.preventDefault(); setOpened(mentions.find(m => m.url === link.href)?.title ?? ''); }
  }}>
    {opened && <p className="mb-3 text-sm">{opened}</p>}
    <div className="mb-4"><MessagePullLinks text={message} /></div>
    <ChatComposer>
      <ChatInputEditor ref={editor} prs={mentions} ariaLabel="Example message" placeholder="Type @ to pick a pull request" attachmentsEnabled={false} onSubmit={send} />
      <div className="flex justify-end px-2 pb-2"><Button type="button" onClick={send} variant="primary" size="xs">Send example</Button></div>
    </ChatComposer>
  </div>;
}

function HandoffComposer() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const send = () => {
    const content = editor.current?.getMarkerOutput().text.trim();
    if (!content) return;
    void runtime.invoke('sessions.messagesPost', { body: { content } });
    editor.current?.clear();
  };
  return <ChatComposer>
    <ChatInputEditor ref={editor} ariaLabel="Example message" placeholder="Message your agent" attachmentsEnabled={false} onContentChange={setHasContent} onSubmit={send} />
    <div className="flex justify-end px-2 pb-2"><Button type="button" onClick={send} disabled={!hasContent} variant="primary" size="xs">Send example</Button></div>
  </ChatComposer>;
}

/** Keep status in the real composer card, so the preview covers its placement. */
function CoordinationComposer() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const send = () => {
    const content = editor.current?.getMarkerOutput().text.trim();
    if (!content) return;
    void runtime.invoke('sessions.messagesPost', { body: { content } });
    editor.current?.clear();
  };
  return <ChatComposer hint="⇧⇥ to cycle modes">
    <CoordinationControls sessionId={CHAT_ID} />
    <ChatInputEditor ref={editor} ariaLabel="Example message" placeholder="Message your agent" attachmentsEnabled={false} onContentChange={setHasContent} onSubmit={send} />
    <div className="flex justify-end px-2 pb-2"><Button
      type="button"
      onClick={send}
      disabled={!hasContent}
      variant="primary"
      size="xs"
    >Send example</Button></div>
  </ChatComposer>;
}

/** The chats one chat started, beside it: each state, archiving, and Archive finished. */
function startedRow(id: string, label: string, agent: { name: string; emoji: string }, over: Partial<StartedChatRow>): StartedChatRow {
  return {
    requestId: `gallery-request-${id}`, requestStatus: 'completed', outcome: null, sessionId: `gallery-started-${id}`, label, executionId: `gallery-execution-${id}`, executionLabel: label,
    status: 'active', pinnedAt: null, workspaceId: `gallery-${agent.name}`, workspaceName: agent.name, workspaceEmoji: agent.emoji, workspaceAttachments: null, workspaceAreaId: null,
    startedAt: NOW, lastActivityAt: NOW, lastOutcomeEventAt: NOW, lastViewedAt: NOW, unreadMarkerAt: null, turnStatus: null, answerReturnedAt: NOW, personWrote: false, otherChats: 0, ...over,
  };
}
const STARTED_ROAST = { name: 'Roast lab', emoji: '🔥' };
const STARTED_SHOP = { name: 'Tidewater shop', emoji: '☕' };
const STARTED_HOUSE = { name: 'Household', emoji: '🗂️' };
const statusLine = (line: string, needsYou = false) => ({ line, needsYou, effort: needsYou ? 'quick' as const : null, unblocks: null, at: NOW });
function startedRows(): StartedChatRow[] {
  if (config.state === 'empty') return [];
  if (config.state === 'finished') return [
    startedRow('rates', 'Check last year’s skip rates', STARTED_ROAST, { turnStatus: statusLine('12 months of skips, by month') }),
    startedRow('sheet', 'Update the wholesale price sheet', STARTED_SHOP, { turnStatus: statusLine('Updated 14 prices') }),
    startedRow('billing', 'Compare billing providers', STARTED_HOUSE, { requestStatus: 'failed', outcome: 'The worktree couldn’t be created.' }),
  ];
  return [
    startedRow('spike', 'Check last spring’s order spike', STARTED_ROAST, { requestStatus: 'working', answerReturnedAt: null, turnStatus: statusLine('Approve reading the orders export', true) }),
    startedRow('email', 'Draft the skip email', STARTED_SHOP, { requestStatus: 'working', answerReturnedAt: null, turnStatus: statusLine('Second draft, tightening the subject line') }),
    startedRow('rates', 'Check last year’s skip rates', STARTED_ROAST, { turnStatus: statusLine('12 months of skips, by month') }),
    startedRow('billing', 'Compare billing providers', STARTED_HOUSE, { requestStatus: 'failed', outcome: 'The worktree couldn’t be created.' }),
    startedRow('discount', 'Price the skip discount', STARTED_SHOP, { personWrote: true, answerReturnedAt: null, lastViewedAt: '2026-10-19T13:00:00.000Z', turnStatus: statusLine('Wrote up the middle option') }),
    startedRow('faq', 'Draft the wholesale FAQ', STARTED_SHOP, { status: 'archived' }),
  ];
}
function StartedChatsExample() {
  const [rows, setRows] = useState(startedRows);
  const [status, setStatus] = useState('This example saves nothing.');
  const live = { pending: new Set(['gallery-started-spike']), streaming: new Set(['gallery-started-email']) };
  const archive = (ids: string[], said: string) => {
    setRows((list) => list.map((row) => (ids.includes(row.sessionId) ? { ...row, status: 'archived' as const } : row)));
    setStatus(said);
  };
  return <div className="flex h-[520px] flex-col overflow-hidden rounded-lg border border-border bg-background">
    <StartedChatsList
      rows={rows}
      live={live}
      starter="This chat"
      onOpen={(row) => setStatus(`Opening ${row.label} is off in the example.`)}
      onArchive={(row) => archive([row.sessionId], `Archived ${row.label} in the example.`)}
      onArchiveFinished={() => {
        const finished = rows.filter((row) => row.status === 'active' && !row.personWrote && row.requestStatus !== 'working' && !live.pending.has(row.sessionId));
        archive(finished.map((row) => row.sessionId), `Archived ${finished.length} finished in the example.`);
      }}
    />
    <p role="status" className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{status}</p>
  </div>;
}

/** The real + beside the real editor, so Mention and Skills open their real menus. */
/** Two messages written while the example chat works, one with a file. */
function QueueExample() {
  if (config.state === 'scheduled') return <SentLaterExample />;
  if (config.state === 'limit') return <LimitExample />;
  if (config.state === 'persistent') return <PersistentExample />;
  return <WorkingQueueExample />;
}

function WorkingQueueExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const working = config.state !== 'paused';
  const stopsTurn = config.state === 'one-at-a-time';
  const [messages, setMessages] = useState<QueueStripMessage[]>(() => [
    { id: 'gallery-queued-1', content: 'Then add tests for the date boundary', attachments: [] },
    { id: 'gallery-queued-2', content: 'When that is done, compare the page with [[file:gallery-login.png]]', attachments: [{ fileName: 'gallery-login.png', originalName: 'login screen.png', mimeType: 'image/png', size: 1, uploadedAt: NOW }] },
  ]);
  const [status, setStatus] = useState('This example saves nothing.');
  const leave = (message: QueueStripMessage, said: string) => {
    setMessages(queue => queue.filter(item => item.id !== message.id));
    setStatus(said);
  };
  return <div className="pt-24">
    <MessageQueueStrip
      messages={messages}
      working={working}
      sendNowStopsTurn={stopsTurn}
      onSendNow={message => leave(message, stopsTurn ? 'The example turn stopped and the message went. No agent got it.' : 'Sent now in the example. No agent got it.')}
      onEdit={message => {
        leave(message, 'Back in the message box.');
        editor.current?.restore({ doc: textToDocJSON(queuedMessagePreview(message.content, message.attachments)) });
      }}
      onDelete={message => leave(message, 'Removed from the example queue.')}
    />
    <ChatComposer status={status}>
      <ChatInputEditor ref={editor} ariaLabel="Example message" attachmentsEnabled={false}
        placeholder={working ? queuePlaceholder(false) : 'Ask for anything. @ to mention, / for skills'} />
    </ChatComposer>
  </div>;
}

/** A chat's goal (docs/goals.md) in each state it can be in. The buttons change only this page. */
function GoalExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const state = config.state;
  const [status, setStatus] = useState('This example saves nothing.');
  const [goal, setGoal] = useState<ChatGoal | null>(() => {
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const base: ChatGoal = {
      objective: 'Every page of the garden planner loads in under a second on a phone, with the slow ones listed and fixed.', typed: null,
      status: 'active', reason: null, blockedReason: null, startedAt: at(74), statusAt: at(74), activeMs: 0,
    };
    if (state === 'paused') return { ...base, status: 'paused', statusAt: at(5), activeMs: 69 * 60_000 };
    if (state === 'needs-you') return { ...base, status: 'blocked', blockedReason: 'needs_input', reason: 'The photo pages need a paid image service. Which one should it use?', statusAt: at(5), activeMs: 69 * 60_000 };
    if (state === 'met') return { ...base, status: 'met', reason: 'All 14 pages load in 0.4 to 0.9 seconds.', statusAt: at(5), activeMs: 69 * 60_000 };
    return { ...base, reason: 'Two of the 14 pages still take over a second.' };
  });
  const change = (next: Partial<ChatGoal>, said: string) => {
    setGoal(current => current && { ...current, reason: null, blockedReason: null, ...next, statusAt: new Date().toISOString(), activeMs: goalActiveMs(current) });
    setStatus(said);
  };
  const phone = state === 'phone';
  const strip = <GoalStrip
    goal={goal}
    working={goal?.status === 'active'}
    presentation={phone ? 'pill' : 'strip'}
    onPause={() => change({ status: 'paused' }, 'Paused in the example.')}
    onResume={() => change({ status: 'active' }, 'Resumed in the example. No agent got it.')}
    onEdit={() => { if (goal) editor.current?.restore({ doc: textToDocJSON(editGoalMessage(goal)) }); setStatus('Back in the message box.'); }}
    onClear={() => { setGoal(null); setStatus('Cleared in the example.'); }}
  />;
  return <div className="pt-24">
    {phone ? <MobileStatusShelf>{strip}</MobileStatusShelf> : strip}
    {state === 'queue' && <MessageQueueStrip messages={[{ id: 'gallery-goal-queued', content: 'Then write up what changed', attachments: [] }]} working sendNowStopsTurn={false}
      onSendNow={() => setStatus('Sent now in the example. No agent got it.')} onEdit={() => {}} onDelete={() => {}} />}
    <ChatComposer status={status}>
      <ChatInputEditor ref={editor} ariaLabel="Example message" attachmentsEnabled={false}
        placeholder={goal?.status === 'active' ? PERSISTENT_PLACEHOLDER : 'Ask for anything. @ to mention, / for skills'} />
    </ChatComposer>
  </div>;
}

/** A Persistent turn (docs/persistent-mode.md): it waits until a time, and a message goes straight in. */
function PersistentExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [until] = useState(() => new Date(Date.now() + 30 * 60_000).toISOString());
  const [messages, setMessages] = useState<QueueStripMessage[]>([]);
  const [status, setStatus] = useState('This example saves nothing.');
  const [hasText, setHasText] = useState(false);
  const leave = (message: QueueStripMessage, said: string) => {
    setMessages(queue => queue.filter(item => item.id !== message.id));
    setStatus(said);
  };
  return <div className="pt-24">
    <div className="mx-auto max-w-3xl px-5 pb-4">
      <WaitingState until={until}>{null}</WaitingState>
    </div>
    <MessageQueueStrip
      messages={messages}
      working
      sendNowStopsTurn={false}
      onSendNow={message => leave(message, 'Sent now in the example. No agent got it.')}
      onEdit={message => {
        leave(message, 'Back in the message box.');
        editor.current?.restore({ doc: textToDocJSON(message.content) });
      }}
      onDelete={message => leave(message, 'Removed from the example queue.')}
    />
    <ChatComposer status={status}>
      <ChatInputEditor ref={editor} ariaLabel="Example message" attachmentsEnabled={false} onContentChange={setHasText}
        placeholder={PERSISTENT_PLACEHOLDER} />
      <div className="flex justify-end px-2 pb-2">
        <ComposerSendControl
          state="persistent"
          canSend={hasText}
          sending={false}
          touch={false}
          hasPendingUploads={false}
          takesMessagesMidTurn
          onSend={mode => {
            const content = editor.current?.getMarkerOutput().text.trim() ?? '';
            if (!content) return;
            if (mode === 'queue') setMessages(queue => [...queue, { id: `gallery-persistent-${Date.now()}`, content, attachments: [] }]);
            setStatus(mode === 'queue' ? 'Queued in the example until the turn finishes.' : 'Sent into the example turn. No agent got it.');
            editor.current?.clear();
            setHasText(false);
          }}
        />
      </div>
    </ChatComposer>
  </div>;
}

/** Send later (docs/send-later.md): the idle send button's menu and picker, and scheduled messages in the strip. */
function SentLaterExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [opened] = useState(() => Date.now());
  const [messages, setMessages] = useState<QueueStripMessage[]>(() => {
    const monday = new Date(opened);
    monday.setDate(monday.getDate() + (((1 - monday.getDay() + 7) % 7) || 7));
    monday.setHours(9, 0, 0, 0);
    return [
      { id: 'gallery-later-1', content: 'Check whether CI passed on #212, and merge it if it did', attachments: [], sendAt: new Date(opened + 60 * 60_000).toISOString() },
      { id: 'gallery-later-2', content: 'Write the weekly update from this week\u2019s merged PRs', attachments: [], sendAt: monday.toISOString() },
    ];
  });
  // A repeating check-in and a schedule's one-time check-in send into this chat too.
  const [schedules, setSchedules] = useState<UpNextSchedule[]>(() => [
    { id: 'gallery-repeat', prompt: 'Check on progress and keep going. When the work is done, pause this.', kind: 'every', intervalSeconds: 3600, cronExpression: null, timezone: null, nextRunAt: new Date(opened + 30 * 60_000).toISOString(), enabled: true },
    { id: 'gallery-checkin', prompt: 'Verify staging and beta after the merge', kind: 'at', intervalSeconds: null, cronExpression: null, timezone: null, nextRunAt: new Date(opened + 20 * 60_000).toISOString(), enabled: true },
  ]);
  const [status, setStatus] = useState('This example saves nothing.');
  const [hasText, setHasText] = useState(false);
  const order = (queue: QueueStripMessage[]) => [...queue].sort((a, b) => (a.sendAt ?? '').localeCompare(b.sendAt ?? ''));
  return <div className="pt-24">
    <MessageQueueStrip
      messages={messages}
      schedules={schedules}
      onPauseSchedule={schedule => { setSchedules(list => list.map(item => item.id === schedule.id ? { ...item, enabled: false } : item)); setStatus('Paused in the example. A paused repeat leaves Up next.'); }}
      onRepeatSchedule={(schedule, repeat) => { setSchedules(list => list.map(item => item.id === schedule.id ? { ...item, kind: repeat.kind, intervalSeconds: repeat.kind === 'every' ? repeat.intervalSeconds : null, cronExpression: repeat.kind === 'cron' ? repeat.cronExpression : null } : item)); setStatus(`Now ${describeRepeat(repeat).toLowerCase()} in the example.`); }}
      onDeleteSchedule={schedule => { setSchedules(list => list.filter(item => item.id !== schedule.id)); setStatus('Removed in the example.'); }}
      onMoveCheckIn={(schedule, at) => { setSchedules(list => list.map(item => item.id === schedule.id ? { ...item, nextRunAt: at.toISOString() } : item)); setStatus('Moved to another time in the example.'); }}
      working={false}
      sendNowStopsTurn={false}
      onSendNow={message => { setMessages(queue => queue.filter(item => item.id !== message.id)); setStatus('Sent now in the example. No agent got it.'); }}
      onEdit={message => {
        setMessages(queue => queue.filter(item => item.id !== message.id));
        editor.current?.restore({ doc: textToDocJSON(message.content) });
        setStatus('Back in the message box.');
      }}
      onDelete={message => { setMessages(queue => queue.filter(item => item.id !== message.id)); setStatus('Removed from the example queue.'); }}
      onReschedule={(message, at) => { setMessages(queue => order(queue.map(item => item.id === message.id ? { ...item, sendAt: at.toISOString() } : item))); setStatus('Moved to another time in the example.'); }}
    />
    <ChatComposer status={status}>
      <ChatInputEditor ref={editor} ariaLabel="Example message" attachmentsEnabled={false} onContentChange={setHasText}
        placeholder="Write a message, then open the arrow beside send" />
      <div className="flex justify-end px-2 pb-2">
        <ComposerSendControl
          state="idle"
          canSend={hasText}
          sending={false}
          touch={false}
          hasPendingUploads={false}
          takesMessagesMidTurn
          onSend={() => { editor.current?.clear(); setHasText(false); setStatus('Sent in the example. No agent got it.'); }}
          history={{ sessionId: CHAT_ID, onShow: () => setStatus('In a real chat, this scrolls to that message.') }}
          onSendLater={choice => {
            const content = editor.current?.getMarkerOutput().text.trim() ?? '';
            if (!content) return;
            if (choice.kind === 'once') {
              setMessages(queue => order([...queue, { id: `gallery-later-${Date.now()}`, content, attachments: [], sendAt: choice.at.toISOString() }]));
              setStatus('Scheduled in the example. No agent will get it.');
            } else {
              const { repeat } = choice;
              setSchedules(list => [...list, { id: `gallery-repeat-${Date.now()}`, prompt: content, kind: repeat.kind, intervalSeconds: repeat.kind === 'every' ? repeat.intervalSeconds : null, cronExpression: repeat.kind === 'cron' ? repeat.cronExpression : null, timezone: null, nextRunAt: new Date(Date.now() + 60 * 60_000).toISOString(), enabled: true }]);
              setStatus(`Repeats ${describeRepeat(repeat).toLowerCase()} in the example. No agent will get it.`);
            }
            editor.current?.clear();
            setHasText(false);
          }}
        />
      </div>
    </ChatComposer>
  </div>;
}

/** A usage limit stopped the example turn: the line with its checkbox, and the Continue it queued. */
function LimitExample() {
  const { data } = useMessageQueue(CHAT_ID);
  const reschedule = useRescheduleQueued(CHAT_ID);
  const limit = data?.limit ?? null;
  return <div className="pt-12">
    <div className="mx-auto max-w-3xl px-5 pb-4">
      <LimitLine event={{ id: GALLERY_LIMIT_EVENT_ID, sessionId: CHAT_ID, content: "You've hit your limit" }} />
    </div>
    <MessageQueueStrip
      messages={data?.messages ?? []}
      working={false}
      sendNowStopsTurn={false}
      limit={limit}
      onReschedule={(message, at) => reschedule.mutate({ message: message as QueuedMessage, sendAt: at.toISOString() })}
      onSendNow={() => {}}
      onEdit={() => {}}
      onDelete={() => {}}
    />
    <ChatComposer status="This example saves nothing.">
      <ChatInputEditor ariaLabel="Example message" attachmentsEnabled={false}
        placeholder={limit?.resetAt ? limitPlaceholder('Claude', limit.resetAt) : 'Ask for anything. @ to mention, / for skills'} />
    </ChatComposer>
  </div>;
}

function AddMenuExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sendLater, setSendLater] = useState<SendLaterChoice | null>(null);
  const inChat = config.state === 'chat';
  const onPick = (file: File) => setPicked(names => [...names, file.name]);
  const status = sendLater ? (sendLater.kind === 'once' ? `The next message would go ${whenSentence(sendLater.at)}. Nothing is scheduled.` : `The next message would repeat ${describeRepeat(sendLater.repeat).toLowerCase()}. Nothing is scheduled.`)
    : picked.length > 0 ? `Picked ${picked.join(', ')}. Nothing was uploaded.` : 'This example saves nothing.';
  // Room above the composer, where the menu opens, as a chat has its transcript.
  return <div className="pt-96"><ChatComposer status={status}>
    <ChatInputEditor
      ref={editor} ariaLabel="Example message" placeholder="Ask for anything. @ to mention, / for skills" attachmentsEnabled={false} sourceChatId={inChat ? CHAT_ID : undefined}
      searchMentionEntities={async () => ({ tasks: [{ kind: 'task', id: 'gallery-task', title: 'Plan the launch', status: 'todo' }], notes: [{ kind: 'note', id: 'gallery-note', title: 'Launch checklist' }], totals: { tasks: 1, notes: 1 } })}
      mentionAgents={[{ kind: 'agent', id: RECORD_ID, name: 'Launch planner', slug: 'launch', purpose: 'Plans the launch', picture: { image: null, emoji: null } }]}
      mentionFiles={inChat ? [{ kind: 'file', path: 'README.md', name: 'README.md' }] : undefined}
      slashCommands={[{ id: 'review', name: 'review', description: 'Review the diff', source: 'installed-user', userInvocable: true, available: true, execution: { kind: 'provider-slash', provider: 'claude', commandText: '/review' } }]}
    />
    <div className="flex items-center gap-1 px-1.5 pb-1.5">
      {inChat
        ? <ChatAddMenu sessionId={CHAT_ID} editor={editor} onPick={onPick} onSendLater={setSendLater} history={{ sessionId: CHAT_ID, onShow: () => undefined }} skills />
        : <ComposerAddMenu editor={editor} onPick={onPick} skills mentions={<ComposerMentionRows editor={editor} agents />} />}
    </div>
  </ChatComposer></div>;
}

/** Fictional prompts from a CRM app: one that goes straight in, one that asks who first. */
const GALLERY_PROMPTS: ChatAppPrompt[] = [
  { serverId: 'gallery-crm', toolkitId: 'app_crm', app: 'CRM', command: 'crm:weekly-review', name: 'weekly-review', title: 'Weekly review', description: 'Go over this week\u2019s conversations and what you offered to do.', arguments: [] },
  { serverId: 'gallery-crm', toolkitId: 'app_crm', app: 'CRM', command: 'crm:prepare-for-a-meeting', name: 'prepare-for-a-meeting', title: 'Prepare for a meeting', description: 'Get ready to talk to someone you know.',
    arguments: [{ name: 'person', title: 'Person', description: 'Who you\u2019re meeting: a person or a company.', required: true }, { name: 'focus', title: 'Focus', required: false }] },
];

/** The real editor and form, with the app's answer made up here: nothing reaches an app. */
function AppPromptsExample() {
  const editor = useRef<ChatInputEditorHandle | null>(null);
  const [open, setOpen] = useState<ChatAppPrompt | null>(config.state === 'form' ? GALLERY_PROMPTS[1]! : null);
  const fill = (prompt: ChatAppPrompt, args: Record<string, string>) => {
    const text = prompt.name === 'weekly-review'
      ? 'Review my week in CRM: who I talked to, what each of us offered to do, and what is still open.'
      : `Prepare me for my meeting with ${args.person}${args.focus ? `, focusing on ${args.focus}` : ''}. Start with what we discussed last and what I owe them.`;
    editor.current?.insertAppPrompt(null, [{ type: 'text', text }]);
  };
  return <div className="pt-80"><ChatComposer status="This example saves nothing and asks no app.">
    <ChatInputEditor ref={editor} ariaLabel="Example message" placeholder="Type / for skills and app prompts" attachmentsEnabled={false}
      slashCommands={[{ id: 'review', name: 'review', description: 'Review the diff', source: 'installed-user', userInvocable: true, available: true, execution: { kind: 'provider-slash', provider: 'claude', commandText: '/review' } }, ...GALLERY_PROMPTS.map(appPromptCommand)]}
      onAppPrompt={(prompt) => { if (prompt.arguments.length) setOpen(prompt); else fill(prompt, {}); }} />
    <AppPromptDialog prompt={open} onOpenChange={(next) => { if (!next) setOpen(null); }} onFill={async (args) => { if (open) fill(open, args); setOpen(null); }} />
  </ChatComposer></div>;
}

function Example() {
  const revision = useSyncExternalStore(runtime.subscribe, runtime.snapshot, runtime.snapshot);
  const example = galleryExample(__GALLERY_EXAMPLE__);
  const wide = (__GALLERY_EXAMPLE__ === 'files' || __GALLERY_EXAMPLE__ === 'text-files' || __GALLERY_EXAMPLE__ === 'file-previews') && config.state === 'beside';
  return <div className={wide ? 'p-4 sm:p-6' : 'mx-auto max-w-3xl p-4 sm:p-6'} data-gallery-example={__GALLERY_EXAMPLE__} data-gallery-state={config.state}>
    <p className="mb-5 text-xs leading-relaxed text-muted-foreground">{example.tryThis}</p>
    {__GALLERY_EXAMPLE__ === 'text-files' && <TextFiles />}
    {__GALLERY_EXAMPLE__ === 'file-previews' && <RichFiles />}
    {__GALLERY_EXAMPLE__ === 'pull-requests' && <PullExample />}
    {__GALLERY_EXAMPLE__ === 'artifact-list' && <ArtifactCollection />}
    {__GALLERY_EXAMPLE__ === 'links' && <AgentResponse text={config.state === 'paths'
      ? 'Review [the notes](./notes/review.md), [the source](/tmp/example/src/app.tsx), or [README](README.md).'
      : 'Read [the website](https://example.com/guide?view=review#next), visit https://example.com, or use [a longer destination](https://example.com/research/planning/a-longer-document-name?view=review&section=next-steps#decisions).'} />}
    {__GALLERY_EXAMPLE__ === 'email' && <EmailComposer id={DRAFT_ID} sessionId={CHAT_ID} initial={runtime.email} />}
    {(__GALLERY_EXAMPLE__ === 'questions' || __GALLERY_EXAMPLE__ === 'permissions') && <PendingInputArea sessionId={CHAT_ID} />}
    {__GALLERY_EXAMPLE__ === 'approvals' && <IntegrationApprovalCard rows={runtime.events.filter(row => row.source === 'approval_request')} sessionId={CHAT_ID} isLatest />}
    {__GALLERY_EXAMPLE__ === 'browser-request' && <BrowserRequest />}
    {__GALLERY_EXAMPLE__ === 'connections' && <ConnectionRequestCard event={runtime.events[0]} sessionId={CHAT_ID} />}
    {__GALLERY_EXAMPLE__ === 'mentions' && <Mentions />}
    {__GALLERY_EXAMPLE__ === 'shared-chat' && <SharedConversation />}
    {__GALLERY_EXAMPLE__ === 'references' && <References />}
    {__GALLERY_EXAMPLE__ === 'server-form' && <ServerForm />}
    {__GALLERY_EXAMPLE__ === 'chat-messages' && <ChatMessages />}
    {__GALLERY_EXAMPLE__ === 'coordination' && <div className="space-y-5"><div className="flex justify-end"><ChatMenu sessionId={CHAT_ID} /></div>{config.state === 'forward-failed' ? <ExecutionEvent sessionId={CHAT_ID} event={event('system', {role:'system',content:'coordination_send_failed',raw:{agentCoordination:{deliveryId:'gallery-coordination-send'}}})} /> : config.state === 'shared' ? <ExecutionEvent sessionId={CHAT_ID} event={event('user', {id:'gallery-shared',role:'user',content:'Full original review content.',raw:{agentCoordination:{senderKind:'human',kind:'message',sourceSessionId:CHAT_ID,sourceEventId:'gallery-original',content:'Full original review content.',directions:'Compare this with your implementation.'}}})} /> : config.state === 'unavailable' ? <ExecutionEvent sessionId={CHAT_ID} event={event('error', {role:'system',content:'[Ri routing text remains saved]',raw:{agentCoordination:{senderKind:'system',kind:'failed',content:'The destination agent is unavailable. The assigned work did not start.',originalRequest:'Review the date boundary handling before we ship.'}}})} /> : ['idle', 'manager', 'active', 'finished', 'held'].includes(config.state) ? <p className="text-sm text-muted-foreground">{config.state === 'manager' ? 'This main chat manages work across other chats.' : config.state === 'idle' ? 'An ordinary chat, ready for your next message.' : config.state === 'finished' ? 'The review is complete. Its linked messages remain in the transcript.' : config.state === 'held' ? 'Incoming messages are queued until you resume.' : 'The other chat is reviewing the date handling.'}</p> : <CoordinationApproval deliveryId="gallery-coordination-send" sessionId={CHAT_ID} />}<CoordinationComposer /></div>}
    {__GALLERY_EXAMPLE__ === 'app-context' && <AppContext />}
    {__GALLERY_EXAMPLE__ === 'app-prompts' && <AppPromptsExample />}
    {__GALLERY_EXAMPLE__ === 'model-menu' && <ModelPickerPreview key={config.state} state={config.state} />}
    {__GALLERY_EXAMPLE__ === 'add-menu' && <AddMenuExample />}
    {__GALLERY_EXAMPLE__ === 'message-queue' && <QueueExample />}
    {__GALLERY_EXAMPLE__ === 'goal' && <GoalExample />}
    {__GALLERY_EXAMPLE__ === 'started-chats' && <StartedChatsExample />}
    {__GALLERY_EXAMPLE__ === 'edits' && <div className="space-y-4 text-sm"><p>I clarified the agenda and made the next steps easier to scan.</p><EntityEditChip entityType="note" entityId={RECORD_ID} /></div>}
    {__GALLERY_EXAMPLE__ === 'files' && (config.state === 'beside' ? <FilesBeside /> : config.state === 'sent' ? <SentFiles /> : <FileChips />)}
    {__GALLERY_EXAMPLE__ === 'html' && <HtmlPreviewLink sessionId={CHAT_ID} path="review-plan.html">An interactive plan for the Friday review</HtmlPreviewLink>}
    {__GALLERY_EXAMPLE__ === 'handoffs' && <Handoffs />}
    {__GALLERY_EXAMPLE__ === 'new-messages' && <NewMessagesExample />}
    {__GALLERY_EXAMPLE__ === 'turn-changes' && <TurnChangesExample />}
    {__GALLERY_EXAMPLE__ === 'message-edits' && <MessageEditsExample />}
    {__GALLERY_EXAMPLE__ === 'forks' && <ForksExample />}
    {planState(__GALLERY_EXAMPLE__, config.state) && <BackgroundActivityExample />}
    {__GALLERY_EXAMPLE__ === 'activity' && !planState(__GALLERY_EXAMPLE__, config.state) && <div className="space-y-5"><ExecutionEvent event={event('tool_call', { toolName: 'Bash', toolInput: { command: 'pnpm test --filter=calendar' } })} /><ExecutionEvent event={event('tool_result', { content: config.state === 'error' ? 'The calendar test failed. Friday overlaps with the existing review.' : 'All 12 calendar tests passed.', toolIsError: config.state === 'error' })} /><ExecutionEvent event={event(config.state === 'error' ? 'error' : 'agent', { content: config.state === 'error' ? 'The schedule needs one more adjustment.' : 'The review plan is ready.' })} /></div>}
    {__GALLERY_EXAMPLE__ === 'connected-app' && <div className="h-[580px]"><ConnectedCompanion chatId={CHAT_ID}>{() => <div className="p-2"><p className="text-sm text-muted-foreground">The estimate is $960 for eight hours. Try changing the hours in the app.</p><ConnectedView captureId={DRAFT_ID} chatId={CHAT_ID} /></div>}</ConnectedCompanion></div>}
    {runtime.logs.length > 0 && <Card padding="md" className="mt-6 space-y-1" aria-live="polite" key={`log-${revision}`}><p className="font-medium text-foreground">In this example</p>{runtime.logs.map((line, index) => <p key={index}>{line}</p>)}</Card>}
  </div>;
}

const root = document.getElementById('root')!;
createRoot(root).render(<QueryClientProvider client={client}><ThemeProvider attribute="class" forcedTheme={config.theme} enableSystem={false}><TipProvider><ConfirmProvider><ArtifactPreviewProvider><ChatCapabilities.Provider value={{ deliveryReceipts: false }}><Example /></ChatCapabilities.Provider></ArtifactPreviewProvider></ConfirmProvider></TipProvider></ThemeProvider></QueryClientProvider>);

function TurnChangesExample() {
  const { data: events } = useSessionEvents(CHAT_ID);
  const { data: changes } = useTurnChanges(CHAT_ID, true, 2);
  return <div className="flex h-[640px] flex-col rounded-xl border border-border">
    <ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={!events} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} changes={changes} />
  </div>;
}

/** The turn changes example's chat, with its messages open to change. The example answers each one. */
function MessageEditsExample() {
  const { data: events } = useSessionEvents(CHAT_ID);
  const { edit, isPending } = useForkChat(CHAT_ID, () => {});
  const controls: ForkControls = { chatId: CHAT_ID, fork: () => runtime.describe('In Ri, a new tab opens that goes on from here'), edit, pending: isPending };
  return <div className="flex h-[640px] flex-col rounded-xl border border-border">
    <ForkContext.Provider value={controls}>
      <ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={!events} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} />
    </ForkContext.Provider>
  </div>;
}

/** A fork of the turn changes example, from before its second message, or its first. */
function ForksExample() {
  const { data: all } = useSessionEvents(CHAT_ID);
  const first = config.state === 'first', started = config.state === 'started', unloaded = config.state === 'unloaded';
  const events = useMemo(() => {
    const kept = all && !first && !unloaded ? all.findIndex((each) => each.id === 'two-ask') : 0;
    return all?.filter((each, index) => index < kept || each.sessionId === FORK_CHAT_ID);
  }, [all, first, unloaded]);
  const controls = useMemo<ForkControls>(() => ({
    chatId: FORK_CHAT_ID,
    fork: () => runtime.describe('In Ri, a new tab opens that goes on from here'),
    edit: () => runtime.describe('In Ri, the chat goes on from your changed message. See Changing a message'),
    pending: false,
  }), []);
  const from = { sessionId: CHAT_ID, beforeEventId: first ? 'one-ask' : 'two-ask', edited: true, history: first ? null : { sessionId: CHAT_ID, throughEventId: 'one-end' }, native: null };
  return <div className="flex h-[640px] flex-col rounded-xl border border-border">
    <ForkContext.Provider value={controls}>
      <ChatTranscript session={{ id: FORK_CHAT_ID, startedAt: NOW }} events={events} isLoading={!events} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0}
        forkOrigin={<ForkOrigin from={from} started={started} problem={unloaded} onRetry={() => runtime.describe('In Ri, the earlier messages are asked for again')} />} />
    </ForkContext.Provider>
  </div>;
}

function BackgroundActivityExample() {
  const { data: events } = useSessionEvents(CHAT_ID);
  const running = !!planState(__GALLERY_EXAMPLE__, config.state)?.running;
  return <div className="flex h-[560px] flex-col rounded-xl border border-border">
    <ChatTranscript session={{ id: CHAT_ID, startedAt: NOW }} events={events} isLoading={!events} isRunning={running} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} after={<PlanBox sessionId={CHAT_ID} isRunning={running} />} />
  </div>;
}
