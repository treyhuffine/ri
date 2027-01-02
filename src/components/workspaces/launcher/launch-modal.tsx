'use client';
import { DialogPrimitive } from '@/components/system/dialog';
import { Callout } from '@/components/system/callout';

import { StatusBadge } from '@/components/system/status-badge';

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { WorkspacePicker } from '@/components/workspaces/workspace-picker';

import { useHomeDocumentScope, useHomeStorageScope, useOptionalHomeContext } from '@/components/home/home-context';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { LaunchAudience } from './launch-audience';
import { useDefaultSelection } from '@/hooks/use-default-selection';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useVisualViewportBottom } from '@/hooks/use-visual-viewport-bottom';

import { ComposerMentionRows } from '@/components/chat-ui/add-menu/composer-mention-rows';
import { useLaunchPicker } from '@/hooks/use-launch-picker';
import { ComposerAddMenu } from '@/components/chat-ui/add-menu/composer-add-menu';
import { ChatDropZone } from '@/components/chat/editor/chat-drop-zone';
import {
	ChatInputEditor,
	type ChatInputEditorHandle,
} from '@/components/chat/editor/chat-input-editor';
import { useWorkNavigation } from '@/contexts/work-context';
import type { DefaultEffortLevel, EffortLevel } from '@/db/types';
import { useRunsOnSeveralDevices } from '@/hooks/use-devices';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useLaunchSlashCommands } from '@/hooks/use-slash-commands';
import { onEngage, useSpokenDraft } from '@/hooks/use-spoken-draft';
import { useUpdateUserState, useUserState } from '@/hooks/use-user-state';
import { useVoiceInput } from '@/hooks/use-voice-input';
import { addToChatDraft, markCameBack, putBackDraft } from '@/components/chat/editor/draft-storage';
import { textToDocJSON } from '@/components/chat/editor/history-recall';
import { appendDraft } from '@/components/executions/composer-send-route';
import { KeptRecording, recordingNote, SpeakButton, SpeakingControls, spokenPlaceholder } from '@/components/voice/speak-controls';
import { useMentionAgents, useRunOn, useSetDefaultDevice, useWorkspaceIssues, useWorkspacePRs, useWorkspaces } from '@/hooks/use-workspaces';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { useLoadReferenceTree, useReferenceFolders } from '@/hooks/use-reference-folders';
import type { ReferenceFolderMentionItem } from '@/components/chat/editor/mention-menu/types';
import { apiErrorText } from '@/lib/api/client';
import { sessionsApi } from '@/lib/api/sessions';
import { tasksApi } from '@/lib/api/tasks';
import { workspacesApi } from '@/lib/api/workspaces';
import {
	applyPick,
	canLaunch,
	composePrompt,
	continuationOf,
	readLaunchPrefs,
	removeChip,
	resolveBase,
	writeLaunchPrefs,
	type LaunchChip,
	type LaunchMode,
	type LaunchSourceItem,
	type LaunchSourceKind,
} from '@/lib/executions/launch-draft';
import {
	readProviderEffort,
	readProviderEfforts,
	writeProviderEffort,
} from '@/lib/executions/provider-effort';
import { sayItDidNotGo, startExecution } from '@/lib/executions/start-execution';
import { carryInput } from '@/lib/query/mutation-meta';
import { readProviderSpeed, writeProviderSpeed } from '@/lib/executions/provider-speed';
import { serviceTierForModel } from '@/lib/harness/service-tiers';
import { ultracodeForModel } from '@/lib/harness/ultracode';
import {
	defaultModelFor,
	explicitEffortForModel,
	type ProviderId,
} from '@/lib/harness/options';
import { DEFAULT_HARNESS } from '@/lib/harness/registry';
import { trpcClient } from '@/lib/trpc/client';
import { rpcOptions } from '@/lib/trpc/request-options';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import {
	ArrowDownToLine,
	CircleDot,
	GitBranch,
	GitPullRequest,
	Loader2,
	MessageSquare,
	Plug,
	Search,
	SquareCheckBig,
	X,
} from 'lucide-react';
import { VisuallyHidden } from 'radix-ui';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { uuidv7 } from 'uuidv7';
import { LaunchBrowse } from './launch-browse';
import { LauncherPicker } from './launcher-picker';
import {
	BaseControl,
	LiveFreshnessControl,
	LiveModeNotice,
	ModeControl,
	ModelControl,
	RunOnControl,
	type LaunchHarnessSelection,
} from './launch-controls';
import { closeLauncher, launcherDraftKey, openLauncher, returnLaunch, useLauncherStore, type LaunchAttempt, type LauncherSeed, type ReturnedLaunch } from './launcher-store';
import { useLaunchSuggestions } from './use-launch-sources';
import { Tip } from '@/components/ui/tip';

const CHIP_ICON: Record<LaunchSourceKind, React.ComponentType<{ size?: number; className?: string }>> = {
  pr: GitPullRequest,
  issue: CircleDot,
  branch: GitBranch,
  task: SquareCheckBig,
  note: SquareCheckBig,
  integration: Plug,
  chat: MessageSquare,
  external: ArrowDownToLine,
};

/**
 * The execution launcher. One ➕ replaces what used to be three separate
 * workspace-row buttons (new execution, create-from-git, Live mode), because
 * those were never three different actions — they were one action with three
 * different starting contexts, each of which committed you to a worktree
 * before you had said what you wanted.
 *
 * The invariant that keeps this from rotting into a form you dread: **the
 * prompt is focused on open and everything else is defaulted and skippable.**
 * Type text, press Enter, and you get byte-for-byte what the old ➕ did. Every
 * chip, every control, every source is opt-in on top of that.
 *
 * Work is staged in two phases so abandoning the modal never leaves garbage:
 *
 *   - **Warm** (on pick): fetch a PR/issue body. Network only, discardable.
 *   - **Commit** (on Start): create the execution, then send the message.
 *
 * There's no separate "provision early to hide latency" step because
 * `dispatchExecutionSession` already returns before the worktree exists — the
 * user lands on the SetupCard while git works in the background, exactly as
 * they do today.
 */
