'use client';
import { Switch } from '@/components/ui/switch';

import { MenuAction } from '@/components/system/menu-action';

import { IconButton } from '@/components/system/icon-button';
import { ComposerControls } from './composer-controls';
import { ChipButton } from '@/components/system/chip-button';
import { useHomeDocumentScope, useHomeStorageScope, useOptionalHomeContext } from '@/components/home/home-context';

import {
  type ReactNode,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ClockArrowUp, Download, Mic, MicOff, Repeat, Square, Loader2, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { LiveWaveform } from '@/components/ui/live-waveform';
import { addToChatDraft, changeChatDraft } from '@/components/chat/editor/draft-storage';
import { VoiceSetup } from '@/components/voice/voice-setup';
import { useVoiceInput } from '@/hooks/use-voice-input';
import { useConversationAudience } from '@/hooks/use-conversation-audience';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useMobileKeyboardOpen } from '@/hooks/use-mobile-keyboard';
import { openSettings } from '@/components/settings/settings-store';
import { MobileStatusShelf } from '@/components/chat-ui/mobile-status-shelf';
import { useUserState, useUpdateUserState } from '@/hooks/use-user-state';
import {
  useUpdateSession,
  useSession,
  useSessionMeta,
  useSessionTree,
  usePicker,
  pickerQueryOptions,
  useSessionEvents,
  useLoadOlderEvents,
} from '@/hooks/use-execution';
import { textToDocJSON } from '@/components/chat/editor/history-recall';
import { useMessageRecall } from '@/hooks/use-message-recall';
import { useClearGoal } from '@/hooks/use-goal';
import { RESUME_GOAL_MESSAGE, editGoalMessage, worksForHours } from '@/lib/goals/goal';
import { GoalStrip } from '@/components/chat-ui/goal/goal-strip';
import { useMarkSessionRead, useMentionAgents, useReadOnEngage } from '@/hooks/use-workspaces';
import { cn } from '@/lib/utils';
import { PERMISSION_MODE_META } from '@/lib/permission-modes';
import { HarnessPermissionNotice } from '@/components/settings/harness-permission-notice';
import { supportedPermissionModes as supportedModesFor } from '@/lib/executor/permission-map';
import {
  type PermissionMode,
  type EffortLevel,
  type Attachment,
} from '@/db/types';
import {
  effortForModel,
  explicitModelForProvider,
  explicitVariantForModel,
  type ProviderId,
} from '@/lib/harness/options';
import { ComposerProviderMenu, type ChatModelChange } from './composer-provider-menu';
import {
  ChatInputEditor,
  type ChatInputEditorHandle,
  type EditorSnapshot,
  type SubmitKey,
} from '@/components/chat/editor/chat-input-editor';
import { ChatAddMenu } from '@/components/chat-ui/add-menu/chat-add-menu';
import { HOTKEYS } from '@/constants/commands';
import { useSlashCommands, slashCommandsKey } from '@/hooks/use-slash-commands';
import { invokedSkillNames } from '@/lib/agent-skills/parse-invocation';
import { useHarnesses } from '@/hooks/use-harnesses';
import {
  useSessionReferenceFolders,
  useLoadReferenceTree,
} from '@/hooks/use-reference-folders';
import type {
  FileMentionItem,
  ReferenceFolderMentionItem,
  SearchMentionEntities,
} from '@/components/chat/editor/mention-menu/types';
import { ENTITY_PREVIEW_LIMIT } from '@/components/chat/editor/mention-menu/ranking';
import type { IssueMentionItem, PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { recentPrCandidates } from '@/lib/executions/pr-candidates';
import { chatPullMentions } from '@/components/chat/editor/github-refs/chat-pulls';
import { useAttachedChanges } from '@/hooks/use-code-review';
import { useOpenablePr } from '@/hooks/use-execution-actions';
import { usePrList } from '@/hooks/use-prs';
import { useIssueList } from '@/hooks/use-issues';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { DEFAULT_HARNESS, harnessDefinition, type HarnessId } from '@/lib/harness/registry';
import { Tip } from '@/components/ui/tip';
import { ChatComposer } from '@/components/chat-ui/chat-composer';
import { CoordinationControls } from '@/components/chat-ui/coordination/controls';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { AppContextStrip } from '@/components/chat-ui/references/app-context-strip';
import { useAppPromptPicker } from '@/components/chat-ui/app-prompts/use-app-prompt-picker';
import { useConnectedContextGroups } from '@/hooks/use-connected-context';
import { MessageQueueStrip, type UpNextSchedule } from '@/components/chat-ui/queue/message-queue-strip';
import { describeRepeat, type RepeatChoice, type SendLaterChoice } from '@/components/chat-ui/queue/send-later-repeat';
import { useCreateTrigger, useDeleteTrigger, useTriggers, useUpdateTrigger } from '@/hooks/use-triggers';
import { chatRepeatInput, CHECK_IN_MESSAGE } from '@/lib/triggers/chat-schedule';
import { openSchedulesWindow } from '@/lib/client/schedules-window';
import { apiErrorText } from '@/lib/api/client';
import { appendDraft, composerSendRoute, doneByRi, limitPlaceholder, PERSISTENT_PLACEHOLDER, queuePlaceholder } from './composer-send-route';
import { ComposerSendControl } from './composer-send-control';
import { engineName, whenSentence } from '@/components/chat-ui/queue/send-later-time';
import { useStillBefore } from '@/hooks/use-still-before';
import { SendLaterPicker } from '@/components/chat-ui/queue/send-later-picker';
import {
  queueInput,
  useMessageQueue,
  useQueueMessage,
  useRemoveQueuedMessage,
  useRescheduleQueued,
  useSendQueuedNow,
  type QueuedMessage,
} from '@/hooks/use-message-queue';
import { Button } from '@/components/ui/button';
import { useScratchpadCopy, useWorkstreamScratchpadText } from '@/hooks/use-scratchpad';

/**
 * What the box is for, and a pointer to the two menus. Each menu explains
 * itself once its character is typed, so the placeholder doesn't list them.
 */
export const DEFAULT_COMPOSER_PLACEHOLDER = 'Ask for anything. @ to mention, / for skills';

/**
 * Room on the placeholder's right for the focus hint, from `sm` up like the
 * hint itself: its width past the editor's padding, plus a small gap.
 * `execution-composer-placeholder.browser.test.ts` checks it against the drawn hint.
 */
/** How many earlier pages History's pick loads to reach its message (1,000 events each). */
const SHOW_MESSAGE_MAX_PAGES = 5;
const FOCUS_HINT_CLEARANCE = 'sm:[&_.ProseMirror_p.is-editor-empty:first-child::before]:pr-[66px]';

/**
 * Imperative handle for the execution composer. Exposes the minimum
 * surface other panels need — inserting text at the cursor and focusing
 * the editor — without leaking the full ChatInputEditorHandle (which
 * carries upload + snapshot APIs that don't make sense outside the
 * composer itself).
 *
 * Wired up by ExecutionView so the file tree's "Reference in chat"
 * kebab action can drop an `@<path>` token into the composer without
 * threading a callback through every intermediate component.
 */
export interface ExecutionComposerHandle {
  insertTextAtCursor: (text: string) => void;
  insertEntityChip: (attrs: {
    kind: 'task' | 'note' | 'scratchpad';
    id: string;
    title: string;
    status?: string;
  }) => void;
  focus: (opts?: { end?: boolean }) => void;
  /**
   * Upload a file (or blob) and insert a chip at the cursor. Exposed so
   * a parent drop zone wrapping the whole chat column can route dropped
   * files to the same attachment pipeline as paste / the + menu.
   */
  uploadFile: (file: File | Blob, name?: string) => Promise<void>;
}

interface ExecutionComposerProps {
  sessionId: string;
  draftKey?: string;
  /** Current permission mode for the session. Drives the mode picker. */
  permissionMode: PermissionMode;
  /** Per-session model id. Null is accepted only for legacy rows and repaired. */
  model: string | null;
  /** Provider-native variant, separate from reasoning effort. */
  modelVariant?: string | null;
  /** Per-session effort. Null is accepted only for legacy rows and repaired. */
  effort: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
  /** The session's harness: picks the model catalog and supported controls. */
  harness: HarnessId | null;
  /** Rendered after the + menu, in the left cluster. */
  leadingActions?: ReactNode;
  /** Phone status shelf pills rendered before Up next and collaboration. */
  mobileShelfStart?: ReactNode;
  /** Phone status shelf pills rendered after Up next and collaboration. */
  mobileShelfEnd?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  /** Helper copy under the composer, sets expectations. */
  helperText?: string;
  /** Editor placeholder. Defaults to the execution wording. */
  placeholder?: string;
  /** A turn is currently in flight — flips Send to Stop. */
  isRunning?: boolean;
  /**
   * Auto-focus the composer when it mounts / the session changes. Defaults to
   * true — the executions "click a run, start typing" flow. The slideout
   * document-chat passes false so the composer never steals the caret from the
   * task/note title (which owns focus when a brand-new entity is opened).
   */
  autoFocus?: boolean;
  /**
   * Send the message. `opts.viaVoice` is true when the text came from a
   * voice transcript (auto-send path) — the parent uses this to mark
   * the resulting event id as voice-sent so the transcript can render
   * the VoiceSentBadge. `opts.attachments` carries any files (pasted
   * text, images, dropped files) the user inserted; they're persisted
   * alongside the user event and the server expands their
   * `[[file:<fileName>]]` markers in `message` before dispatching to
   * the agent.
   */
  onSend: (
    message: string,
    opts?: { viaVoice?: boolean; attachments?: Attachment[] },
  ) => Promise<void> | void;
  /** Required when `isRunning` can be true. Cancels the agent turn. */
  onStop?: () => Promise<void> | void;
  /**
   * When provided, the model control becomes a provider + model menu: picking
   * a *different* provider starts a fresh chat on it via this callback (the
   * session's own provider can't change mid-stream). Omit for surfaces that
   * don't support switching provider (executions keep the model-only picker).
   */
  onSwitchProvider?: (
    next: { harness: ProviderId; model: string; variant?: string; effort?: EffortLevel; serviceTier?: string; ultracode?: boolean },
    draft: EditorSnapshot | null,
  ) => void;
  /** A provider switch (new chat) is in flight. */
  switchingProvider?: boolean;
}

/**
 * Composer for executions. Adopts the same vertical-stack layout as
 * `ai-elements/slideout-chat.tsx` — textarea on top, action row below
 * — so the placeholder centers naturally and the buttons get their own
 * baseline. Enter follows the device (`useTouchFirst`): on a computer it
 * submits and Shift+Enter inserts a newline, on a phone or tablet it inserts
 * a newline and Send submits.
 *
 * Voice input goes through the project's `useVoiceInput` hook, which
 * already handles the parakeet local STT, groq cloud, and the
 * Web Speech API fallback. Transcripts append to the current input;
 * we honor the user's `voiceAutoSend` preference for whether to fire
 * immediately.
 */
export const ExecutionComposer = forwardRef<ExecutionComposerHandle, ExecutionComposerProps>(
  function ExecutionComposer(
    {
      sessionId,
      draftKey,
      permissionMode,
      model,
      modelVariant,
      effort,
      serviceTier,
      ultracode,
      harness,
      leadingActions,
      mobileShelfStart,
      mobileShelfEnd,
      disabled,
      disabledReason,
      helperText,
      placeholder,
      isRunning,
      autoFocus = true,
      onSend,
      onStop,
      onSwitchProvider,
      switchingProvider,
    },
    externalRef,
  ) {
    const { data: externalConversation } = useConversationAudience(sessionId || null);
    const [hasContent, setHasContent] = useState(false);
    const [hasPendingUploads, setHasPendingUploads] = useState(false);
    const [sending, setSending] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [modeMenuOpen, setModeMenuOpen] = useState(false);
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const [editorFocused, setEditorFocused] = useState(false);
    // The same signal the editor reads for Enter, so Send names the key that sends.
    const touchFirst = useTouchFirst();
    const isPhone = useViewportTier() === 'phone';
    const keyboardOpen = useMobileKeyboardOpen();
    // Whether ⌘I comes to this composer, when there's more than one on screen.
    const [hotkeyTarget, setHotkeyTarget] = useState(true);
    const editorRef = useRef<ChatInputEditorHandle | null>(null);
    const controlsRow = useRef<HTMLDivElement>(null);

    // The chat's message queue (docs/message-queue.md). While it works, the
    // send key queues and ⌘↩ sends now. A team's shared chat queues turns
    // itself, so it keeps the ordinary send.
    const chatCapabilities = useChatCapabilities();
    const queueAvailable = !!sessionId && chatCapabilities.messageQueue !== false;
    const { data: queuedData } = useMessageQueue(sessionId || null, queueAvailable);
    const queueSnapshot = queueAvailable ? queuedData : undefined;
    const queued = queueSnapshot?.messages ?? [];
    const queueMessage = useQueueMessage(sessionId);
    const copyPad = useScratchpadCopy(sessionId);
    const removeQueued = useRemoveQueuedMessage(sessionId);
    const sendQueuedNow = useSendQueuedNow(sessionId);
    const rescheduleQueued = useRescheduleQueued(sessionId);
    // A usage limit the chat waits out (docs/send-later.md). Until the reset,
    // the chat waits like a working one: the send key queues for the reset
    // and ⌘↩ tries now.
    const chatLimit = queueSnapshot?.limit ?? null;
    const limitWaitUntil = chatLimit ? queued.find((message) => message.waitsForLimit && message.sendAt)?.sendAt ?? chatLimit.resumeAt : null;
    const limited = useStillBefore(limitWaitUntil);
    const queueing = queueAvailable && (!!isRunning || limited);
    // Send later from the + menu: the time the next message goes at, shown
    // as a band over the box until it's sent or set aside.
    // Kept with the chat it was set in, so it never follows the box to another chat.
    const [armed, setArmed] = useState<{ sessionId: string; choice: SendLaterChoice } | null>(null);
    const armedChoice = armed && armed.sessionId === sessionId ? armed.choice : null;
    const armedAt = armedChoice?.kind === 'once' ? armedChoice.at.toISOString() : null;
    const armedRepeat = armedChoice?.kind === 'repeat' ? armedChoice.repeat : null;
    const setArmedChoice = useCallback((choice: SendLaterChoice | null) => setArmed(choice ? { sessionId, choice } : null), [sessionId]);
    const setArmedAt = useCallback((at: string | null) => setArmedChoice(at ? { kind: 'once', at: new Date(at) } : null), [setArmedChoice]);
    const [changingArmedAt, setChangingArmedAt] = useState(false);

    // Up next (docs/send-later.md): the schedules that send into this chat,
    // beside the queue, and what already arrived by time, for History.
    const { data: chatSchedules } = useTriggers({ targetKind: 'session' }, queueAvailable);
    const upNextSchedules = useMemo<UpNextSchedule[]>(() => (chatSchedules ?? [])
      .filter((trigger) => trigger.targetSessionId === sessionId && (trigger.kind === 'at' || trigger.kind === 'every' || trigger.kind === 'cron'))
      .map((trigger) => ({
        id: trigger.id,
        prompt: trigger.prompt,
        kind: trigger.kind as UpNextSchedule['kind'],
        intervalSeconds: trigger.intervalSeconds ?? null,
        cronExpression: trigger.cronExpression ?? null,
        timezone: trigger.timezone ?? null,
        nextRunAt: trigger.nextRunAt ?? null,
        enabled: trigger.enabled,
      })), [chatSchedules, sessionId]);
    const createTrigger = useCreateTrigger();
    const updateTrigger = useUpdateTrigger();
    const deleteTrigger = useDeleteTrigger();
    const scheduleFailed = useCallback((error: unknown) => {
      toast.error("Couldn't change that schedule", { description: apiErrorText(error) });
    }, []);
    // A paused repeat leaves Up next (it won't arrive), so the toast says
    // where it went and can take it back.
    const pauseSchedule = useCallback((schedule: UpNextSchedule) => {
      updateTrigger.mutate({ id: schedule.id, enabled: false }, {
        onError: scheduleFailed,
        onSuccess: () => toast('Paused. Resume it any time in Schedules', {
          action: { label: 'Undo', onClick: () => updateTrigger.mutate({ id: schedule.id, enabled: true }, { onError: scheduleFailed }) },
        }),
      });
    }, [updateTrigger, scheduleFailed]);
    // Send now goes into the turn under way only where the harness takes
    // messages mid-turn. Elsewhere it stops the turn first.
    const takesMessagesMidTurn = harnessDefinition(harness ?? DEFAULT_HARNESS).maximumCapabilities.concurrentSend;
    // In Persistent or toward a goal the chat may work for hours, so the send
    // key sends into its turn (docs/persistent-mode.md, docs/goals.md). The
    // level can't change while it works, so this is the one the turn runs at.
    const goal = useSession(sessionId || null).data?.goal;
    const clearGoal = useClearGoal(sessionId);
    const persistent = !!isRunning && worksForHours({ effort, goal }) && takesMessagesMidTurn;

    // Expose a narrow imperative surface — just enough for the file tree
    // (and any future panel) to drop text into the editor and focus it.
    // Keeps the parent from holding a full ChatInputEditorHandle, which
    // includes upload + snapshot APIs that only the composer should drive.
    useImperativeHandle(
      externalRef,
      () => ({
        insertTextAtCursor: (text: string) => {
          editorRef.current?.insertTextAtCursor(text);
        },
        insertEntityChip: (attrs) => {
          editorRef.current?.insertEntityChip(attrs);
        },
        focus: (opts) => {
          editorRef.current?.focus(opts);
        },
        uploadFile: async (file, name) => {
          const editor = editorRef.current;
          if (!editor) return;
          await editor.uploadFile(file, name);
        },
      }),
      [],
    );

    const storageScope = useHomeStorageScope();
    const { data: userState } = useUserState();
    const updateUserState = useUpdateUserState();
    const homeScope = useHomeDocumentScope();
    const personalDrafts = useOptionalHomeContext()?.capabilities.privatePlanning ?? !homeScope;
    /** Whose draft is in the box. It changes as the box moves from chat to chat. */
    const boxKey = draftKey ?? (sessionId ? `exec:${sessionId}` : undefined);
    const boxRef = useRef<string | null | undefined>(null);
    /** A message that couldn't be sent is back in the box. Until the person sends it, nothing spoken takes it along by itself. */
    const cameBack = useRef(false);
    useLayoutEffect(() => { boxRef.current = boxKey; cameBack.current = false; return () => { boxRef.current = null; }; }, [boxKey]);
    const voice = useVoiceInput(undefined, boxKey, (key, text) => addToChatDraft(key, text, homeScope, personalDrafts));
    const clearVoiceError = voice.clearError;
    const autoSend = userState?.voiceAutoSend ?? true;
    const updateSession = useUpdateSession();

    const toggleAutoSend = useCallback(() => {
      updateUserState.mutate({ voiceAutoSend: !autoSend });
    }, [autoSend, updateUserState]);

    // Read receipt: clicking into the editor or typing reads the chat, and so
    // does sending (handleSend), for the user who pastes and sends. The editor
    // taking focus doesn't: it focuses itself when you land on a chat.
    const markRead = useMarkSessionRead();
    const readOnEngage = useReadOnEngage(sessionId);

    // Auto-focus the composer when the user lands on a session — opens
    // up the "click execution → type immediately" flow without an
    // extra click into the textarea. Re-fires when the active session
    // changes (rail navigation, deep link); the disabled gate suppresses
    // focusing a composer that's archived or still setting up. Defer until
    // its editor is mounted, then yield to any input/dialog opened while
    // it loaded. The editor checks again in the actual focus frame.
    useEffect(() => {
      if (!sessionId || disabled || !autoFocus) return;
      let cancelFocus: (() => void) | undefined;
      const t = setTimeout(() => { cancelFocus = editorRef.current?.scheduleAutoFocus(); }, 0);
      return () => { clearTimeout(t); cancelFocus?.(); };
    }, [sessionId, disabled, autoFocus]);

    const sessionMeta = useSessionMeta(sessionId);
    const slashCommandsQuery = useSlashCommands(sessionId);
    // The prompts of the apps this chat can use, after its skills in the `/` menu.
    const appPrompts = useAppPromptPicker(sessionId, editorRef);
    const { withPrompts } = appPrompts;
    const slashCommands = useMemo(() => withPrompts(slashCommandsQuery.data?.commands), [withPrompts, slashCommandsQuery.data?.commands]);
    const queryClient = useQueryClient();

    // Worktree files/folders → @-mention items. Same data the file tree
    // shows, transformed into the lighter shape the popup needs.
    const treeQuery = useSessionTree(sessionId);
    const mentionFiles = useMemo<FileMentionItem[]>(
      () =>
        (treeQuery.data?.entries ?? []).map((e) => ({
          path: e.path,
          name: e.name,
          kind: e.kind,
        })),
      [treeQuery.data?.entries],
    );

    // Tasks + notes for the @-picker: a server search over the whole home
    // per query, this chat's and this agent's first. Searches go through the
    // query cache, and the bare `@` list stays warm so the picker opens
    // without a round trip.
    usePicker(sessionId, { q: '', limit: ENTITY_PREVIEW_LIMIT });
    const searchMentionEntities = useCallback<SearchMentionEntities>(
      async (search) => {
        if (!sessionId) return { tasks: [], notes: [], totals: { tasks: 0, notes: 0 } };
        const data = await queryClient.fetchQuery(pickerQueryOptions(sessionId, search));
        return {
          tasks: data.tasks.map((t) => ({ kind: 'task', id: t.id, title: t.title, status: t.status })),
          notes: data.notes.map((n) => ({ kind: 'note', id: n.id, title: n.title })),
          totals: data.totals,
        };
      },
      [sessionId, queryClient],
    );

    // Reference folders → `@`-picker items (docs/reference-folders-spec.md).
    // Linked folders outside the worktree the agent already knows about;
    // picking one drills the picker into it rather than inserting a chip.
    const referenceFoldersQuery = useSessionReferenceFolders(sessionId);
    const mentionReferenceFolders = useMemo<ReferenceFolderMentionItem[]>(
      () =>
        (referenceFoldersQuery.data?.referenceFolders ?? []).map((r) => ({
          kind: 'reference',
          id: r.id,
          alias: r.alias,
          absolutePath: r.absolutePath,
          exists: r.exists,
          browsable: r.browsable,
        })),
      [referenceFoldersQuery.data?.referenceFolders],
    );
    const loadReferenceTree = useLoadReferenceTree();

    // Agents → `@`-picker items, from the rail's own list. Offered only where
    // chats can reach each other: a team chat has no coordination.
    const mentionAgents = useMentionAgents(chatCapabilities.coordination !== false);
    // `@scratchpad` names the workstream's pad, so only a chat in one offers it.
    const session = useSession(sessionId || null).data;
    const executionId = session?.executionId ?? null;
    const attached = useAttachedChanges(!storageScope && !externalConversation ? sessionId : null);
    const linked = useOpenablePr(!storageScope && !externalConversation && session?.prNumber ? session : undefined);
    const inWorkstream = !!executionId;
    // The pad `@scratchpad` shares is taken from what this window has loaded,
    // so the message box loads it wherever it is (a chat beside its agent shows
    // no pad, so nothing else would).
    useWorkstreamScratchpadText(executionId);

    // Reuse the GitHub list already loaded for @#. Other repositories and
    // offline handoffs can still be referenced by their canonical URL.
    const { data: sessionEvents, isSuccess: transcriptReady } = useSessionEvents(sessionId || null);
    const recent = useMemo(() => {
      if (storageScope || externalConversation) return [];
      // Only explicit GitHub links identify a repository. A bare # could be an issue.
      return recentPrCandidates(sessionEvents ?? [], { links: true }).flatMap(({ repo, number }) =>
        repo ? [{ repo, number }] : []);
    }, [sessionEvents, storageScope, externalConversation]);
    const prListQuery = usePrList(sessionId);
    const prMentions = useMemo<PrMentionItem[]>(
      () => chatPullMentions(prListQuery.data?.prs ?? [], [...recent, ...(attached.data ?? [])], linked?.url),
      [prListQuery.data?.prs, attached.data, recent, linked?.url],
    );
    const issueListQuery = useIssueList(sessionId);
    const issueMentions = useMemo<IssueMentionItem[]>(
      () =>
        (issueListQuery.data?.issues ?? []).map((i) => ({
          number: i.number,
          title: i.title,
          state: i.state,
          url: i.url,
          updatedAt: i.updatedAt,
        })),
      [issueListQuery.data?.issues],
    );

    // Recall has its own small, deferred query so tool activity cannot push
    // the person's messages out of reach. Live sends merge in without a fetch.
    const messageHistory = useMessageRecall(sessionId || null, sessionEvents, transcriptReady);
    // Send later's History picks a message to show. One further back than the
    // transcript has loaded brings in earlier pages first, a few at most,
    // as Load earlier messages would.
    const { loadOlder } = useLoadOlderEvents(sessionId || null, sessionEvents);
    const showSentMessage = useCallback(async (eventId: string) => {
      const loaded = () => (queryClient.getQueryData<{ id: string }[]>(['session', sessionId, 'events']) ?? []).some((event) => event.id === eventId);
      try {
        for (let page = 0; !loaded() && page < SHOW_MESSAGE_MAX_PAGES; page++) {
          if (await loadOlder() === 0) break;
        }
      } catch (error) {
        toast.error("Couldn't load earlier messages", { description: apiErrorText(error) });
        return;
      }
      if (!loaded()) {
        toast('That message is further back in this chat', { description: 'Scroll up and choose Load earlier messages to reach it.' });
        return;
      }
      // It's in the transcript's data. Wait for it to draw, then bring it into view.
      for (let frame = 0; frame < 60; frame++) {
        const element = document.querySelector(`[data-event-id="${CSS.escape(eventId)}"]`);
        if (element) {
          element.scrollIntoView({ block: 'center', behavior: 'smooth' });
          return;
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    }, [loadOlder, queryClient, sessionId]);
    const sentHistory = useMemo(() => (queueAvailable && sessionId ? { sessionId, onShow: (eventId: string) => void showSentMessage(eventId) } : undefined), [queueAvailable, sessionId, showSentMessage]);

    // The chip shows the explicit user selection, never what last ran. Claude
    // tier aliases (`opus`/`sonnet`/`haiku`/`fable`) stay generic because the precise
    // version that ran is a per-run fact surfaced in the transcript.
    const providerId: ProviderId | null = harness;
    const { models: harnessModels } = useHarnessModels(providerId);
    const harnesses = useHarnesses();
    const pinnedModelOption = explicitModelForProvider(
      providerId ?? DEFAULT_HARNESS,
      model,
      harnessModels,
    );
    const explicitModel = pinnedModelOption.id;
    const displayModelLabel = pinnedModelOption.label;
    const explicitVariant = explicitVariantForModel(pinnedModelOption, modelVariant);
    const runtime = harnesses.data?.harnesses.find((entry) => entry.id === providerId)?.runtime;
    // Until the runtime probe answers, the registry maximum stands in: the
    // harness can do at most this, and the probe can only take it away.
    const maximum = providerId ? harnessDefinition(providerId).maximumCapabilities : null;
    const canChangeModel = runtime?.capabilities.sessionModelChange.supported
      ?? maximum?.sessionModelChange ?? false;
    const canChangeVariant = runtime?.capabilities.sessionVariantChange.supported
      ?? maximum?.sessionVariantChange ?? false;
    const canChangeEffort = runtime?.capabilities.sessionEffortChange.supported
      ?? maximum?.sessionEffortChange ?? false;
    const selectionControlsDisabled = !sessionId || updateSession.isPending || Boolean(isRunning);
    const supportedPermissionModes = useMemo<PermissionMode[]>(
      () => supportedModesFor(providerId ?? DEFAULT_HARNESS, runtime?.capabilities.planMode.supported ?? false),
      [providerId, runtime?.capabilities.planMode.supported],
    );
    const resolvedEffort = effortForModel(
      providerId ?? DEFAULT_HARNESS,
      pinnedModelOption,
      effort,
    );

    const setPermissionMode = useCallback(
      (next: PermissionMode) => {
        if (!sessionId || isRunning) {
          setModeMenuOpen(false);
          return;
        }
        if (next === permissionMode) return;
        updateSession.mutate({ id: sessionId, permissionMode: next });
      },
      [isRunning, permissionMode, sessionId, updateSession],
    );

    const cycleMode = useCallback(() => {
      const currentIndex = supportedPermissionModes.indexOf(permissionMode);
      const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % supportedPermissionModes.length;
      setPermissionMode(supportedPermissionModes[nextIndex]!);
    }, [permissionMode, setPermissionMode, supportedPermissionModes]);

    // Model, effort, variant and speed go out together, so a chat never sits
    // between two of them. Set until the Home has them, and false when it refused.
    const modelChange = useRef<Promise<boolean> | null>(null);
    const changeModel = (change: ChatModelChange) => {
      if (!sessionId || Object.keys(change).length === 0) return;
      const saving = updateSession.mutateAsync({ id: sessionId, ...change }).then(() => true, error => {
        toast.error('Could not change the model', { description: apiErrorText(error) });
        return false;
      }).finally(() => { if (modelChange.current === saving) modelChange.current = null; });
      modelChange.current = saving;
    };

    const handleSend = useCallback(
      async (
        opts?: { viaVoice?: boolean; mode?: 'auto' | 'queue' | 'now'; sendAt?: string; repeat?: RepeatChoice },
      ) => {
        // A new chat is taking over with this draft in its box.
        if (sending || disabled || switchingProvider) return;
        // Clicking Send closes the model menu and saves its pick. The message
        // waits for that, or it would run on the model just left. If the save
        // fails the words stay in the box.
        if (modelChange.current) {
          setSending(true);
          const saved = await modelChange.current;
          setSending(false);
          if (!saved) return;
        }
        const editor = editorRef.current;
        const out = editor?.getMarkerOutput() ?? { text: '', attachments: [] };
        // A typed `#193` stays literal text — PR context only rides along
        // when the user explicitly picks a PR from the `@#` picker, which
        // inserts a chip that serializes to the full context line on its
        // own. No raw-number rewriting here, by design.
        const text = out.text.trim();
        // While the chat works, the message waits in its queue unless it's
        // sent now (docs/message-queue.md). Sent now, Claude takes it at its
        // next step and Codex steers the turn with it.
        if (!text) return;
        // Block while any attached file is still uploading. The button is
        // already disabled in this state, but Enter / Cmd+Enter can race
        // the upload round-trip — read the editor synchronously so we
        // catch it even before the disabled re-render lands.
        if (editor?.hasPendingUploads()) return;
        // `@scratchpad` shares the pad as this window has it at the press.
        // Until the pad has loaded there is nothing to take, so the message
        // stays in the box (docs/scratchpad.md).
        if (copyPad(text) === 'loading') {
          toast('The scratchpad is still loading', { description: 'Send again in a moment.' });
          return;
        }
        // Send is an interaction — mark read even if the user pasted and
        // sent without ever focusing the editor (the focus handler would
        // have missed that path).
        if (sessionId) markRead.mutate(sessionId);

        // Clear the editor synchronously so the textarea empties in the
        // same paint as the optimistic transcript bubble. Snapshot first
        // so a failed POST can restore the user's text + inline chips
        // exactly as they were typed.
        // Re-focus right after clearing so the user can type the next
        // message without clicking back into the textarea — Tiptap's
        // `clearContent` blurs the contenteditable in some cases.
        // A spoken message goes by itself, so it never takes the keyboard from
        // another field, or raises a phone's.
        const snapshot = editor?.snapshot() ?? null;
        const typingHere = !opts?.viaVoice || !!editor?.isFocused();
        if (editor) {
          editor.clear();
          cameBack.current = false;
          if (typingHere) editor.focus();
          setHasContent(false);
        }
        clearVoiceError();
        // The box stays open while a message goes, so what's been typed since is
        // kept, after what's put back. By then it may be another chat's, or gone.
        const putBack = () => {
          if (!snapshot || !editor) return;
          if (boxRef.current !== boxKey) {
            if (boxKey) changeChatDraft(boxKey, homeScope, personalDrafts, (doc) => appendDraft(snapshot.doc, doc));
            return;
          }
          const since = editor.snapshot();
          editor.restore(since ? { doc: appendDraft(snapshot.doc, since.doc) } : snapshot);
          cameBack.current = true;
          setHasContent(true);
        };

        // Repeat: picked from the send button's menu, or set from the + menu.
        // It becomes a schedule that sends this message into this chat.
        const repeat = queueAvailable && sessionId ? opts?.repeat ?? (opts?.sendAt ? undefined : armedRepeat ?? undefined) : undefined;
        if (repeat) {
          if (out.attachments.length > 0) {
            putBack();
            toast.error("A repeating message can't carry files yet", { description: 'Send the files once, then repeat the words.' });
            return;
          }
          // Each repeat goes out with nobody pressing Send, so none of them
          // could share the scratchpad as the person saw it (docs/scratchpad.md).
          if (text.includes('[[scratchpad]]')) {
            putBack();
            toast.error("A repeating message can't share the scratchpad", { description: 'Send it once, or take out @scratchpad to repeat it.' });
            return;
          }
          const wasArmedRepeat = !opts?.repeat;
          setSending(true);
          try {
            const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
            const { trigger } = await createTrigger.mutateAsync(chatRepeatInput(sessionId, text, repeat, zone));
            if (wasArmedRepeat) setArmedChoice(null);
            toast(`Repeats ${describeRepeat(repeat).toLowerCase()}`, {
              description: 'It shows in Up next above the message box.',
              action: {
                label: 'Undo',
                onClick: () => deleteTrigger.mutate(trigger.id, {
                  onSuccess: () => {
                    putBack();
                    if (wasArmedRepeat) setArmedChoice({ kind: 'repeat', repeat });
                  },
                }),
              },
            });
          } catch (error) {
            putBack();
            toast.error("Couldn't set that to repeat", { description: apiErrorText(error) });
          } finally {
            setSending(false);
          }
          return;
        }

        // Send later: picked from the send button's menu, or set from the + menu.
        const sendAt = queueAvailable ? opts?.sendAt ?? armedAt ?? undefined : undefined;
        // Set from the + menu: Undo arms the box again, as it was.
        const wasArmed = !opts?.sendAt && !!armedAt;
        const route = sendAt ? 'later' : composerSendRoute({ working: !!isRunning, limited, queueAvailable, takesMessagesMidTurn, persistent, byRi: doneByRi(text, harness) }, opts?.mode ?? 'auto');
        if (route !== 'send') {
          setSending(true);
          try {
            const input = queueInput({
              content: text,
              attachments: out.attachments,
              // The document itself, so Edit puts the chips back as they were.
              draft: (snapshot?.doc as Record<string, unknown> | undefined) ?? null,
              sendNow: route === 'queue-and-send-now',
              sendAt,
            });
            await queueMessage.mutateAsync(input);
            if (sendAt) {
              setArmedAt(null);
              toast(`Sends ${whenSentence(sendAt)}`, {
                action: {
                  label: 'Undo',
                  onClick: () => {
                    // Back in the box as it was, if it hasn't gone yet.
                    removeQueued.mutate({ ...input, attachments: input.attachments ?? [], createdAt: new Date().toISOString(), sendAt, automatic: false, waitsForLimit: false }, {
                      onSuccess: (removed) => {
                        if (!removed) return;
                        const editor = editorRef.current;
                        if (!editor) return;
                        const doc = removed.draft ?? textToDocJSON(removed.content);
                        const current = editor.snapshot();
                        editor.restore({ doc: current ? appendDraft(current.doc, doc) : doc });
                        setHasContent(true);
                        if (wasArmed) setArmedAt(sendAt);
                      },
                    });
                  },
                },
              });
            }
          } catch {
            // The hook said why. Put the message back to try again.
            putBack();
          } finally {
            setSending(false);
          }
          return;
        }

        setSending(true);
        try {
          await onSend(text, {
            viaVoice: opts?.viaVoice,
            attachments: out.attachments.length > 0 ? out.attachments : undefined,
          });
          // The send just bumped this skill's usage server-side. Refetch so it
          // floats immediately instead of after the 30s staleTime — using a
          // skill and watching the menu not notice is exactly the kind of lag
          // that makes ranking feel arbitrary.
          if (sessionId && invokedSkillNames(text).length > 0) {
            queryClient.invalidateQueries({ queryKey: slashCommandsKey(sessionId) });
          }
        } catch (err) {
          // Round-trip failed (network, 500, a refused send, etc.). Put
          // the user's content back so they can correct and retry. In a
          // chat its bubble stays too, with a Retry, so once they're typing
          // or speaking the next message there, that one is left alone.
          const writing = boxRef.current === boxKey && editor && (!editor.isEmpty() || editor.dictation.active());
          if (!sessionId || !writing) putBack();
          throw err;
        } finally {
          setSending(false);
        }
      },
      [sending, disabled, switchingProvider, onSend, clearVoiceError, sessionId, boxKey, homeScope, personalDrafts, markRead, queryClient, isRunning, limited, queueAvailable, takesMessagesMidTurn, persistent, harness, queueMessage, copyPad, armedAt, armedRepeat, setArmedAt, setArmedChoice, removeQueued, createTrigger, deleteTrigger],
    );

    /**
     * Edit a queued message: it leaves the queue and comes back into the box,
     * after anything already typed there. One that has gone already stays
     * where it is, and the person is told.
     */
    const editQueued = useCallback(async (message: QueuedMessage) => {
      let removed: QueuedMessage | null;
      try { removed = await removeQueued.mutateAsync(message); } catch { return; }
      if (!removed) {
        toast('That message was sent already.');
        return;
      }
      const editor = editorRef.current;
      if (!editor) return;
      const doc = removed.draft ?? textToDocJSON(removed.content);
      const current = editor.snapshot();
      editor.restore({ doc: current ? appendDraft(current.doc, doc) : doc });
      setHasContent(true);
      // A scheduled message keeps its time: the box is armed with it again.
      if (removed.sendAt && Date.parse(removed.sendAt) > Date.now()) setArmedAt(removed.sendAt);
    }, [removeQueued, setArmedAt]);

    // Straight to the agent, whatever the box holds or is set to send later.
    const resumeGoal = async () => {
      setSending(true);
      try { await onSend(RESUME_GOAL_MESSAGE); }
      catch { /* The send said why. */ }
      finally { setSending(false); }
    };

    /** The goal comes back into the box as the command that sets it, after anything already typed. */
    const editGoal = useCallback(() => {
      const editor = editorRef.current;
      if (!editor || !goal) return;
      const doc = textToDocJSON(editGoalMessage(goal));
      const current = editor.snapshot();
      // The command only works at the start of a message.
      editor.restore({ doc: current ? appendDraft(doc, current.doc) : doc });
      editor.focus({ end: true });
      setHasContent(true);
    }, [goal]);

    // What connected apps attached to the next message, one group per app.
    const contextGroups = useConnectedContextGroups(sessionId || null);

    // Voice → the draft. The words show at the caret's place while they're
    // spoken, drawn beside the draft rather than in it, so typing goes on
    // around them. The finished text goes in there once. Then the box is
    // sent as it stands when auto-send is on or Enter asked for it, but
    // never when the recording ended without the person. A canceled one
    // never arrives. With a file still on its way up, it goes once that's
    // there, unless the person takes the box back. A file that fails, before
    // or after the words are in, leaves the sending to them. So does a message
    // that came back.
    const voiceActive = voice.isRecording || voice.isTranscribing;
    const sendWhenSpoken = useRef<'auto' | 'now' | null>(null);
    const [sendWhenUploaded, setSendWhenUploaded] = useState<'auto' | 'now' | null>(null);
    const failedUploads = useRef(0);
    const { transcript, transcriptComplete, clearTranscript, cancelRecording, failed } = voice;
    useLayoutEffect(() => {
      if (!voice.isRecording) return;
      sendWhenSpoken.current = null;
      setSendWhenUploaded(null);
      if (editorRef.current?.isEmpty()) cameBack.current = false;
      failedUploads.current = editorRef.current?.failedUploads() ?? 0;
      editorRef.current?.dictation.start();
    }, [voice.isRecording]);
    // With no words to show yet, their place says they're coming.
    const placeText = voice.liveText || (voice.isTranscribing ? 'Transcribing…' : '');
    useLayoutEffect(() => { if (voiceActive || failed) editorRef.current?.dictation.show(voiceActive ? placeText : ''); }, [voiceActive, failed, placeText]);
    useLayoutEffect(() => {
      if (!transcript || voiceActive) return;
      clearTranscript();
      const editor = editorRef.current;
      if (!editor?.dictation.finish(transcript)) return;
      setHasContent(true);
      const mode = sendWhenSpoken.current ?? (autoSend ? 'auto' : null);
      if (!transcriptComplete || !mode || cameBack.current || editor.failedUploads() !== failedUploads.current) return;
      if (editor.hasPendingUploads()) setSendWhenUploaded(mode);
      else void handleSend({ viaVoice: true, mode });
    }, [transcript, transcriptComplete, clearTranscript, voiceActive, autoSend, handleSend]);
    useEffect(() => {
      const editor = editorRef.current;
      if (!sendWhenUploaded || hasPendingUploads || !editor || editor.hasPendingUploads()) return;
      setSendWhenUploaded(null);
      if (!cameBack.current && editor.failedUploads() === failedUploads.current) void handleSend({ viaVoice: true, mode: sendWhenUploaded });
    }, [sendWhenUploaded, hasPendingUploads, handleSend]);
    useEffect(() => () => setSendWhenUploaded(null), [sessionId]);
    /** The person is in the box: it's read, and it's theirs to send. */
    const engage = () => { readOnEngage(); setSendWhenUploaded(null); };
    // Canceled, or nothing was heard. After a failure its place is kept for the next try.
    useLayoutEffect(() => { if (!voiceActive && !failed && !transcript) editorRef.current?.dictation.cancel(); }, [voiceActive, failed, transcript]);

    /** Enter ends a recording and sends once its words are in. */
    const handleSubmitKey = (key: SubmitKey) => {
      if (voiceActive) {
        sendWhenSpoken.current = key === 'mod-enter' ? 'now' : 'auto';
        cameBack.current = false; // They've seen it, and said to send it.
        if (voice.isRecording) voice.stopRecording();
        return;
      }
      void handleSend({ mode: key === 'mod-enter' ? 'now' : 'auto' });
    };

    const handleEditorBackspaceOnEmpty = useCallback(() => {
      // No-op for execution composer — the coordinator may use this
      // to drop a stale chip from a parallel attachment list. Wired
      // through so the editor doesn't swallow the keystroke.
    }, []);

    // Shift+Tab cycles permission mode. Lives at the wrapper level so
    // the contenteditable editor can't swallow it (a Tiptap keymap would
    // also work but binding here keeps the responsibility inside the
    // composer module).
    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Tab' && e.shiftKey && !isRunning) {
        e.preventDefault();
        cycleMode();
      }
    };

    const handleStop = useCallback(async () => {
      if (!onStop || stopping) return;
      setStopping(true);
      try {
        await onStop();
      } finally {
        setStopping(false);
      }
    }, [onStop, stopping]);

    const canSend = hasContent && !sending && !disabled && !switchingProvider && !hasPendingUploads;
    // While recording it's how to stop, whatever has become of the provider since.
    const showVoiceButton = voice.isSupported || voiceActive;
    // Send/Stop button slot:
    //   has text   → Send (even mid-turn; the harness queues internally)
    //   no text + running → Stop
    //   no text + idle    → disabled Send
    // The send button is no longer gated on `isRunning`; concurrent
    // sends are handled by Claude's mid-turn drain and Codex's same-turn
    // merge. The route always POSTs immediately.
    const showStopButton = !!isRunning && !!onStop && !hasContent;

    const setMode = (next: PermissionMode) => {
      setModeMenuOpen(false);
      setPermissionMode(next);
    };

    // Status line below the composer — voice / error / disabled / helper.
    // Transcribing shows inside the composer, where the words will be.
    // Voice unavailability moves to a quiet muted mic button in the toolbar so
    // it never takes permanent lines below every chat box.
    const statusLine = voice.isRecording
      ? voice.isStarting ? 'Starting the microphone…' : voice.nearLimit ? 'Recording, and it ends by itself in less than a minute' : voice.wordsLater ?? 'Recording, tap stop when you’re done'
      : voice.isTranscribing
        ? null
        : voice.error
          ? voice.error
          : disabled && disabledReason
            ? disabledReason
            : hasPendingUploads
              ? 'Waiting for upload to finish…'
              : !disabled && helperText
                ? helperText
                : null;
    const statusIsError = !!voice.error;

    // The "⌘I to focus" nudge: an empty, idle composer that ⌘I would reach.
    const showFocusHint = !voiceActive && !disabled && !hasContent && !editorFocused && hotkeyTarget;
    /**
     * Send later before the message is written (the + menu, or the send
     * arrow with an empty box): the box takes the time, and Enter sends it
     * then. A repeat with nothing written starts from the usual check-in.
     */
    const armSendLater = (choice: SendLaterChoice) => {
      setArmedChoice(choice);
      const editor = editorRef.current;
      if (choice.kind === 'repeat' && editor && !hasContent) {
        editor.insertTextAtCursor(CHECK_IN_MESSAGE);
        setHasContent(true);
      }
      editor?.focus();
    };
    const queueStripProps = {
      messages: queued,
      working: !!isRunning,
      sendNowStopsTurn: !takesMessagesMidTurn,
      busyId: sendQueuedNow.isPending ? sendQueuedNow.variables?.id : null,
      onSendNow: (message: QueuedMessage) => sendQueuedNow.mutate(message),
      onEdit: (message: QueuedMessage) => void editQueued(message),
      onDelete: (message: QueuedMessage) => removeQueued.mutate(message),
      onReschedule: (message: QueuedMessage, at: Date) => rescheduleQueued.mutate({ message, sendAt: at.toISOString() }),
      schedules: upNextSchedules,
      onPauseSchedule: pauseSchedule,
      onRepeatSchedule: (schedule: UpNextSchedule, repeat: RepeatChoice) => updateTrigger.mutate({
        id: schedule.id,
        kind: repeat.kind,
        intervalSeconds: repeat.kind === 'every' ? repeat.intervalSeconds : null,
        cronExpression: repeat.kind === 'cron' ? repeat.cronExpression : null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      }, { onError: scheduleFailed }),
      onMoveCheckIn: (schedule: UpNextSchedule, at: Date) => updateTrigger.mutate({ id: schedule.id, runAt: at.toISOString() }, { onError: scheduleFailed }),
      onEditSchedule: (schedule: UpNextSchedule) => openSchedulesWindow({ triggerId: schedule.id }),
      onDeleteSchedule: (schedule: UpNextSchedule) => deleteTrigger.mutate(schedule.id, { onError: scheduleFailed }),
      limit: limited ? chatLimit : null,
    };

    const goalStrip = (
      <GoalStrip
        goal={goal}
        working={!!isRunning}
        resumesAt={limited ? limitWaitUntil : null}
        busy={stopping || sending}
        onPause={onStop ? () => void handleStop() : undefined}
        onResume={() => void resumeGoal()}
        onEdit={editGoal}
        onClear={() => clearGoal.mutate()}
        presentation={isPhone ? 'pill' : 'strip'}
      />
    );

    return (
      <div className="flex-shrink-0" onKeyDown={handleKeyDown}>
        {isPhone ? (
          <MobileStatusShelf hidden={keyboardOpen}>
            {mobileShelfStart}
            {goalStrip}
            {queueAvailable && (
              <MessageQueueStrip
                {...queueStripProps}
                onSendNow={(message) => queueStripProps.onSendNow(message as QueuedMessage)}
                onEdit={(message) => queueStripProps.onEdit(message as QueuedMessage)}
                onDelete={(message) => queueStripProps.onDelete(message as QueuedMessage)}
                onReschedule={(message, at) => queueStripProps.onReschedule(message as QueuedMessage, at)}
                presentation="pill"
              />
            )}
            <CoordinationControls sessionId={sessionId} presentation="pill" />
            {mobileShelfEnd}
          </MobileStatusShelf>
        ) : (<>
          {goalStrip}
          {queueAvailable && (
            <MessageQueueStrip
              {...queueStripProps}
              onSendNow={(message) => queueStripProps.onSendNow(message as QueuedMessage)}
              onEdit={(message) => queueStripProps.onEdit(message as QueuedMessage)}
              onDelete={(message) => queueStripProps.onDelete(message as QueuedMessage)}
              onReschedule={(message, at) => queueStripProps.onReschedule(message as QueuedMessage, at)}
            />
          )}
        </>)}
        {/* No top padding: a band of solid background above the card would
            cut scrolling transcript text off short of the card's edge. */}
        <ChatComposer disabled={disabled && !showStopButton} hint="⇧⇥ to cycle modes" status={statusLine} statusIsError={statusIsError} reserveStatus={voiceActive}>
            {externalConversation && <p className="break-words px-3 pt-2 text-xs text-muted-foreground" role="status">
              {externalConversation.provider === 'slack' ? 'Slack' : 'Buzz'} · {externalConversation.name} · {externalConversation.enabled ? `Shared with ${externalConversation.channelId}. Messages and replies return there.` : 'External delivery is paused.'}
              {externalConversation.team && ' Visible to the Ri team.'}
            </p>}
            <CoordinationControls sessionId={sessionId} presentation={isPhone ? 'approvals-only' : 'band'} />
            {armedChoice && (
              // Send later from the + menu: the next message goes at this time, or on repeat.
              <div data-slot="composer-band" className="flex items-center gap-2">
                {armedRepeat ? <Repeat size={13} aria-hidden className="shrink-0" /> : <ClockArrowUp size={13} aria-hidden className="shrink-0" />}
                <span className="min-w-0 flex-1 truncate">
                  {armedRepeat
                    ? <>Repeats <span className="font-medium text-foreground">{describeRepeat(armedRepeat).toLowerCase()}</span></>
                    : <>Sends <span className="font-medium text-foreground">{whenSentence(armedAt!)}</span></>}
                </span>
                <Popover open={changingArmedAt} onOpenChange={setChangingArmedAt}>
                  <PopoverTrigger asChild>
                    <Button type="button" size="xs" variant="ghost">Change</Button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="end" padding="xs" className="w-72">
                    <SendLaterPicker
                      limit={limited ? chatLimit : null}
                      touch={touchFirst}
                      autoFocus={!touchFirst}
                      startOn={armedRepeat ? 'repeat' : 'once'}
                      onPick={(at) => {
                        setChangingArmedAt(false);
                        setArmedAt(at.toISOString());
                        editorRef.current?.focus();
                      }}
                      onRepeat={(repeat) => {
                        setChangingArmedAt(false);
                        setArmedChoice({ kind: 'repeat', repeat });
                        editorRef.current?.focus();
                      }}
                    />
                  </PopoverContent>
                </Popover>
                <IconButton type="button" size="xs" variant="ghost" label="Send normally instead" onClick={() => { setArmedAt(null); editorRef.current?.focus(); }}>
                  <X size={12} />
                </IconButton>
              </div>
            )}
            {failed && (
              // What was said is kept until it's transcribed or let go.
              <div data-slot="composer-band" data-voice-failed role="alert" className="flex items-center gap-2">
                <MicOff size={13} aria-hidden className="shrink-0" />
                <span className="min-w-0 flex-1">Your recording is kept, but it isn’t text yet. {failed}</span>
                <Button type="button" size="xs" variant="secondary" onClick={voice.retryRecording}>Try again</Button>
                <Button type="button" size="xs" variant="ghost" onClick={cancelRecording}>Discard</Button>
              </div>
            )}
            {/* Top: rich editor. It stays while someone speaks, with their
              words at the caret's place, so they can go on typing. Native
              contenteditable auto-grows; max-height + overflow keep tall
              pastes scrollable.

              Wrapper is `position: relative` so the focus-hotkey nudge
              can float in the top-right at the placeholder's baseline.
              React's onFocus/onBlur bubble from the contenteditable so
              we can flip `editorFocused` here without threading a
              second callback through ChatInputEditor. */}
            <AppContextStrip groups={contextGroups} onRemove={(viewId) => contextGroups.find(group => group.viewId === viewId)?.remove()} />
            {appPrompts.dialog}
            <div
              className="relative"
              onFocus={() => setEditorFocused(true)}
              onBlur={() => setEditorFocused(false)}
              onPointerDown={engage}
              onInput={engage}
              onPaste={engage}
            >
                <ChatInputEditor
                  sourceChatId={sessionId ?? undefined}
                  ref={editorRef}
                  placeholder={voiceActive
                    ? voice.live === null ? 'Your words appear here' : voice.live ? 'Your words appear here as you speak' : 'Your words appear here when you stop'
                    : armedRepeat
                    ? `Write the message to send ${describeRepeat(armedRepeat).toLowerCase()}`
                    : armedAt
                    ? `Write the message to send ${whenSentence(armedAt)}`
                    : limited && !isRunning && chatLimit
                      ? limitPlaceholder(engineName(chatLimit.harness), chatLimit.resetAt ?? limitWaitUntil!)
                      : persistent ? PERSISTENT_PLACEHOLDER
                      : queueing ? queuePlaceholder(touchFirst) : placeholder ?? DEFAULT_COMPOSER_PLACEHOLDER}
                  // The placeholder wraps short of the focus hint rather than
                  // under it, in the composer ⌘I reaches. Held while focused
                  // too (the hint hides then), so nothing reflows on click.
                  // Typed text keeps the full width.
                  className={hotkeyTarget ? FOCUS_HINT_CLEARANCE : undefined}
                  // Don't disable the editor while `sending` — the
                  // user can queue the next message during the POST
                  // round-trip (concurrent send is supported all the
                  // way through). The Send button itself shows a
                  // spinner via `sending`, which is enough feedback.
                  // Disabling here would also blur the contenteditable
                  // and defeat the post-send refocus.
                  disabled={disabled}
                  onContentChange={setHasContent}
                  onPendingUploadsChange={setHasPendingUploads}
                  onSubmit={handleSubmitKey}
                  onBackspaceOnEmpty={handleEditorBackspaceOnEmpty}
                  onHotkeyTargetChange={setHotkeyTarget}
                  slashCommands={slashCommands}
                  onAppPrompt={appPrompts.onAppPrompt}
                  onSlashMenuOpen={appPrompts.refresh}
                  slashCommandsLoading={Boolean(sessionId) && slashCommandsQuery.isLoading}
                  mentionFiles={mentionFiles}
                  mentionReferenceFolders={mentionReferenceFolders}
                  loadReferenceTree={loadReferenceTree}
                  searchMentionEntities={searchMentionEntities}
                  mentionAgents={mentionAgents}
                  mentionScratchpad={inWorkstream}
                  prs={prMentions}
                  issues={issueMentions}
                  draftKey={boxKey}
                  history={messageHistory}
                />
              {/* Floating focus hint — only when the editor is the empty
                "placeholder" state, mirroring the placeholder's tone. */}
              {showFocusHint && (
                <span className="pointer-events-none absolute top-1.5 right-2.5 hidden sm:flex items-center gap-1 text-[10px] text-muted-foreground/50">
                  <kbd className="px-1 py-0.5 bg-muted/60 rounded text-[9px] font-sans">
                    {HOTKEYS.focusChatInput.label}
                  </kbd>
                  <span>to focus</span>
                </span>
              )}
            </div>

            {/* Bottom toolbar. Two layouts behind the same flex row so
              vertical height stays steady:
                · idle  : [+][mode]  ………  [model][effort][context][mic][send]
                · voice : [waveform, then a spinner]  [auto-send labeled toggle][Cancel][stop]
              The voice layout holds from the mic until the transcript
              arrives, fails or is canceled, so Cancel never moves: after
              Stop its neighbor just goes quiet. While recording the
              pre-send controls are out of context (you can't change
              model mid-record meaningfully), so we hide them and surface
              auto-send labeled clearly so the user knows what hitting
              Stop will do. */}
            <ComposerControls rowRef={controlsRow} touch={touchFirst}>{modeIconOnly => <>
              {voiceActive ? (
                // What the microphone is doing, then the recording cluster
                // (Auto-send + X + stop) as one unit on the right. A phone
                // has room for the picture but not its label.
                <div className="@container flex min-w-0 flex-1 items-center px-1.5 text-[13px]">
                  {voice.isTranscribing ? (
                    <span role="status" data-voice-transcribing className="flex items-center gap-2 text-foreground">
                      <Loader2 size={14} className="flex-shrink-0 animate-spin text-muted-foreground" aria-hidden />
                      <span className="sr-only">Transcribing…</span>
                      {voice.liveText && <span aria-hidden className="hidden @min-[100px]:inline">Finishing…</span>}
                    </span>
                  ) : voice.stream ? (
                    <LiveWaveform
                      active
                      height={24}
                      barWidth={2}
                      barGap={1}
                      barRadius={1}
                      sensitivity={1.2}
                      mode="static"
                      fadeEdges
                      className="min-w-0 flex-1 text-destructive"
                      stream={voice.stream}
                    />
                  ) : (
                    // Browser speech has no audio of its own to draw.
                    <span role="status" className="flex items-center gap-2 text-muted-foreground">
                      <Mic size={14} className="flex-shrink-0 animate-pulse text-destructive" aria-hidden />
                      <span className="sr-only">{voice.isStarting ? 'Starting the microphone…' : 'Listening…'}</span>
                      <span aria-hidden className="hidden @min-[100px]:inline">{voice.isStarting ? 'Starting…' : 'Listening…'}</span>
                    </span>
                  )}
                </div>
              ) : (
                <>
                  {/* ─── Left: add · mode ─────────────────── */}
                  <ChatAddMenu
                    sessionId={sessionId}
                    history={sentHistory}
                    onSendLater={queueAvailable ? armSendLater : undefined}
                    editor={editorRef}
                    onPick={(file) => {
                      void editorRef.current?.uploadFile(file);
                    }}
                    disabled={disabled}
                    skills={(slashCommandsQuery.data?.commands.length ?? 0) > 0}
                  />
                  {leadingActions}

                  <ModePicker
                    iconOnly={modeIconOnly}
                    size={touchFirst ? "touch" : "compact"}
                    open={modeMenuOpen}
                    onOpenChange={setModeMenuOpen}
                    current={permissionMode}
                    options={supportedPermissionModes}
                    harness={providerId}
                    onSelect={setMode}
                    disabled={selectionControlsDisabled}
                  />

                  <div className="flex-1" />

                  {/* Model, effort, variant and speed share one menu. */}
                  <ComposerProviderMenu
                    rowRef={controlsRow}
                    // A pick belongs to the chat it was made in.
                    key={sessionId}
                    size={touchFirst ? "touch" : "compact"}
                    open={modelMenuOpen}
                    onOpenChange={setModelMenuOpen}
                    currentProvider={providerId ?? DEFAULT_HARNESS}
                    model={explicitModel}
                    fallbackLabel={displayModelLabel}
                    variant={explicitVariant}
                    effort={resolvedEffort}
                    serviceTier={serviceTier}
                    ultracode={ultracode}
                    onChange={changeModel}
                    onSwitchProvider={onSwitchProvider ? (next) => {
                      onSwitchProvider(next, editorRef.current?.snapshot() ?? null);
                    } : undefined}
                    canChangeModel={canChangeModel}
                    canChangeEffort={canChangeEffort}
                    canChangeVariant={canChangeVariant}
                    running={Boolean(isRunning)}
                    isEmpty={sessionEvents?.length === 0 && !isRunning && !sending}
                    switching={switchingProvider}
                    disabled={!sessionId || updateSession.isPending}
                  />

                  {sessionMeta.contextUsedFraction != null && (
                    <ContextRing fraction={sessionMeta.contextUsedFraction} />
                  )}
                </>
              )}

              {voiceActive && (
                <AutoSendSwitch
                  on={autoSend}
                  onToggle={toggleAutoSend}
                  disabled={updateUserState.isPending}
                />
              )}

              {voiceActive && (
                <Tip label={voice.isTranscribing ? 'Stop transcribing and discard it' : 'Discard this recording'}>
                  <Button
                    type="button"
                    onClick={voice.cancelRecording}
                    variant="ghost"
                    size={touchFirst ? "touch" : "sm"}
                    data-voice-cancel
                  >
                    <X size={13} />
                    Cancel
                  </Button>
                </Tip>
              )}

              {showVoiceButton ? (
                  <IconButton
                    type="button"
                    onClick={voice.toggleRecording}
                    onPointerEnter={voice.prepare}
                    // A kept recording is tried again or discarded before the next.
                    disabled={voice.isTranscribing || !!failed || disabled}
                    label={voice.isRecording ? 'Stop recording' : voice.isTranscribing ? 'Recording stopped' : 'Voice input'}
                    tooltip={voice.isRecording
                      ? 'Stop recording (transcribe)'
                      : voice.isTranscribing
                        ? 'Transcribing what you said'
                        : `Voice input${voice.provider === 'local' ? ' (Parakeet)' : ''}`}
                    variant={voice.isRecording ? "destructive" : "ghost"}
                    pressed={voice.isRecording}
                    size={touchFirst ? "touch" : "sm"}
                    tone={voice.isRecording ? "danger" : "neutral"}
                  >
                    {voiceActive ? (
                      <Square size={11} className="fill-current" />
                    ) : (
                      <Mic size={13} />
                    )}
                  </IconButton>
              ) : !voiceActive && voice.needsModel ? (
                  <VoiceSetup trigger={(progress) => (
                    <IconButton
                      type="button"
                      disabled={disabled}
                      label={progress === null ? 'Set up voice' : `Getting voice ready, ${Math.floor(progress * 100)}%`}
                      variant="ghost"
                      size={touchFirst ? 'touch' : 'sm'}
                    >
                      {progress === null ? <Mic size={13} /> : <Download size={13} className="animate-pulse" />}
                    </IconButton>
                  )} />
              ) : !voiceActive && voice.unsupportedReason ? (
                  <VoiceUnavailableButton reason={voice.unsupportedReason} touch={touchFirst} disabled={disabled} />
              ) : null}

              {/* Send hides from the mic until the transcript is in —
                nothing to send before then. Stop owns the slot during a
                turn-in-flight via showStopButton (unchanged). */}
              {showStopButton ? (
                  <IconButton
                    type="button"
                    onClick={handleStop}
                    disabled={stopping}
                    label="Stop agent"
                    tooltip="Stop agent"
                    variant="ghost"
                    size={touchFirst ? "touch" : "sm"}
                    className="flex items-center justify-center"
                  >
                    {stopping ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Square size={10} className="fill-current" />
                    )}
                  </IconButton>
              ) : !voiceActive && armedChoice ? (
                  // Set from the + menu: the button schedules for the band's time, or sets the repeat.
                  <IconButton
                    type="button"
                    onClick={() => handleSend()}
                    disabled={!canSend}
                    label={armedRepeat ? `Repeat ${describeRepeat(armedRepeat).toLowerCase()}` : `Schedule for ${whenSentence(armedAt!)}`}
                    tooltip={hasPendingUploads ? 'Waiting for upload to finish…' : armedRepeat ? `Repeats ${describeRepeat(armedRepeat).toLowerCase()}` : `Sends ${whenSentence(armedAt!)}`}
                    shortcut={hasPendingUploads ? undefined : touchFirst ? HOTKEYS.sendMessageAnywhere.label : HOTKEYS.sendMessage.label}
                    variant="primary"
                    tone="working"
                    size={touchFirst ? "touch" : "sm"}
                  >
                    {sending ? <Loader2 size={13} className="animate-spin" /> : armedRepeat ? <Repeat size={13} /> : <ClockArrowUp size={13} />}
                  </IconButton>
              ) : !voiceActive ? (
                  <ComposerSendControl
                    state={isRunning && queueAvailable ? (persistent ? 'persistent' : 'working') : queueing ? 'waiting' : 'idle'}
                    canSend={canSend}
                    sending={sending}
                    touch={touchFirst}
                    hasPendingUploads={hasPendingUploads}
                    takesMessagesMidTurn={takesMessagesMidTurn}
                    limit={limited ? chatLimit : null}
                    waitUntil={limitWaitUntil}
                    onSend={(mode) => handleSend({ mode })}
                    onSendLater={queueAvailable ? (choice) => (canSend
                      ? handleSend(choice.kind === 'once' ? { sendAt: choice.at.toISOString() } : { repeat: choice.repeat })
                      : armSendLater(choice)) : undefined}
                    history={sentHistory}
                  />
              ) : null}
            </>}</ComposerControls>
        </ChatComposer>
      </div>
    );
  },
);

// ─── VoiceUnavailableButton ───────────────────────────────────

/**
 * Quiet muted mic button shown when voice can't be used here, and downloading a
 * model wouldn't change that (`VoiceSetup` is for when it would). Opening it
 * explains why and links to Voice settings, without taxing every chat box with
 * permanent warning copy underneath.
 */
function VoiceUnavailableButton({
  reason,
  touch,
  disabled,
}: {
  reason: string;
  touch: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          disabled={disabled}
          label="Voice unavailable"
          tooltip="Voice unavailable"
          variant="ghost"
          size={touch ? 'touch' : 'sm'}
        >
          <MicOff size={13} className="opacity-60" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" padding="md" className="w-72 max-w-[calc(100vw-1.5rem)] space-y-2.5">
        <div className="space-y-1">
          <div className="text-[12.5px] font-semibold text-foreground">Voice unavailable</div>
          <p className="text-[12px] leading-snug text-muted-foreground">{reason}</p>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setOpen(false);
              openSettings('voice');
            }}
          >
            Voice settings
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── ModePicker ───────────────────────────────────────────────

interface ModePickerProps {
  iconOnly?: boolean;
  size?: "compact" | "touch";
  harness: ProviderId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: PermissionMode;
  options: PermissionMode[];
  onSelect: (mode: PermissionMode) => void;
  disabled?: boolean;
}