export function LaunchModal() {
  const { open, workspaceId: seedWorkspaceId, seed, pickAgent, returned, nonce } = useLauncherStore();
  return open ? (
    <LaunchModalInner key={nonce} seedWorkspaceId={seedWorkspaceId} seed={seed} pickAgent={pickAgent} returned={returned} />
  ) : null;
}

function LaunchModalInner({
  seedWorkspaceId,
  seed,
  pickAgent,
  returned,
}: {
  seedWorkspaceId: string | null;
  seed: LauncherSeed | null;
  /** Opened with no agent picked (the rail's Create): don't fill one in. */
  pickAgent: boolean;
  /** What a start from this draft had picked before it failed. */
  returned: ReturnedLaunch | null;
}) {
  const { data: workspaces } = useWorkspaces({ status: 'active' });
  const { data: userState } = useUserState();
  const { openExecution } = useWorkNavigation();
  const qc = useQueryClient();

  const [workspaceId, setWorkspaceId] = useState<string | null>(
    returned ? returned.workspaceId : pickAgent ? null : seedWorkspaceId ?? workspaces?.[0]?.id ?? null,
  );
  // The agent picker is controlled so a launch with no agent can open it
  // instead of failing: the prompt is already written, only "where" is left.
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const workspace = workspaces?.find((w) => w.id === workspaceId) ?? null;
  const isGit = !!workspace?.isGit;
  const { personalControls } = useExecutionRuntimeScope();
  const storageScope = useHomeStorageScope();
  const defaultSelection = useDefaultSelection();

  // Width chooses the layout. Input capabilities choose Enter behavior,
  // keyboard hints and whether opening a picker focuses its search field.
  const touch = useTouchFirst();
  const drawer = useViewportTier() === 'phone';
  const visibleBottom = useVisualViewportBottom();

  // Where it runs (P3.1): the agent's default, unless picked for this one
  // execution. A pick never sticks: the next launch starts from the default
  // again, and saving a new default is its own action.
  const severalDevices = useRunsOnSeveralDevices();
  const { data: runOn } = useRunOn(workspaceId);
  const setDefaultDevice = useSetDefaultDevice(workspaceId);
  const [runOnPick, setRunOnPick] = useState<{ workspaceId: string; deviceId: string } | null>(returned?.runOnPick ?? null);
  const runOnTarget =
    (runOnPick && runOnPick.workspaceId === workspaceId ? runOnPick.deviceId : null) ?? runOn?.defaultId ?? null;
  const runOnChoice = runOn?.choices.find((c) => c.deviceId === runOnTarget) ?? null;
  // A device that can't take the work blocks the start, with why. Never
  // another device in its place.
  const runOnProblem = runOnChoice && !runOnChoice.ready ? runOnChoice.problem : null;

  // The agent's reference folders (and the global ones) in the `@` picker, so
  // a folder can be tagged before the execution exists. Their paths are this
  // machine's, so they're offered only when the work will run here.
  const { data: referenceFolders } = useReferenceFolders(workspaceId);
  const runsHere = !runOnChoice || runOnChoice.isHome;
  const mentionReferenceFolders = useMemo<ReferenceFolderMentionItem[]>(
    () =>
      runsHere
        ? (referenceFolders ?? []).map((r) => ({
            kind: 'reference',
            id: r.id,
            alias: r.alias,
            absolutePath: r.absolutePath,
            exists: r.exists,
            browsable: true,
          }))
        : [],
    [referenceFolders, runsHere],
  );
  // Other agents to bring in, as in any chat's composer. A team's chats
  // can't reach each other, so its launcher offers none.
  const mentionAgents = useMentionAgents(useChatCapabilities().coordination !== false);
  const loadReferenceTree = useLoadReferenceTree();
  const searchMentionEntities = useLaunchPicker(workspaceId);

  // The editor owns its own document; we only mirror "is there anything to
  // send" for the Start button. Pulling the text out happens once, at launch.
  const [hasContent, setHasContent] = useState(false);
  const [pendingUploads, setPendingUploads] = useState(false);
  // "Start with agent" seeds a task context chip (folded into the prompt) and
  // records ownership of the task via seed.taskId on launch.
  const [chips, setChips] = useState<LaunchChip[]>(() =>
    returned ? returned.chips : seed?.pullRequest ? [{
      id: 'context:pr:' + seed.pullRequest.url,
      chipKind: 'context',
      sourceKind: 'pr',
      label: `${seed.pullRequest.repo} #${seed.pullRequest.number}`,
      context: { heading: 'Pull request', body: seed.pullRequest.url },
      prNumber: seed.workspaceId ? seed.pullRequest.number : null,
    }] : seed?.taskId
      ? [
          {
            id: `context:task:${seed.taskId}`,
            chipKind: 'context',
            sourceKind: 'task',
            label: seed.contextTitle ?? 'Task',
            context: { heading: `Task: ${seed.contextTitle ?? ''}`.trim(), body: (seed.contextBody ?? '').trim() },
          },
        ]
      : [],
  );
  const [browseOpen, setBrowseOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<ChatInputEditorHandle>(null);
  const footerRef = useRef<HTMLDivElement>(null);

  const draftKey = launcherDraftKey({ seed, pickAgent, workspaceId: seedWorkspaceId });

  // Speaking the first message, as in a chat. Closing the launcher turns the
  // microphone off, and what was said waits in this draft.
  const documentScope = useHomeDocumentScope();
  const personalDrafts = useOptionalHomeContext()?.capabilities.privatePlanning ?? !documentScope;
  const voice = useVoiceInput(undefined, draftKey, (key, text) => addToChatDraft(key, text, documentScope, personalDrafts), () => editorRef.current?.dictation.end() ?? '');
  const updateUserState = useUpdateUserState();
  const autoSend = userState?.voiceAutoSend ?? true;

  // ─── Sticky per-workspace settings ──────────────────────────
  // Read lazily off the workspace so switching the workspace chip swaps in
  // that repo's remembered mode/base/model rather than carrying the last
  // one over. A `staging` base branch following you into a repo that has no
  // such branch is exactly the bug global prefs would cause.
  const [mode, setMode] = useState<LaunchMode>('worktree');
  const [harnessPick, setHarnessPick] = useState<LaunchHarnessSelection | null>(returned?.harnessPick ?? null);
  const [efforts, setEfforts] = useState<Record<string, DefaultEffortLevel>>({});
  const prefsWorkspaceRef = useRef<string | null>(null);

  const fallbackProvider: ProviderId = defaultSelection?.harness ?? userState?.defaultHarness ?? DEFAULT_HARNESS;
  const fallbackModel = defaultSelection?.model ?? userState?.defaultModel ?? defaultModelFor(fallbackProvider);

  useEffect(() => {
    if (!workspaceId || prefsWorkspaceRef.current === workspaceId) return;
    // What a failed start had picked is here already, and says more than what's remembered.
    const picked = !prefsWorkspaceRef.current && returned?.workspaceId === workspaceId;
    prefsWorkspaceRef.current = workspaceId;
    const prefs = readLaunchPrefs(workspaceId, storageScope);
    setMode(prefs.mode);
    setEfforts(readProviderEfforts(storageScope));
    if (picked) return;
    setHarnessPick(
      prefs.harness && prefs.model
        ? {
            harness: prefs.harness as ProviderId,
            model: prefs.model,
            variant: null,
            effort: readProviderEffort(prefs.harness, storageScope),
            serviceTier: readProviderSpeed(prefs.harness, storageScope),
          }
        : null,
    );
    // A remembered base branch re-attaches as a real base chip, so the chip
    // rail and the footer control never disagree about the fork point.
    setChips((prev) => {
      const withoutBase = prev.filter((c) => c.chipKind !== 'base');
      if (!prefs.baseBranch) return withoutBase;
      return applyPick(withoutBase, {
        kind: 'branch',
        key: prefs.baseBranch,
        title: prefs.baseBranch,
        ref: prefs.baseBranch,
      });
    });
  }, [workspaceId, storageScope, returned]);

  const selection = useMemo(
    () => ({
      harness: harnessPick?.harness ?? fallbackProvider,
      model: harnessPick?.model ?? fallbackModel,
    }),
    [harnessPick, fallbackProvider, fallbackModel],
  );
  const slashCommands = useLaunchSlashCommands(workspaceId, selection.harness, runsHere && personalControls);
  const { models } = useHarnessModels(selection.harness);
  const runtimeProblem = !personalControls && workspaceId && !workspace ? 'Opening the selected agent…' : !personalControls && (!selectedModelAvailable(models, selection.model) || (!harnessPick && !defaultSelection)) ? 'Choose a model available to the team.' : null;
  const selectedModelOption = useMemo(
    () => models.find((m) => m.id === selection.model) ?? null,
    [models, selection.model],
  );
  const modelLabel = selectedModelOption?.label ?? selection.model;
  const serviceTier = serviceTierForModel(selection.harness, selectedModelOption, harnessPick?.serviceTier
    ?? (selection.harness === userState?.defaultHarness && selection.model === userState.defaultModel ? userState.defaultServiceTier : null));
  // Like speed, the default's applies only while the model is still the default.
  const modelDefault = selection.harness === defaultSelection?.harness && selection.model === defaultSelection.model ? defaultSelection : null;
  const ultracode = ultracodeForModel(selection.harness, selectedModelOption, harnessPick?.ultracode ?? modelDefault?.ultracode);
  // The effort last used here, then the default's, then what the model itself
  // would pick, so the control reads as the effort that will actually be used.
  const effort: EffortLevel | null =
    harnessPick?.effort
    ?? (selectedModelOption
      ? explicitEffortForModel(
          selection.harness,
          selectedModelOption,
          efforts[selection.harness] ?? modelDefault?.effort ?? null,
        )
      : null);

  // The launcher already fetches this workspace's open PRs and issues for
  // browse. The editor's `#` menu takes the same shapes, so it costs nothing
  // extra.
  const { data: workspacePrs } = useWorkspacePRs(isGit ? workspaceId : null);
  const prMentions = useMemo(() => workspacePrs ?? [], [workspacePrs]);
  const { data: workspaceIssues } = useWorkspaceIssues(isGit ? workspaceId : null);
  const issueMentions = useMemo(() => workspaceIssues ?? [], [workspaceIssues]);

  const base = resolveBase(chips);
  const continuation = continuationOf(chips);
  // Live uses the visible PR context for its link, not the fork point.
  // Hide base chips without deleting them, so switching back to Worktree
  // restores the fork point you picked.
  const visibleChips = useMemo(
    () => (mode === 'live' ? chips.filter((c) => c.chipKind !== 'base') : chips),
    [chips, mode],
  );
  const suggestions = useLaunchSuggestions({ workspaceId, isGit, enabled: !browseOpen });

  // ─── Warm: fold a picked PR/issue's body into its context chip ──
  // Fired on pick, awaited by nobody. If the user launches before it lands
  // the prompt simply carries the title without the description, which is
  // a graceful degradation rather than a stall.
  const warm = useCallback(
    async (item: LaunchSourceItem) => {
      // Tasks: `/api/tasks` sends a bounded excerpt, not the whole body, so
      // the chip built from list data would carry a prompt truncated at 300
      // characters. Fetch the full record the same way a PR or issue does.
      // Handled before the `item.number` guard below — tasks have no number.
      if (item.kind === 'task') {
        try {
          const full = await tasksApi.get(item.key);
          const chipIdToPatch = `context:task:${item.key}`;
          const body = (full.body ?? full.description ?? '').trim();
          setChips((prev) =>
            prev.map((c) =>
              c.id === chipIdToPatch && c.context
                ? { ...c, detail: body ? null : c.detail, context: { ...c.context, body } }
                : c,
            ),
          );
        } catch {
          /* the excerpt already in the chip is still a usable prompt */
        }
        return;
      }

      if (!workspaceId || item.number == null) return;
      if (item.kind !== 'pr' && item.kind !== 'issue') return;
      try {
        const detail =
          item.kind === 'pr'
            ? await workspacesApi.getPR(workspaceId, item.number)
            : await workspacesApi.getIssue(workspaceId, item.number);
        const chipIdToPatch = `context:${item.kind}:${item.key}`;
        setChips((prev) =>
          prev.map((c) =>
            c.id === chipIdToPatch && c.context
              ? { ...c, detail: null, context: { ...c.context, body: (detail.body ?? '').trim() } }
              : c,
          ),
        );
      } catch {
        /* the title-only chip is still useful — don't surface a warm failure */
      }
    },
    [workspaceId],
  );

  const handlePick = useCallback(
    (item: LaunchSourceItem) => {
      setChips((prev) => applyPick(prev, item));
      setError(null);
      void warm(item);
      // Back to the prompt for the next keystroke. Not on touch, where that
      // raises the keyboard over the list you're still picking from.
      if (!touch) editorRef.current?.focus({ end: true });
    },
    [warm, touch],
  );

  const openBrowse = () => {
    // On touch, the list opens with the keyboard down so all of it shows.
    if (touch && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setBrowseOpen(true);
  };

  const handlePickBranch = useCallback((branch: string) => {
    setChips((prev) =>
      applyPick(prev, { kind: 'branch', key: branch, title: branch, ref: branch }),
    );
  }, []);

  const clearBase = useCallback(() => {
    setChips((prev) => prev.filter((c) => c.chipKind !== 'base'));
  }, []);

  const persistPrefs = useCallback(
    (
      overrides: Partial<{
        mode: LaunchMode;
        harness: string;
        model: string;
      }> = {},
    ) => {
      writeLaunchPrefs(workspaceId, {
        mode: overrides.mode ?? mode,
        baseBranch: resolveBase(chips).baseBranch,
        harness: overrides.harness ?? selection.harness,
        model: overrides.model ?? selection.model,
      }, storageScope);
    },
    [workspaceId, mode, chips, selection.harness, selection.model, storageScope],
  );

  // Mode and model stick the moment they change, not only on a successful
  // launch. Opening the launcher, flipping to Live, then closing without
  // starting is still a decision worth remembering — and the old
  // persist-on-launch-only behavior silently discarded it.
  const handleModeChange = useCallback(
    (next: LaunchMode) => {
      setMode(next);
      persistPrefs({ mode: next });
    },
    [persistPrefs],
  );

  const handleHarnessChange = useCallback(
    (next: LaunchHarnessSelection) => {
      setHarnessPick(next);
      // `next.effort` already resolved this provider's remembered value against
      // what the picked model supports (see ModelControl), so record it back to
      // the shared store the composer also reads.
      writeProviderEffort(next.harness, next.effort, storageScope);
      if (next.serviceTier) writeProviderSpeed(next.harness, next.serviceTier, storageScope);
      setEfforts(readProviderEfforts(storageScope));
      persistPrefs({ harness: next.harness, model: next.model });
    },
    [persistPrefs, storageScope],
  );

  const handleEffortChange = useCallback(
    (next: EffortLevel) => {
      const harness = harnessPick?.harness ?? fallbackProvider;
      setHarnessPick((prev) => ({
        harness: prev?.harness ?? fallbackProvider,
        model: prev?.model ?? fallbackModel,
        variant: prev?.variant ?? null,
        effort: next,
        serviceTier: prev?.serviceTier ?? serviceTier,
        ultracode: prev?.ultracode ?? ultracode,
      }));
      writeProviderEffort(harness, next, storageScope);
      setEfforts(readProviderEfforts(storageScope));
    },
    [harnessPick?.harness, fallbackProvider, fallbackModel, serviceTier, ultracode, storageScope],
  );

  /**
   * Empty the composer once its text has actually been sent.
   *
   * `ChatInputEditor` persists what you type to localStorage under
   * `draftKey` so a mis-click doesn't lose it. Nothing was clearing that on
   * launch, so starting a chat left the draft behind and the next open of the
   * launcher came back pre-filled with a prompt already running somewhere.
   *
   * Clearing is enough to delete the stored copy too: an editor emptied after
   * its draft was loaded makes `draftStorageAction` return 'remove', at once,
   * so it lands before `closeLauncher` unmounts us.
   *
   * Deliberately conditional. An "Open" launch never sends the text, and
   * silently deleting words the user typed but didn't send would be the worse
   * bug of the two. That draft is still theirs, still keyed to this workspace,
   * and still waiting the next time they open the launcher here.
   */
  const clearComposerIfSent = (sent: boolean) => {
    if (sent) editorRef.current?.clear();
  };

  // ─── Commit ─────────────────────────────────────────────────
  const launch = async ({ send = true }: { send?: boolean } = {}) => {
    if (runtimeProblem) { setError(runtimeProblem); return; }
    // The notice above the footer says why.
    if (launching || (!continuation && runOnProblem)) return;
    if (!workspaceId) {
      // Nothing to fix but where it runs. Ask that, in place, and leave the
      // prompt as it is: picking returns focus to it for Enter.
      setError(null);
      setAgentPickerOpen(true);
      return;
    }
    // The disabled Start button covers clicks, but Enter submits from inside
    // the editor. Check the editor synchronously too so a keypress that races
    // an upload never sends the text while silently dropping its pending file.
    if (send && editorRef.current?.hasPendingUploads()) return;
    // Opening without a prompt is a legitimate destination — you often want
    // the worktree, file tree and terminal before you know what to ask for.
    // Only the send path needs something to actually say.
    // One read of the editor: plain text plus any file chips resolved into
    // real Attachment records. Both travel with the first message.
    const output = editorRef.current?.getMarkerOutput() ?? { text: '', attachments: [] };
    if (send && !canLaunch(output.text, chips)) return;

    setLaunching(true);
    setError(null);
    voice.clearError();
    returnLaunch(draftKey, null);
    const content = composePrompt(output.text, chips);
    const written = send ? editorRef.current?.snapshot() ?? null : null;
    // Open leaves what's written in the box, and a message that came back stays marked.
    if (send) markCameBack(draftKey, false);
    // New chat closes before the Home has answered. A message that then
    // doesn't go is never lost: it's back in the chat's own box, with what was
    // attached written out since there are no chips there, or back here with
    // everything that was picked.
    const putBackInChat = (chatId: string) => {
      const attached = composePrompt('', chips);
      const doc = attached ? appendDraft(written?.doc, textToDocJSON(attached)) : written?.doc;
      return doc && putBackDraft(`exec:${chatId}`, doc, documentScope, personalDrafts) ? { says: 'It’s back in the message box.' } : null;
    };
    const putBackHere = (attempt: LaunchAttempt) => {
      if (written && !putBackDraft(draftKey, written.doc, documentScope, personalDrafts)) return null;
      returnLaunch(draftKey, { workspaceId, chips, harnessPick, runOnPick, attempt });
      // Opened for the same thing again. The agent picked since is in what came back.
      return { says: 'Your message is back in New chat.', action: { label: 'Open New chat', onClick: () => openLauncher({ ...seed, workspaceId: pickAgent ? null : seedWorkspaceId }) } };
    };

    try {
      let targetSessionId: string;

      if (continuation) {
        // Continue an existing chat rather than creating an execution. A
        // provider session that isn't in Ri yet gets adopted first — one
        // key, on demand, which is the single-session half of what the bulk
        // Settings → Imports panel does across every project at once.
        let needsReactivate = continuation.archived;

        if (continuation.sessionId) {
          targetSessionId = continuation.sessionId;
        } else if (continuation.externalKey) {
          const result = await trpcClient.imports.agentsPost.mutate({body: { sessionKeys: [continuation.externalKey] }}, rpcOptions({ timeoutMs: 10 * 60_000 }));
          const landed = result.sessions.find((s) => s.key === continuation.externalKey);
          if (!landed) {
            throw new Error(
              result.failures[0]?.error ?? "That chat couldn't be imported.",
            );
          }
          targetSessionId = landed.chatSessionId;
          needsReactivate = true;
          await Promise.all([
            qc.invalidateQueries({ queryKey: ['imports', 'external-agents'] }),
            invalidateWorkspaceViews(qc),
            qc.invalidateQueries({ queryKey: ['sessions', 'rail'] }),
          ]);
        } else {
          throw new Error('That chat is no longer available.');
        }

        // Reactivate BEFORE navigating. `ExecutionView` auto-resumes an
        // archived chat on mount, but that's a race we'd lose: the message
        // POST rejects archived sessions outright, so relying on the view to
        // get there first would fail intermittently.
        if (needsReactivate) {
          await sessionsApi.continueWork(targetSessionId);
        }
      } else {
        // Live has no fork point, but a selected PR still belongs to the chat.
        // Dispatch skips provisioning in Live, so keeping its number links
        // the PR without checking it out or changing the current branch.
        const live = mode === 'live';
        const launchBase = resolveBase(chips, mode);
        // Normally the server names an execution from its first message. An
        // "Open" launch never sends one, so without help it lands in the
        // rail as "Untitled" forever — and the branch inherits the same
        // namelessness (`<slug>/session-019fab0b`). Fall back to whatever
        // context was attached, which is the thing the user actually picked.
        const seedLabel = send ? null : (chips.find((c) => c.chipKind === 'context')?.label ?? null);

        // Leave before the work finishes. Every decision this modal exists to
        // collect has been made by now, so holding it open through the create
        // is pure waiting. `startExecution` hands back the session id up front
        // and finishes underneath the view we're about to open.
        const launch = {
          workspaceId,
          label: seedLabel,
          ...launchBase,
          liveMode: live,
          harness: selection.harness,
          model: selection.model,
          modelVariant: harnessPick?.variant ?? null,
          effort,
          serviceTier,
          ultracode,
          message: send ? { content, attachments: output.attachments } : null,
          taskId: seed?.taskId ?? null,
          deviceId: runOnTarget,
        };
        const asked = JSON.stringify(launch);
        const attempt = returned?.attempt.asked === asked ? returned.attempt : { asked, sessionId: uuidv7(), eventId: uuidv7() };
        const { sessionId } = startExecution(qc, {
          ...launch,
          sessionId: attempt.sessionId,
          message: launch.message && { ...launch.message, eventId: attempt.eventId },
          putBack: (chatStarted) => chatStarted ? putBackInChat(attempt.sessionId) : putBackHere(attempt),
        });
        persistPrefs();
        clearComposerIfSent(send);
        openExecution(sessionId);
        closeLauncher('launched');
        return;
      }

      // Continuations navigate here instead: the session already exists (it
      // was imported and reactivated above), so there was never anything to
      // wait on beyond that.
      persistPrefs();
      clearComposerIfSent(send);
      openExecution(targetSessionId);
      closeLauncher('launched');

      if (send && content.trim().length > 0) {
        // Toast rather than `setError` — this fires after `closeLauncher`, so
        // the inline error row it would have rendered no longer exists and the
        // failure would go out silently.
        carryInput(qc, () => sessionsApi.sendMessage(targetSessionId, content, { eventId: uuidv7(), attachments: output.attachments }))
          .catch((err) => sayItDidNotGo("Couldn't send that message", err, putBackInChat(targetSessionId)));
      }
    } catch (err) {
      setError(apiErrorText(err));
      setLaunching(false);
      markCameBack(draftKey, true);
    }
  };

  const spoken = useSpokenDraft({
    voice, editorRef, box: draftKey, autoSend, hasPendingUploads: pendingUploads,
    onWords: () => setHasContent(true),
    send: () => void launch(),
  });
  // Any control used here while the words or a file are on their way can change
  // where the chat goes, so the sending is theirs again, as when they go back
  // into the message. Voice's own controls don't: Auto-send, or a second tap on
  // Stop. React passes on the events of a list that opens over New chat too.
  const takeBack = ({ target }: React.SyntheticEvent) => {
    if (target instanceof Element && target.closest('button, input, [role="option"], [role^="menuitem"]') && !target.closest('[data-voice-control]')) spoken.engage();
  };
  /** Start, by its button or the keyboard. While someone speaks it ends the recording, and starts once the words are in. */
  const start = () => {
    if (spoken.active) spoken.sendOnceSpoken('auto');
    else void launch();
  };

  // `hasContent` mirrors text or attachment chips; context chips alone are
  // also launchable.
  // Pending uploads block Start so a chip can't be sent half-resolved. No
  // agent yet doesn't: Start asks for one (see `launch`).
  const ready =
    (hasContent || spoken.active || chips.some((c) => c.chipKind === 'context'))
    && !pendingUploads
    && !runOnProblem
    && !runtimeProblem;

  // The editor owns Enter (submit on a computer, a newline on touch),
  // Shift+Enter (newline) and Backspace-on-empty now. Only ⌥⏎ is ours, and
  // it's caught in the capture phase so it lands before Tiptap sees it. ⌘⏎ is deliberately NOT bound
  // here — the editor treats it as "submit regardless", and stealing it for
  // browse would break the hardware-keyboard escape hatch chat users rely on.
  const handleEditorKeyDownCapture = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      // It never reaches the message box, and it's for changing what the chat starts from.
      spoken.engage();
      setBrowseOpen(true);
    }
  };

  const attachFile = (file: File) => {
    setError(null);
    void editorRef.current?.uploadFile(file);
  };

  // While someone speaks these take the place of the controls beside the
  // microphone, which stays put and becomes Stop.
  const speaking = (
    <SpeakingControls
      voice={voice}
      autoSend={{ on: autoSend, toggle: () => updateUserState.mutate({ voiceAutoSend: !autoSend }), disabled: updateUserState.isPending }}
      onDiscard={spoken.discard}
      touch={touch}
    />
  );
  const speakButton = <SpeakButton voice={voice} touch={touch} disabled={launching} onSettings={() => closeLauncher()} />;
  // Recording says more once it's going, and never by moving Stop from under
  // the finger that just tapped it: on a phone, where New chat is as tall as
  // the screen, the line is above the buttons, and on a computer, where it
  // grows downward, below them.
  const note = voice.isRecording ? recordingNote(voice) : null;
  const speakingNote = note && <p role="status" data-recording-note="" className={cn('text-[12px] leading-4 text-muted-foreground', drawer ? 'mt-2 shrink-0' : 'basis-full text-right')}>{note}</p>;

  return (
    <>
    <DialogPrimitive.Root open onOpenChange={(o) => !o && closeLauncher()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-50 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        {/* Desktop grows down from the top. Narrow windows use nearly the whole screen
            and meets the keyboard. Neither uses a transform, so the in-tree
            fixed popovers can escape overflow clipping. */}
        <DialogPrimitive.Content placement="custom" padding="none" data-slot="dialog-content"
          onPointerDownCapture={takeBack}
          onClickCapture={takeBack}
          className="ri-launch-dialog fixed inset-x-0 top-[8vh] z-50 mx-auto w-full max-w-2xl overflow-hidden max-md:max-w-none"
          style={{ '--launcher-viewport-bottom': visibleBottom ? `${visibleBottom}px` : undefined } as CSSProperties}
          onOpenAutoFocus={(e) => {
            // Land in the prompt, not on the first focusable (the workspace
            // chip). This is the whole express lane: open, type, Enter.
            e.preventDefault();
            editorRef.current?.focus({ end: true });
          }}
          onEscapeKeyDown={(e) => {
            // Escape backs out of whatever you're *in*, which is not the same
            // as "whatever is open". Browse stays open after a pick so you can
            // grab several things, so keying off `browseOpen` alone meant that
            // once you'd used it, every Escape from then on hit an invisible
            // extra step before the modal would close — which reads as Escape
            // being broken. Focus is the honest signal: inside the search
            // panel, Escape leaves the panel; anywhere else (typically the
            // prompt, where `handlePick` returns you), it closes the modal.
            //
            // Lives here rather than on the panel because Radix's dismissable
            // layer binds Escape on the document, out of reach of React's
            // synthetic event propagation.
            const inBrowse = document.activeElement?.closest('[data-launcher-browse]');
            if (!browseOpen || !inBrowse) return;
            e.preventDefault();
            setBrowseOpen(false);
            editorRef.current?.focus({ end: true });
          }}
        >
          <VisuallyHidden.Root>
            <DialogPrimitive.Title>New chat</DialogPrimitive.Title>
            <DialogPrimitive.Description>
              Describe what you want, optionally attaching a pull request, issue, branch, task, or
              existing chat.
            </DialogPrimitive.Description>
          </VisuallyHidden.Root>

          <ChatDropZone
            className="ri-launch-frame flex flex-col overflow-hidden max-md:h-full max-md:min-h-0"
            disabled={launching}
            onFiles={(files) => {
              for (const file of files) attachFile(file);
              editorRef.current?.focus({ end: true });
            }}
          >
            <div aria-hidden="true" className="mx-auto mb-1 mt-2 h-1 w-8 shrink-0 rounded-full bg-muted-foreground/30 md:hidden" />
            <LaunchAudience />
            {/* Header — WHERE the work happens. Workspace, isolation mode and
                fork point are one thought ("this repo, isolated, off main"),
                so they sit together above the prompt. The footer is left for
                WHO does it (model + effort) next to Start. */}
            <div className="flex flex-shrink-0 items-start gap-1.5 px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <WorkspacePicker
                  workspaces={workspaces ?? []}
                  workspaceId={workspaceId}
                  open={agentPickerOpen}
                  onOpenChange={setAgentPickerOpen}
                  onChange={(id) => {
                    // The URL remains useful across agents, the number only belongs to the matching repo.
                    if (seed?.pullRequest) {
                      const pr = seed.pullRequest;
                      setChips(prev => prev.map(c => c.id === 'context:pr:' + pr.url ?
                        { ...c, prNumber: seed.workspaceId === id ? pr.number : null } : c));
                    }
                    setWorkspaceId(id);
                    setError(null);
                    if (!touch) editorRef.current?.focus({ end: true });
                  }}
                />
                {!continuation && severalDevices && runOn && workspaceId && (
                  <RunOnControl
                    agent={{ id: workspaceId, name: workspace?.name ?? 'This agent' }}
                    runOn={runOn}
                    value={runOnTarget}
                    onChange={(deviceId) => setRunOnPick({ workspaceId, deviceId })}
                    onMakeDefault={(deviceId) => setDefaultDevice.mutate(deviceId, { onSuccess: () => setRunOnPick(null) })}
                    savingDefault={setDefaultDevice.isPending}
                    disabled={launching}
                  />
                )}
                {!continuation && isGit && (
                  <ModeControl mode={mode} onChange={handleModeChange} disabled={launching} />
                )}
                {!continuation && isGit && mode === 'worktree' && (
                  <BaseControl
                    workspaceId={workspaceId}
                    base={base}
                    workspaceDefault={workspace?.baseBranch ?? null}
                    onPickBranch={handlePickBranch}
                    onClear={clearBase}
                    disabled={launching}
                  />
                )}
                {/* Live has no fork point to pick, so the same slot answers the
                    same question a different way: is the code you're about to
                    work in current, and pull it if not. */}
                {!continuation && isGit && mode === 'live' && (
                  <LiveFreshnessControl workspaceId={workspaceId} disabled={launching} />
                )}
              </div>
              <DialogPrimitive.Close asChild>
                <IconButton
                  label="Close"
                  variant="ghost"
                  size={touch ? 'touch' : 'sm'}
                  className="flex-shrink-0 pointer-coarse:-m-1"
                >
                  <X size={15} />
                </IconButton>
              </DialogPrimitive.Close>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-2">
              {/* The SAME editor the chat composer uses. Brings auto-grow
                  (20px → 200px then scrolls), image paste/drop as attachments,
                  long-paste-becomes-a-file, and `#` issue and PR mentions for free.
                  Worktree file mentions wait for a worktree. Tasks, notes,
                  agents, reference folders and installed skills can all be
                  picked before a chat exists. */}
              <div
                onKeyDownCapture={handleEditorKeyDownCapture}
                className="rounded-lg border border-border bg-background px-3 py-2.5 focus-within:border-primary/40 focus-within:ring-1 focus-within:ring-primary/30 max-md:flex max-md:min-h-24 max-md:flex-1 max-md:flex-col"
              >
                <div className="contents" {...onEngage(spoken.engage)}>
                  <ChatInputEditor
                    ref={editorRef}
                    className="max-md:flex max-md:min-h-0 max-md:flex-col max-md:[&_.tiptap]:flex-1 max-md:[&_.tiptap]:max-h-none"
                    placeholder={spoken.active ? spokenPlaceholder(voice) : 'What are we working on?'}
                    disabled={launching}
                    slashCommands={runsHere && personalControls ? slashCommands.data?.commands : undefined}
                    slashCommandsLoading={runsHere && personalControls && slashCommands.isLoading}
                    prs={prMentions}
                    issues={issueMentions}
                    mentionReferenceFolders={mentionReferenceFolders}
                    loadReferenceTree={loadReferenceTree}
                    mentionAgents={mentionAgents}
                    searchMentionEntities={searchMentionEntities}
                    draftKey={draftKey}
                    onContentChange={setHasContent}
                    onPendingUploadsChange={setPendingUploads}
                    onSubmit={start}
                    onBackspaceOnEmpty={() => setChips((prev) => prev.slice(0, -1))}
                    onUploadError={(err: Error) => setError(apiErrorText(err))}
                  />
                </div>
                {drawer && speakingNote}
                {drawer && (
                  <div className="mt-2 flex shrink-0 items-center gap-2" data-launcher-context-controls="">
                    {spoken.active ? speaking : <>
                      <ComposerAddMenu
                        editor={editorRef}
                        mentions={<ComposerMentionRows editor={editorRef} agents={mentionAgents.length > 0} />}
                        skills={runsHere && personalControls && (slashCommands.data?.commands.length ?? 0) > 0}
                        onPick={attachFile}
                        disabled={launching}
                        variant="secondary"
                      />
                      <div className="flex-1" />
                      <LauncherPicker
                        open={browseOpen}
                        onOpenChange={(next) => next ? openBrowse() : setBrowseOpen(false)}
                        title="Browse"
                        trigger={
                          <Button type="button" variant="secondary" size="touch" disabled={launching}>
                            <Search size={14} />
                            Browse
                          </Button>
                        }
                      >
                        <LaunchBrowse
                          workspaceId={workspaceId}
                          workspaceCwd={workspace?.cwd ?? null}
                          isGit={isGit}
                          touch={touch}
                          inDrawer
                          onPick={handlePick}
                          onClose={() => setBrowseOpen(false)}
                        />
                      </LauncherPicker>
                    </>}
                    {speakButton}
                  </div>
                )}
              </div>

              {voice.failed && (
                <div data-voice-failed role="alert" className="flex items-center gap-2 px-1 text-[12px] leading-4 text-muted-foreground">
                  <KeptRecording voice={voice} />
                </div>
              )}
              {voice.error && !spoken.active && <p role="alert" className="px-1 text-[12px] leading-4 text-destructive">{voice.error}</p>}

              {visibleChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {visibleChips.map((chip) => (
                    <Chip
                      key={chip.id}
                      chip={chip}
                      onRemove={() => setChips((prev) => removeChip(prev, chip.id))}
                    />
                  ))}
                </div>
              )}

              {!drawer && (browseOpen ? (
                <LaunchBrowse
                  workspaceId={workspaceId}
                  workspaceCwd={workspace?.cwd ?? null}
                  isGit={isGit}
                  touch={touch}
                  onPick={handlePick}
                  onClose={() => {
                    setBrowseOpen(false);
                    if (!touch) editorRef.current?.focus({ end: true });
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-medium text-muted-foreground/60">
                    Start from
                  </span>
                  <Button
                    type="button"
                    onClick={openBrowse}
                    variant="secondary"
                    size={touch ? 'touch' : 'sm'}
                    className="inline-flex items-center gap-1.5"
                  >
                    <Search size={10} />
                    Browse
                    {!touch && <kbd className="font-mono text-[9px] opacity-60">⌥⏎</kbd>}
                  </Button>
                  {suggestions.map((item) => {
                    const Icon = CHIP_ICON[item.kind];
                    return (
                      <Tip key={`${item.kind}:${item.key}`} label={item.title} onlyWhenTextHidden>
                        <Button
                          type="button"
                          onClick={() => handlePick(item)}
                          variant="secondary"
                          size={touch ? 'touch' : 'sm'}
                          className="inline-flex max-w-[14rem] items-center gap-1.5"
                        >
                          <Icon size={10} className="flex-shrink-0" />
                          <span className="truncate">
                            {item.number != null ? `#${item.number} ` : ''}
                            {item.title}
                          </span>
                        </Button>
                      </Tip>
                    );
                  })}
                </div>
              ))}

              {isGit && mode === 'live' && !continuation && <LiveModeNotice />}

              {!continuation && runtimeProblem && <p role="status" className="px-4 py-2 text-[12px] text-muted-foreground">{runtimeProblem}</p>}
              {!continuation && runOnProblem && (
                <Callout tone="warning" padding="md">
                  {runOnProblem}
                </Callout>
              )}

              {error && (
                <Callout tone="error" padding="md" >
                  {error}
                </Callout>
              )}
            </div>

            {/* Footer — controls + Start */}
            <div ref={footerRef} data-launcher-footer="" className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-muted/25 px-3 py-2 max-md:flex-nowrap max-md:pb-[max(0.5rem,var(--launcher-safe-bottom))]">
              {!drawer && spoken.active ? speaking : <>
                {!drawer && <ComposerAddMenu
                  editor={editorRef}
                  mentions={<ComposerMentionRows editor={editorRef} agents={mentionAgents.length > 0} />}
                  skills={runsHere && personalControls && (slashCommands.data?.commands.length ?? 0) > 0}
                  onPick={attachFile}
                  disabled={launching}
                  className="-ml-1"
                />}
                {continuation ? (
                  <StatusBadge tone="info" className="inline-flex items-center gap-1.5">
                    <MessageSquare size={11} className="text-primary/70" />
                    Continuing an existing chat
                  </StatusBadge>
                ) : (
                  <>
                    <ModelControl
                      rowRef={footerRef}
                      size={touch ? "touch" : "compact"}
                      className="max-md:min-w-0 max-md:shrink max-md:gap-1.5 max-md:px-3"
                      selection={selection}
                      label={modelLabel}
                      variant={harnessPick?.variant ?? null}
                      effort={effort}
                      serviceTier={serviceTier}
                      ultracode={ultracode}
                      onEffortChange={handleEffortChange}
                      rememberedEfforts={efforts}
                      offerPersistent
                      onChange={handleHarnessChange}
                      disabled={launching}
                    />
                  </>
                )}
              </>}

              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {!drawer && speakButton}
                {/* Create the session and go there WITHOUT sending anything —
                    for when you want the checkout, file tree and terminal in
                    front of you before you've decided what to ask. Enabled
                    with an empty prompt, which is the whole point. */}
                <Tip label="Create the session and open it without sending a message">
                  <Button
                    type="button"
                    onClick={() => void launch({ send: false })}
                    disabled={launching || spoken.active || !!runOnProblem || !!runtimeProblem}
                    variant="secondary"
                    size={touch ? 'touch' : 'md'}
                  >
                    Open
                  </Button>
                </Tip>
                <Button
                  type="button"
                  onClick={start}
                  disabled={!ready || launching}
                  variant="primary"
                  size={touch ? 'touch' : 'md'}
                  className="inline-flex items-center gap-1.5"
                >
                  {launching && <Loader2 size={12} className="animate-spin" />}
                  Start
                  {!touch && <kbd className="font-mono text-[9.5px] opacity-70">⏎</kbd>}
                </Button>
              </div>
              {!drawer && speakingNote}
            </div>
          </ChatDropZone>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
    </>
  );
}

/**
 * One attached chip. The `chipKind` prefix is always visible because the
 * whole point of the typed-chip model is that the user can tell at a glance
 * whether a pick changed the fork point or just added reading material.
 */
function Chip({ chip, onRemove }: { chip: LaunchChip; onRemove: () => void }) {
  const Icon = CHIP_ICON[chip.sourceKind];

  return (
    <Tip label={chip.detail ? `${chip.label} · ${chip.detail}` : chip.label} onlyWhenTextHidden>
      <StatusBadge
        className="max-w-[20rem]"
      >
        <Icon size={10} className="flex-shrink-0 text-muted-foreground/80" />
        <span className="flex-shrink-0 font-medium text-muted-foreground/80">{chip.chipKind}:</span>
        <span className={cn('truncate text-foreground', chip.chipKind === 'base' && 'font-mono')}>
          {chip.label}
        </span>
        {chip.detail && (
          <span className="flex-shrink-0 truncate text-muted-foreground/60">{chip.detail}</span>
        )}
        <IconButton
          type="button"
          onClick={onRemove}
          label={`Remove ${chip.label}`}
          variant="ghost"
          size="sm"
          className="ml-0.5 flex-shrink-0"
        >
          <X size={10} />
        </IconButton>
      </StatusBadge>
    </Tip>
  );
}

/**
 * Workspace is a chip, not a container. Opening from a row prefills it, but
 * a launch can still target a different workspace — which is what lets this
 * same modal serve as a global "start work" entry point.
 *
 * Opened with no agent (the rail's Create), the chip asks for one and a launch
 * opens this list. It filters as you type and takes arrows and Enter, so the
 * whole flow stays on the keyboard: write, Enter, type a few letters, Enter,
 * Enter.
 */

function selectedModelAvailable(models: readonly { id: string; availability?: string }[], id: string) { return models.some(model => model.id === id && model.availability !== 'unavailable'); }