function ModePicker({ iconOnly, size = "compact", harness, open, onOpenChange, current, options, onSelect, disabled }: ModePickerProps) {
  const descriptionFor = (mode: PermissionMode) => harness === 'antigravity' && mode === 'plan'
    ? 'Ask the CLI to plan before making changes. Uses its configured tool policies.'
    : PERMISSION_MODE_META[mode].description;
  const meta = PERMISSION_MODE_META[current];
  const Icon = meta.Icon;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Tip label={`${meta.title}: ${descriptionFor(current)}`}>
          <ChipButton
            type="button"
            disabled={disabled}
            variant="secondary"
            size={size}
            tone="mode"
            mode={current}
            label={meta.shortTitle}
            iconOnly={iconOnly && current === 'auto_all'}
            data-composer-mode
          >
            <Icon size={11} />
          </ChipButton>
        </Tip>
      </PopoverTrigger>
      <PopoverContent padding="xs" align="start" sideOffset={6} className="w-72">
        <div className="px-2 py-1.5 text-[10px] text-muted-foreground/70 font-semibold">
          Permission mode
        </div>
        <HarnessPermissionNotice harness={harness} />
        {options.map((m) => {
          const mm = PERMISSION_MODE_META[m];
          const ItemIcon = mm.Icon;
          const active = m === current;
          return (
            <MenuAction selected={!!((active))} density="compact"
              key={m}
              type="button"
              onClick={() => onSelect(m)}
              className="w-full flex items-start gap-2.5 text-left"
            >
              <div className="w-4 h-4 mt-0.5 flex items-center justify-center shrink-0">
                {active ? (
                  <Check size={12} className="text-primary" strokeWidth={3} />
                ) : (
                  <ItemIcon size={12} className={mm.classes.text} />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className={cn('text-[12px] font-medium', mm.classes.text)}>{mm.title}</div>
                <div className="text-[10.5px] text-muted-foreground/80 mt-0.5 leading-snug">
                  {descriptionFor(m)}
                </div>
              </div>
            </MenuAction>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

// ─── AutoSendSwitch ──────────────────────────────────────────
//
// Labeled iOS-style switch. Lives in the toolbar's left slot while
// recording so it's clearly voice-related and easy to flip without
// breaking the recording state. Mirrors the coordinator chat's
// VoiceSentBadge popover toggle.

function AutoSendSwitch({
  on,
  onToggle,
  disabled,
}: {
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <Tip
      label={
        on
          ? 'Auto-send voice transcripts (click to turn off)'
          : 'Hold transcripts in the textarea (click to auto-send)'
      }
    >
      <label className="inline-flex items-center gap-2 text-[10.5px] text-t3">
        <Switch checked={on} onCheckedChange={onToggle} disabled={disabled} aria-label="Auto-send" />
        <span>Auto-send</span>
      </label>
    </Tip>
  );
}

// ─── ContextRing ───────────────────────────────────────────────
//
// Small SVG ring that fills clockwise as the latest turn's input
// tokens approach the model's context cap. Tints amber > 70%, red > 90%.

function ContextRing({ fraction }: { fraction: number }) {
  const pct = Math.round(fraction * 100);
  const r = 5;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - fraction);
  const tone =
    fraction > 0.9 ? 'text-destructive' : fraction > 0.7 ? 'text-amber-500' : 'text-primary/70';

  return (
    <Tip label={`Context: ${pct}% of last turn's input vs. model cap`}>
      <span
        className="inline-flex items-center gap-1"
      >
        <svg width={14} height={14} viewBox="0 0 14 14" className={tone}>
          <circle
            cx={7}
            cy={7}
            r={r}
            className="stroke-muted-foreground/25"
            strokeWidth={2}
            fill="none"
          />
          <circle
            cx={7}
            cy={7}
            r={r}
            stroke="currentColor"
            strokeWidth={2}
            fill="none"
            strokeDasharray={c}
            strokeDashoffset={offset}
            strokeLinecap="round"
            transform="rotate(-90 7 7)"
          />
        </svg>
        <span className="tabular-nums">{pct}%</span>
      </span>
    </Tip>
  );
}
