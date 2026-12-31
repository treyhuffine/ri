'use client';
import { SourceChipNode, SOURCE_CHIP_NAME } from './source-chip-node';
import { EditorSourceProvider } from '@/components/chat-ui/references/source-chip';
import { sourceMarker } from '@/lib/chat-sources/reference';
import { receiveChatSources } from '@/lib/client/source-handoff';
import { trpcClient } from '@/lib/trpc/client';
import { useHomeDocumentScope, useOptionalHomeContext } from '@/components/home/home-context';

/**
 * Shared chat-input editor used by both the execution composer and the
 * coordinator chat. Tiptap-based so we get inline `FileChip` atoms
 * that flow with typed text — Conductor-style. The editor is text-only
 * (paragraph + text + hardBreak) plus the chip node; no headings,
 * lists, marks, etc. The composer is a single utterance, not a doc.
 *
 * Files attached to a message use the same generic attachment system
 * the rest of the app uses (tasks/notes/areas):
 *
 *   - Long pastes are converted to `.txt` files and uploaded via
 *     `POST /api/attachments` → bytes land in
 *     `<brain>/attachments/<fileName>`.
 *   - Images / files dropped onto the editor are uploaded the same
 *     way.
 *   - Each successful upload returns an `Attachment` record
 *     (`{fileName, originalName, mimeType, size, uploadedAt}`)
 *     which becomes the chip node's attrs. No separate marker id —
 *     `fileName` is the stable key.
 *
 * Two output formats are exported via the imperative ref:
 *   - `getMarkerOutput()` — for execution chat. Returns
 *     `{ text: "with [[file:<fileName>]] markers", attachments: [...] }`.
 *     The server resolves markers to absolute paths before dispatching.
 *   - `getUiMessageParts()` — for coordinator chat. Returns an
 *     ai-sdk `parts: [{type:'text',...}, {type:'file',...}]` array in
 *     document order so the chat model sees the same structure as
 *     today, just with chip-position fidelity. File parts carry the
 *     HTTP attachment URL so the model and re-render both fetch via
 *     the standard serve route.
 *
 * Voice transcripts insert at the current selection via
 * `insertTextAtCursor`. Auto-grow is native to contenteditable; the
 * caller wraps the editor with maxHeight + overflow-y-auto.
 */

import { registerChatDraftWriter } from '@/lib/client/chat-drafts';
import { registerAppChatComposer, type AppDraftPart } from '@/lib/client/app-chat-intent';
import { forwardRef, useCallback, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { composerTarget, isComposerElement, noteComposerFocus, registerComposer, subscribeComposers, type ComposerEntry } from './composer-focus';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { Plugin } from '@tiptap/pm/state';
import { Extension } from '@tiptap/core';
import type { FileUIPart } from 'ai';
import { uuidv7 } from 'uuidv7';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { hot } from '@/lib/_debug/hot-path';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { apiErrorText } from '@/lib/api/client';
import { uploadAttachment } from '@/lib/attachments/client';
import { attachmentUrl } from '@/lib/attachments/view';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import type { Attachment } from '@/db/types';
import { DictationExtension, discardDictation, endDictation, finishDictation, isDictating, noteDictation, showDictation, startDictation } from './dictation';
import { FileChipNode, FILE_CHIP_NAME, type FileChipAttrs } from './file-chip-node';
import { hasPendingFileChip, withoutPendingFiles, type ProseMirrorJSONNode } from './pending-uploads';
import {
  draftStorageAction,
  scopedDraftKey, decodeChatDraft, draftIdentity, encodeChatDraft, restoreChatDraft,
  DRAFT_STORAGE_PREFIX,
} from './draft-storage';
import { forgetUndo, mergeDraft } from './draft-merge';
import { pastedLines } from '@/lib/entity-refs/pasted-links';
import { recallStep, textToDocJSON, type RecallDirection } from './history-recall';
import { skillMarker } from '@/lib/agent-skills/parse-invocation';
import { SlashMenuExtension } from './slash-menu/extension';
import { SlashChipNode, SLASH_CHIP_NAME, type SlashChipAttrs } from './slash-menu/slash-chip-node';
import type { SlashCommand } from './slash-menu/types';
import type { ChatAppPrompt } from '@/lib/integrations/app-prompts';
import { MentionMenuExtension } from './mention-menu/extension';
import { debouncedAppMentionSearch } from './mention-menu/app-mentions';
import type {
  AgentMentionItem,
  FileMentionItem,
  ReferenceFolderMentionItem,
  SearchMentionEntities,
} from './mention-menu/types';
import {
  MentionChipNode,
  MENTION_CHIP_NAME,
  type MentionChipAttrs,
} from './mention-menu/mention-chip-node';
import type { IssueMentionItem, PrMentionItem } from './github-refs/types';
import { PrChipNode, PR_CHIP_NAME, type PrChipAttrs } from './github-refs/pr-chip-node';
import { IssueChipNode, ISSUE_CHIP_NAME, type IssueChipAttrs } from './github-refs/issue-chip-node';
import { formatIssueRef, formatPrRef } from './github-refs/format';
import { EntityChipNode, ENTITY_CHIP_NAME, type EntityChipAttrs } from './entity-chip-node';
import { AppSnippetNode, APP_SNIPPET_NAME, type AppSnippetAttrs } from './app-snippet-node';
import { scheduleEditorAutoFocus } from './auto-focus';

// ─── Public types ────────────────────────────────────────────────

/**
 * Opaque carrier for a paused editor state. The composer captures one
 * of these before an optimistic clear-on-send and replays it via
 * `restore` if the network round-trip fails. Internally the JSON is
 * ProseMirror's `Node#toJSON()` output; we keep it as `unknown` at
 * the public surface so callers don't accidentally try to mutate it.
 */
export interface EditorSnapshot {
  readonly doc: unknown;
}

export interface ChatInputEditorHandle {
  /** True when the editor has anything submittable (text or a chip). */
  isEmpty(): boolean;
  /**
   * True when at least one attached file is still uploading. The
   * composer checks this synchronously at send time so an Enter / Cmd+Enter
   * that races the upload round-trip is blocked even before the button's
   * disabled state has re-rendered.
   */
  hasPendingUploads(): boolean;
  /** How many files have failed to upload here. Each left the draft, so a message sent now would go without it. */
  failedUploads(): number;
  /** The keyboard is in this draft. */
  isFocused(): boolean;
  /** Current plain text length (chips don't count). */
  textLength(): number;
  /** Move focus into the editor. */
  focus(opts?: { end?: boolean }): void;
  /** Cancellable mount autofocus that yields to other inputs and dialogs. */
  scheduleAutoFocus(): () => void;
  /** Drop content + reset history. */
  clear(): void;
  /** Insert raw text at the current selection. */
  insertTextAtCursor(text: string): void;
  /**
   * Words being spoken into the draft (see `dictation.ts`): `start` marks the
   * caret's place, `show` puts in the words so far and `finish` the finished
   * text. `since` is when the new ones were said, at the earliest. `note` says
   * that words are coming. `discard` takes out what was said, and `end` leaves
   * it as it is and returns what was heard of it.
   */
  dictation: { start(): void; active(): boolean; note(text: string): void; show(text: string, since: number): void; finish(text: string, since: number): boolean; discard(): void; end(): string };
  /**
   * Put an app's prompt in the draft at the caret: the app's chip (so its
   * tools come with the message), then its text, titled items and files, as
   * an app's message lands (`appPartsContent`). Nothing is sent.
   */
  insertAppPrompt(sourceRef: string | null, parts: readonly AppDraftPart[]): void;
  /**
   * Insert a task / note / scratchpad reference chip at the cursor.
   * Used by the references pane and scratchpad's promote-then-mention
   * flow so they don't have to know about Tiptap commands.
   */
  insertEntityChip(attrs: EntityChipAttrs): void;
  /**
   * Capture the current document shape (text + chips + selection) as
   * an opaque snapshot that `restore` can replay. Used by the
   * composer to clear the editor optimistically on send, then put
   * everything back exactly as it was if the POST fails.
   *
   * Returns `null` when the editor isn't mounted yet, or when the
   * editor is empty (no work to do).
   */
  snapshot(): EditorSnapshot | null;
  /** Replace the editor's contents with a previously captured snapshot. */
  restore(snapshot: EditorSnapshot): void;
  /**
   * Upload a file (or blob) and insert a chip at the cursor. Same path
   * used by paste/drop handlers — exposed so toolbars can drive it
   * from the composer's + menu. Resolves once the chip is inserted, or
   * once a failed upload has been reported (`onUploadError`, or a toast).
   * Where Enter sends, it also moves focus into the editor, so the next
   * Enter sends the message.
   */
  uploadFile(file: File | Blob, name?: string): Promise<void>;
  /**
   * Open the `@` menu at the caret, as typing it would, narrowed to one kind
   * by its `MENTION_KINDS` prefix (`task:`). Focus moves within the caller's
   * tap, the only time a phone will raise its keyboard for it.
   */
  openMentionMenu(prefix?: string): void;
  /**
   * Open the `/` menu at the start of the message, keeping the existing text
   * as input. Typing `/` also opens it at the caret anywhere after whitespace.
   */
  openSkillMenu(): void;
  /**
   * Execution-chat output: a single text string with `[[file:<fileName>]]`
   * markers where chips were, plus the attachments referenced. The server
   * resolves the markers into absolute disk paths before dispatching.
   */
  getMarkerOutput(): {
    text: string;
    attachments: Attachment[];
  };
  /**
   * Coordinator-chat output: ai-sdk parts in document order. Text
   * runs and chip atoms interleave so a sentence like
   * `look at [chip] please` survives intact through both the model
   * input and the UI re-render. File parts use the HTTP attachment
   * URL so the model and the renderer share the same fetch path.
   */
  getUiMessageParts(): { parts: Array<{ type: 'text'; text: string } | FileUIPart> };
}

/** Which key sent the message: a bare Enter, or Cmd/Ctrl+Enter. */
export type SubmitKey = 'enter' | 'mod-enter';

export interface ChatInputEditorProps {
  /** A retained local draft, never a server echo into an active editor. */
  initialText?: string;
  ariaLabel?: string;
  /** Older tool-only chats cannot carry files. Long text stays inline there. */
  attachmentsEnabled?: boolean;
  onTextChange?: (text: string) => void;
  sourceChatId?: string;
  placeholder?: string;
  disabled?: boolean;
  /**
   * Called whenever the editor content changes. Lets the parent toggle
   * Send button enabled/disabled. The boolean is "is there anything
   * the user could submit?" (text OR chips).
   */
  onContentChange?: (hasContent: boolean) => void;
  /**
   * Called whenever the set of in-flight uploads changes. The boolean is
   * "is at least one attached file still uploading?". Lets the parent
   * block Send until every chip has resolved — attaching more files
   * stays allowed, only sending is gated. Fires on insert of a pending
   * placeholder and again when it resolves (or is removed on failure).
   */
  onPendingUploadsChange?: (hasPendingUploads: boolean) => void;
  /**
   * Called when the user sends from the keyboard (see `submitOnEnter`), with
   * the key: `enter` for a bare Enter, `mod-enter` for Cmd/Ctrl+Enter. While a
   * chat works the composer queues on one and sends now on the other.
   */
  onSubmit?: (key: SubmitKey) => void;
  /**
   * Whether a bare Enter submits. Left unset, it follows the device
   * (`useTouchFirst`): on a computer Enter sends and Shift+Enter inserts a
   * newline, and on a phone or tablet Enter inserts a newline, as the
   * on-screen keyboard's return key does, and the send button sends.
   * Mod+Enter (Cmd/Ctrl) always submits, for a tablet with a keyboard.
   * Pass it only for a box that is one way everywhere, such as a
   * multi-line feedback box (`false`).
   */
  submitOnEnter?: boolean;
  /** Called for any unhandled Backspace-on-empty (parent may want to react). */
  onBackspaceOnEmpty?: () => void;
  /** Optional toast hook for upload errors. Defaults to console.error. */
  onUploadError?: (err: Error) => void;
  /** Whether ⌘I focuses this composer, as that changes (several can be on screen). */
  onHotkeyTargetChange?: (isTarget: boolean) => void;
  className?: string;
  /**
   * Slash-command descriptors surfaced via `/`, loaded for a session or
   * the launcher's selected agent. Lists can arrive after the editor mounts.
   * Each command also carries its `frecency` for ranking.
   */
  slashCommands?: SlashCommand[];
  /** True while `slashCommands` is still loading from the server. */
  slashCommandsLoading?: boolean;
  /**
   * Called when the person picks an app's prompt from the `/` menu (a command
   * with `appPrompt`), once its `/query` is out of the draft. The composer
   * fills it in and puts it back with `insertAppPrompt`.
   */
  onAppPrompt?: (prompt: ChatAppPrompt) => void;
  /** Called as the `/` menu opens, so a list that may have changed can be read again. */
  onSlashMenuOpen?: () => void;
  /**
   * Optional worktree files/folders for the `@`-mention menu. Sourced
   * from `useSessionTree` on the consumer side. When omitted, typing
   * `@` does nothing special on the file side.
   */
  mentionFiles?: FileMentionItem[];
  /**
   * Searches tasks and notes for the `@`-picker, per query (the server
   * covers the whole home). When omitted the picker offers none.
   */
  searchMentionEntities?: SearchMentionEntities;
  /**
   * Agents for the `@`-picker, in the rail's order. Picking one inserts an
   * `[[agent:id]]` chip, which reaches the chat as that agent's name,
   * purpose and coordination address. When omitted the picker offers none.
   */
  mentionAgents?: AgentMentionItem[];
  /**
   * Offer `@scratchpad`: the chat belongs to a workstream, whose pad every
   * tab shares (docs/scratchpad.md). Omitted: not offered.
   */
  mentionScratchpad?: boolean;
  /**
   * Reference folders surfaced in the `@`-picker
   * (docs/reference-folders-spec.md §8). Selecting one inserts a folder
   * mention. Typing `/` after it optionally searches within the folder.
   */
  mentionReferenceFolders?: ReferenceFolderMentionItem[];
  /**
   * Lazily loads one reference folder's file list for the drill-down.
   * Only called once the user has actually typed `@alias/`.
   */
  loadReferenceTree?: (referenceId: string) => Promise<FileMentionItem[]>;
  /**
   * Optional PRs surfaced in the `@`-picker under its `#` filter
   * (`@#193`). Sourced from `usePrList` on the consumer side. When
   * omitted, `@#` just shows an empty state.
   */
  prs?: PrMentionItem[];
  /** GitHub issues, listed with the PRs under `@#`. Sourced from `useIssueList`. */
  issues?: IssueMentionItem[];
  /**
   * When set, the editor persists unsent content to `localStorage`
   * under this key. On mount (and whenever the key changes), any saved
   * draft is loaded back so the user sees what they typed last time
   * they were in this context. On send the parent calls `clear()`,
   * which empties the doc and removes the entry. Skipped while any
   * file chip is still uploading — a restored spinner chip would be
   * stuck forever.
   */
  draftKey?: string;
  /**
   * Prior sent messages, oldest → newest, for shell-style recall. When
   * non-empty, pressing ArrowUp while the caret is on the first line of the
   * editor cycles back through them (stashing the in-progress draft first);
   * ArrowDown on the last line walks forward and hands the draft back once
   * you step past the newest entry. Consumers own what counts as "sent":
   * the execution composer loads recent sends independently of transcript
   * paging and merges live messages. Omit (or pass empty) to disable recall.
   */
  history?: string[];
}

/** On a change this box made because another window did. */
const FROM_OTHER_WINDOW = 'fromOtherWindow';

// ─── Tunables ──────────────────────────────────────────────────
//
// Long pastes get auto-converted to `.txt` attachments rather than
// dumped raw into the textarea. Tuned to match what most AI chat apps
// do — long enough that small snippets stay inline, short enough that
// a stack trace or log dump becomes a chip.

const PASTE_AS_FILE_CHAR_THRESHOLD = 1500;
const PASTE_AS_FILE_LINE_THRESHOLD = 30;

function shouldChipText(text: string): boolean {
  if (!text) return false;
  if (text.length > PASTE_AS_FILE_CHAR_THRESHOLD) return true;
  let nl = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      nl++;
      if (nl >= PASTE_AS_FILE_LINE_THRESHOLD) return true;
    }
  }
  return false;
}

function looksLikeMarkdown(text: string): boolean {
  return /^#{1,6} |^[-*]\s|```/m.test(text);
}

function makePastedFilename(text: string): string {
  // Match Conductor's default convention. Local time is fine — this
  // string is purely cosmetic (the fileName is the stable key).
  const now = new Date();
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const ext = looksLikeMarkdown(text) ? 'md' : 'txt';
  return `pasted_text_${stamp}.${ext}`;
}

// ─── Internal: paste / drop handlers ───────────────────────────

/**
 * Pasted text with its task and note links as chips, on one paragraph's lines
 * like everything in the box, or null when it has none. The chip finds its own
 * title. A record in another Home has no chip in the box, and its link sends
 * the same as text.
 */
export function pastedLinkContent(text: string, thisHome: string | null): Record<string, unknown>[] | null {
  const lines = pastedLines(text, (link) => link.homeId && link.homeId !== thisHome
    ? null
    : { type: ENTITY_CHIP_NAME, attrs: { kind: link.kind, id: link.id, title: '', status: '' } satisfies EntityChipAttrs });
  if (!lines) return null;
  const content = lines.flatMap((line, index) => index > 0 ? [{ type: 'hardBreak' }, ...line] : line);
  // Room to go on typing, as after a pick from the `@` menu.
  return content.at(-1)?.type === ENTITY_CHIP_NAME ? [...content, { type: 'text', text: ' ' }] : content;
}

/**
 * ProseMirror plugin that intercepts the browser paste event. Long
 * text pastes get uploaded as `.txt` files and inserted as chip
 * atoms. A task or note link becomes its chip, as if picked with `@`.
 * Other short pastes fall through to Tiptap's default plain-text handling.
 */
function buildPasteHandler(uploadAndInsert: (file: File | Blob, name: string) => Promise<void>, enabled: () => boolean, thisHome: () => string | null) {
  return Extension.create({
    name: 'chatPasteHandler',
    addProseMirrorPlugins() {
      const editor = this.editor;
      const pasteLinks = (event: ClipboardEvent) => {
        const content = pastedLinkContent(event.clipboardData?.getData('text/plain') ?? '', thisHome());
        if (!content) return false;
        event.preventDefault();
        return editor.chain().focus().insertContent(content).run();
      };
      return [
        new Plugin({
          props: {
            handlePaste(_view, event) {
              if (!enabled()) {
                if (event.clipboardData?.getData('text/plain')) return pasteLinks(event);
                return Boolean(event.clipboardData?.files.length);
              }
              // Real files (image clipboard, drag-from-Finder, etc) take
              // precedence over the text/plain interpretation.
              const items = event.clipboardData?.items;
              if (items) {
                for (const item of Array.from(items)) {
                  if (item.kind !== 'file') continue;
                  const file = item.getAsFile();
                  if (!file) continue;
                  event.preventDefault();
                  void uploadAndInsert(file, file.name);
                  return true;
                }
              }
              const text = event.clipboardData?.getData('text/plain') ?? '';
              if (!shouldChipText(text)) return pasteLinks(event); // otherwise Tiptap pastes plain text
              event.preventDefault();
              const filename = makePastedFilename(text);
              const blob = new Blob([text], {
                type: looksLikeMarkdown(text) ? 'text/markdown' : 'text/plain',
              });
              void uploadAndInsert(blob, filename);
              return true;
            },
            handleDrop(_view, event) {
              const dt = (event as DragEvent).dataTransfer;
              const files = dt?.files;
              if (!files || files.length === 0) return false;
              event.preventDefault();
              if (!enabled()) return true;
              for (const file of Array.from(files)) {
                void uploadAndInsert(file, file.name);
              }
              return true;
            },
          },
        }),
      ];
    },
  });
}

// ─── Component ───────────────────────────────────────────────────

export const ChatInputEditor = forwardRef<ChatInputEditorHandle, ChatInputEditorProps>(
  function ChatInputEditor(
    {
      initialText,
      ariaLabel,
      attachmentsEnabled = true,
      onTextChange,
      placeholder,
      disabled,
      onContentChange,
      onPendingUploadsChange,
      onSubmit,
      submitOnEnter,
      onBackspaceOnEmpty,
      onUploadError,
      onHotkeyTargetChange,
      className,
      slashCommands,
      slashCommandsLoading,
      onAppPrompt,
      onSlashMenuOpen,
      mentionFiles,
      searchMentionEntities,
      mentionAgents,
      mentionScratchpad,
      sourceChatId,
      mentionReferenceFolders,
      loadReferenceTree,
      prs,
      issues,
      draftKey: requestedDraftKey,
      history,
    },
    ref,
  ) {
    const homeScope = useHomeDocumentScope();
    const home = useOptionalHomeContext();
    const personalDrafts = home?.capabilities.privatePlanning ?? !homeScope;
    const draftKey = requestedDraftKey ? scopedDraftKey(requestedDraftKey, homeScope) : undefined;
    const attachmentsEnabledRef = useRef(attachmentsEnabled);
    attachmentsEnabledRef.current = attachmentsEnabled;
    const thisHomeRef = useRef<string | null>(null);
    thisHomeRef.current = home?.home.id ?? null;
    const onTextChangeRef = useRef(onTextChange);
    onTextChangeRef.current = onTextChange;
    const onSubmitRef = useRef(onSubmit);
    onSubmitRef.current = onSubmit;
    const placeholderRef = useRef(placeholder);
    placeholderRef.current = placeholder;
    const editableRef = useRef(!disabled);
    editableRef.current = !disabled;
    // Mirror in a ref so the keymap (built once via useMemo) always reads
    // the latest value without re-creating the editor when the device
    // changes (a trackpad connected to a tablet).
    const touchFirst = useTouchFirst();
    const submitOnEnterRef = useRef(submitOnEnter ?? !touchFirst);
    submitOnEnterRef.current = submitOnEnter ?? !touchFirst;
    const onBackspaceRef = useRef(onBackspaceOnEmpty);
    onBackspaceRef.current = onBackspaceOnEmpty;
    const onUploadErrorRef = useRef(onUploadError);
    onUploadErrorRef.current = onUploadError;
    const failedUploadsRef = useRef(0);
    // Mirror slashCommands in a ref so the suggestion extension's
    // closure always reads the latest list without re-creating the
    // editor when TanStack Query refreshes the data.
    const slashCommandsRef = useRef(slashCommands);
    slashCommandsRef.current = slashCommands;
    const slashCommandsLoadingRef = useRef(slashCommandsLoading);
    slashCommandsLoadingRef.current = slashCommandsLoading;
    const onAppPromptRef = useRef(onAppPrompt);
    onAppPromptRef.current = onAppPrompt;
    const onSlashMenuOpenRef = useRef(onSlashMenuOpen);
    onSlashMenuOpenRef.current = onSlashMenuOpen;
    const mentionFilesRef = useRef(mentionFiles);
    mentionFilesRef.current = mentionFiles;
    const sourceChatIdRef = useRef(sourceChatId);
    sourceChatIdRef.current = sourceChatId;
    // Connected apps' @ search for this chat: debounced, with a short cache that a new chat starts over.
    const appMentionSearch = useMemo(() => sourceChatId
      ? debouncedAppMentionSearch((query, signal) => trpcClient.appMentions.search.query({ chatId: sourceChatId, query }, { signal }))
      : null, [sourceChatId]);
    const appMentionSearchRef = useRef(appMentionSearch);
    appMentionSearchRef.current = appMentionSearch;
    const searchMentionEntitiesRef = useRef(searchMentionEntities);
    searchMentionEntitiesRef.current = searchMentionEntities;
    const mentionAgentsRef = useRef(mentionAgents);
    mentionAgentsRef.current = mentionAgents;
    const mentionScratchpadRef = useRef(mentionScratchpad);
    mentionScratchpadRef.current = mentionScratchpad;
    const mentionReferenceFoldersRef = useRef(mentionReferenceFolders);
    mentionReferenceFoldersRef.current = mentionReferenceFolders;
    const loadReferenceTreeRef = useRef(loadReferenceTree);
    loadReferenceTreeRef.current = loadReferenceTree;
    const prsRef = useRef(prs);
    prsRef.current = prs;
    const issuesRef = useRef(issues);
    issuesRef.current = issues;
    // Mirror the recall ring in a ref so the keymap (built once) always
    // reads the latest sent-message list without re-creating the editor.
    const historyRef = useRef(history);
    historyRef.current = history;

    // ─── Sent-message recall (ArrowUp / ArrowDown) ────────────────
    //
    // `historyIndexRef` is the ring position — null means "showing the
    // live draft, not navigating". `historyStashRef` holds the draft
    // captured when navigation began so ArrowDown past the newest entry
    // can hand it back (null there means the draft was empty). Both are
    // refs (no re-render) and reset whenever the doc is replaced out from
    // under navigation: send/clear, failed-send restore, draft-key switch.
    const historyIndexRef = useRef<number | null>(null);
    // `theirs` marks one another window wrote while this one was navigating.
    const historyStashRef = useRef<EditorSnapshot & { theirs?: boolean } | null>(null);
    const resetHistoryNav = useCallback(() => {
      historyIndexRef.current = null;
      historyStashRef.current = null;
    }, []);
    // The keymap is built once (deps []) but the recall handler closes over
    // callbacks defined further down; route through a ref so the keymap
    // calls the latest implementation without being recreated.
    const recallRef = useRef<(ed: Editor, direction: RecallDirection) => boolean>(() => false);

    const KeymapExtension = useMemo(
      () =>
        Extension.create({
          name: 'chatInputKeymap',
          addKeyboardShortcuts() {
            return {
              Enter: () => {
                // Touch-first device (or submitOnEnter=false): Enter is a
                // newline, like the native return key. Send is the button
                // or Mod+Enter. Open `/ @ #` menus take Enter first (their
                // plugins run at a higher priority), so it still picks there.
                if (!submitOnEnterRef.current) {
                  return this.editor.commands.setHardBreak();
                }
                onSubmitRef.current?.('enter');
                return true;
              },
              'Shift-Enter': () => this.editor.commands.setHardBreak(),
              'Mod-Enter': () => {
                onSubmitRef.current?.('mod-enter');
                return true;
              },
              // Shell-style recall. Only fires when the caret sits at the
              // recall edge with an empty ring available (see `applyRecall`),
              // otherwise returns false so the arrow performs its normal
              // caret motion. Open suggestion menus intercept the arrows
              // first (their plugins run before this keymap), so `/ @ #`
              // navigation is unaffected.
              ArrowUp: () => recallRef.current(this.editor, 'prev'),
              ArrowDown: () => recallRef.current(this.editor, 'next'),
              Backspace: () => {
                if (!this.editor.isEmpty) return false;
                onBackspaceRef.current?.();
                return false;
              },
            };
          },
        }),
      [],
    );

    // Editor handle is captured at construction; uploadAndInsert needs
    // to read the latest editor instance to call commands on it.
    const editorRef = useRef<Editor | null>(null);

    // Draft persistence. Keys can change while the editor stays mounted
    // (e.g. the execution composer is reused across session switches),
    // so we track the key the current content "belongs to" and flush
    // synchronously on key change before loading the next.
    const draftKeyRef = useRef(draftKey);
    // Each key's draft as this editor last read or wrote it, null when
    // there was none. Until a key is in here we must not let a transient
    // empty `onUpdate`, which fires while the editor is being populated on
    // mount, delete the draft we're about to restore. See
    // `draftStorageAction` for the full rationale.
    const keptRef = useRef<Map<string, string | null>>(new Map());

    const editorHasPendingChip = useCallback((ed: Editor): boolean => {
      // A pending chip serializes as a spinner with no fileName, so
      // sending would silently drop the file. The composer disables Send
      // while pending. Shared pure helper so the same predicate is
      // unit-tested in `pending-uploads.test.ts`.
      return hasPendingFileChip(ed.getJSON() as ProseMirrorJSONNode, FILE_CHIP_NAME);
    }, []);
    /** What to keep of the draft, or null when that's nothing. */
    const draftDoc = useCallback((ed: Editor) => ed.isEmpty ? null : withoutPendingFiles(ed.getJSON() as ProseMirrorJSONNode, FILE_CHIP_NAME), []);

    /** What this box holds of a chat's draft, as it's stored. */
    const draftHeld = useCallback((key: string, ed: Editor): string | null => {
      // While navigating sent-message history the visible doc is a
      // recalled message, not the user's draft. The stashed pre-navigation
      // draft is, so a session switch mid-recall doesn't overwrite the real
      // draft with a recalled message.
      const doc = historyIndexRef.current !== null ? historyStashRef.current?.doc : draftDoc(ed);
      return doc ? encodeChatDraft(key, doc) : null;
    }, [draftDoc]);

    /** Put a stored draft in the box, which then has nothing of its own to save. */
    const showDraft = useCallback((ed: Editor, key: string, doc: unknown) => {
      // Said before the text goes in, since that calls `triggerDraftSave`, and after, since the editor may write it another way.
      keptRef.current.set(key, encodeChatDraft(key, doc));
      // Not something typed here, so undo never takes it back or brings the last chat's words in.
      ed.chain().setMeta('addToHistory', false).setContent(doc as Parameters<typeof ed.commands.setContent>[0], { emitUpdate: true }).run();
      forgetUndo(ed.view);
      keptRef.current.set(key, draftHeld(key, ed));
      ed.commands.setTextSelection(ed.state.doc.content.size);
    }, [draftHeld]);

    // Handle one recall keypress. Returns true when it swapped the doc
    // (consuming the key), false to let the arrow move the caret normally.
    // The pure ring math lives in `history-recall.ts`; here we gate on
    // caret geometry and drive the Tiptap content swap.
    const applyRecall = useCallback(
      (ed: Editor, direction: RecallDirection): boolean => {
        const { selection } = ed.state;
        // Range selections mean the user is selecting text — let the arrow
        // extend/collapse it rather than hijacking for recall.
        if (!selection.empty) return false;
        // A pending upload would be stashed as an unrestorable spinner chip;
        // skip recall until it resolves (Send is disabled then too). And words
        // being spoken belong to the draft they were started in.
        if (editorHasPendingChip(ed) || isDictating(ed)) return false;
        const { $from } = selection;
        // Defensive: a doc-level / gap-cursor selection has no enclosing
        // textblock, so `before()`/`after()` below would throw. Never happens
        // for a normal text caret (depth ≥ 1) in this inline-only schema.
        if ($from.depth === 0) return false;
        // The caret must be on the first (Up) / last (Down) visual line of
        // the whole document. `endOfTextblock` reads DOM coordinates, so it
        // honors soft-wrapped lines and hard breaks; the block-position
        // guard covers the rare multi-paragraph doc (pasted content).
        if (direction === 'prev') {
          if (!ed.view.endOfTextblock('up') || $from.before() !== 0) return false;
        } else {
          if (!ed.view.endOfTextblock('down') || $from.after() !== ed.state.doc.content.size) {
            return false;
          }
        }
        const ring = historyRef.current ?? [];
        const step = recallStep(historyIndexRef.current, ring.length, direction);
        if (!step) return false;
        // Snapshot the in-progress draft on the first step in so ArrowDown
        // past the newest entry can restore it (null = the draft was empty).
        if (step.captureStash) {
          historyStashRef.current = ed.isEmpty ? null : { doc: ed.getJSON() };
        }
        if (step.nextIndex === null) {
          // Stepped out the bottom of history — hand the stashed draft back.
          const stash = historyStashRef.current;
          resetHistoryNav();
          if (stash) {
            ed.chain().setContent(stash.doc as never, { emitUpdate: true }).focus('end').run();
          } else {
            ed.chain().clearContent(true).focus().run();
          }
        } else {
          // Set the index before swapping content: the `emitUpdate` below
          // runs `onUpdate` synchronously, and `triggerDraftSave` keys off a
          // non-null index to skip persisting the recalled (scratch) text.
          historyIndexRef.current = step.nextIndex;
          ed
            .chain()
            .setContent(textToDocJSON(ring[step.nextIndex] ?? '') as never, { emitUpdate: true })
            .focus('end')
            .run();
        }
        return true;
      },
      [editorHasPendingChip, resetHistoryNav],
    );
    recallRef.current = applyRecall;

    /**
     * The same chat in another window has the same unsent message. What was
     * typed there shows here, and once it's sent there it's gone here too,
     * around a file on its way up or words being spoken in this window.
     */
    const takeStored = useCallback((ed: Editor, key: string, stored: string | null) => {
      const kept = keptRef.current.get(key);
      if (kept === undefined || stored === kept) return;
      if (stored === draftHeld(key, ed)) { keptRef.current.set(key, stored); return; }
      const doc = stored && decodeChatDraft(key, stored, homeScope);
      if (stored && !doc) return;
      // The box shows a recalled message, and the draft waits behind it.
      if (historyIndexRef.current !== null) {
        historyStashRef.current = doc ? { doc, theirs: true } as EditorSnapshot & { theirs: boolean } : null;
        keptRef.current.set(key, doc ? encodeChatDraft(key, doc) : null);
        return;
      }
      const { schema } = ed;
      const nodeOf = (value: unknown) => value ? schema.nodeFromJSON(value) : schema.topNodeType.createAndFill()!;
      const change = mergeDraft(ed.state, nodeOf(kept && decodeChatDraft(key, kept, homeScope)), nodeOf(doc));
      keptRef.current.set(key, stored);
      if (change.docChanged) ed.view.dispatch(change.setMeta(FROM_OTHER_WINDOW, true));
    }, [homeScope, draftHeld]);

    /** Keep what changed here since the draft was read or last written. False when that isn't stored. */
    const writeDraftSync = useCallback((key: string): boolean => {
      const ed = editorRef.current;
      if (!ed) return false;
      const storageKey = `${DRAFT_STORAGE_PREFIX}${key}`;
      if (draftStorageAction({ draft: draftHeld(key, ed), kept: keptRef.current.get(key) }) === 'skip') return keptRef.current.has(key);
      let draft: string | null;
      try {
        // Another window may have written since, and this one not heard yet.
        if (!ed.isDestroyed) takeStored(ed, key, window.localStorage.getItem(storageKey));
        draft = draftHeld(key, ed);
        if (draft === null) window.localStorage.removeItem(storageKey);
        else window.localStorage.setItem(storageKey, draft);
        if (window.localStorage.getItem(storageKey) !== draft) return false;
      } catch {
        // Quota exceeded / storage disabled / SSR.
        return false;
      }
      keptRef.current.set(key, draft);
      return true;
    }, [draftHeld, takeStored]);

    const triggerDraftSave = useCallback(() => {
      const key = draftKeyRef.current;
      if (!key) return;
      const ed = editorRef.current;
      if (!ed) return;
      // Recalled sent messages are transient scratch — never persist them as
      // the draft. The pre-navigation draft is already stashed and is what
      // `writeDraftSync` flushes on a mid-recall key switch / unmount.
      if (historyIndexRef.current !== null) return;
      // At once, so nothing is lost when the process ends before a timer or an
      // unmount runs, and so a sent message is gone from here even if the user
      // leaves right after. Before the draft is loaded this does nothing.
      writeDraftSync(key);
    }, [writeDraftSync]);

    /**
     * Core upload path. Inserts a pending placeholder chip with a
     * spinner immediately so the user sees the file land where they
     * dropped/pasted. When the upload resolves, we walk the doc to
     * find the placeholder by `pendingId` and swap in the real
     * Attachment attrs. On failure, we remove the placeholder and throw.
     * Every way in goes through `uploadAndInsertSafe` below, which says
     * what went wrong.
     */
    const uploadAndInsert = useMemo(
      () => async (file: File | Blob, name: string) => {
        if (!attachmentsEnabledRef.current) throw new Error('This chat cannot carry attachments.');
        const ed = editorRef.current;
        if (!ed) return;
        const pendingId = uuidv7();
        const fileSize = 'size' in file ? file.size : 0;
        const fileMime = file instanceof File && file.type ? file.type : 'application/octet-stream';

        ed.commands.insertFileChip({
          fileName: '',
          originalName: name,
          mimeType: fileMime,
          size: fileSize,
          uploadedAt: '',
          pending: true,
          pendingId: pendingId,
        });

        try {
          const att = await uploadAttachment(file, name);
          replacePendingChip(ed, pendingId, att);
        } catch (err) {
          failedUploadsRef.current++; // First: a message waiting for this file looks once the chip is gone.
          removePendingChip(ed, pendingId);
          throw err;
        }
      },
      [],
    );

    const uploadAndInsertSafe = useMemo(
      () => async (file: File | Blob, name: string) => {
        try {
          await uploadAndInsert(file, name);
        } catch (err) {
          const e = err instanceof Error ? err : new Error(String(err));
          if (onUploadErrorRef.current) {
            onUploadErrorRef.current(e);
          } else {
            // Sonner is mounted at the layout root; safe to call from
            // anywhere. Truncate name in case it's a long pasted text
            // filename like `pasted_text_2026-05-11-...`.
            const shortName = name.length > 40 ? `${name.slice(0, 37)}…` : name;
            toast.error(`Couldn't attach ${shortName}`, { description: apiErrorText(e) });
          }
        }
      },
      [uploadAndInsert],
    );

    const PasteDropExtension = useMemo(
      () => buildPasteHandler(uploadAndInsertSafe, () => attachmentsEnabledRef.current, () => thisHomeRef.current),
      [uploadAndInsertSafe],
    );

    const editor = useEditor({
      // contenteditable doesn't render server-side; defer the editor
      // until the client takes over, otherwise React 19 hydration
      // mismatches and Tiptap's older "editor not yet immediately
      // rendered" warning both fire.
      immediatelyRender: false,
      content: initialText ? textToDocJSON(initialText) : undefined,
      extensions: [
        // StarterKit gives document/paragraph/text/hardBreak/history
        // for free — disable everything else so this stays a tiny
        // single-utterance editor (no headings, lists, marks, etc).
        StarterKit.configure({
          heading: false,
          bulletList: false,
          orderedList: false,
          listItem: false,
          blockquote: false,
          codeBlock: false,
          horizontalRule: false,
          bold: false,
          italic: false,
          strike: false,
          code: false,
        }),
        // Read when drawn, so a new placeholder shows without rebuilding the editor.
        Placeholder.configure({ placeholder: () => placeholderRef.current ?? '' }),
        FileChipNode,
        PrChipNode,
        IssueChipNode,
        MentionChipNode,
        EntityChipNode,
        AppSnippetNode,
        SourceChipNode,
        SlashChipNode,
        PasteDropExtension,
        DictationExtension,
        SlashMenuExtension.configure({
          getCommands: () => slashCommandsRef.current ?? [],
          isLoading: () => slashCommandsLoadingRef.current ?? false,
          onAppPrompt: () => onAppPromptRef.current,
          onOpen: () => onSlashMenuOpenRef.current,
        }),
        MentionMenuExtension.configure({
          getScopeKey: () => sourceChatIdRef.current,
          searchSources: (query, filter, groupId, signal) => sourceChatIdRef.current
            ? trpcClient.chatSources.search.query({ chatId: sourceChatIdRef.current, query, filter, groupId }, { signal })
            : Promise.resolve({ items: [], total: 0 }),
          searchAppMentions: (query, signal) => appMentionSearchRef.current?.(query, signal) ?? Promise.resolve(null),
          getFileEntries: () => mentionFilesRef.current ?? [],
          searchEntities: (search) =>
            searchMentionEntitiesRef.current?.(search) ??
            Promise.resolve({ tasks: [], notes: [], totals: { tasks: 0, notes: 0 } }),
          getAgents: () => mentionAgentsRef.current ?? [],
          hasScratchpad: () => mentionScratchpadRef.current ?? false,
          getReferenceFolders: () => mentionReferenceFoldersRef.current ?? [],
          loadReferenceTree: (id: string) =>
            loadReferenceTreeRef.current?.(id) ?? Promise.resolve([]),
          // PRs live under the `@` picker's `#` filter (`@#193`); there is
          // no separate `#` trigger anymore.
          getPrs: () => prsRef.current ?? [],
          getIssues: () => issuesRef.current ?? [],
        }),
        KeymapExtension,
      ],
      editorProps: {
        attributes: () => ({
          class: cn(
            'outline-none text-[13px] text-foreground leading-snug',
            'min-h-[20px] max-h-[200px] scrolls-down',
            'px-3 pt-2.5 pb-2 break-words',
          ),
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-readonly': editableRef.current ? 'false' : 'true',
          'aria-label': ariaLabel ?? placeholder ?? 'Message',
        }),
      },
      editable: !disabled,
      onUpdate({ editor, transaction }) {
        hot('editor onUpdate ChatInputEditor');
        onContentChange?.(!editor.isEmpty);
        onTextChangeRef.current?.(buildMarkerOutput(editor).text);
        // Pending-upload state flips here too: inserting a placeholder
        // chip, resolving it, and removing it on failure all dispatch a
        // doc-changing transaction that runs onUpdate. The parent uses
        // this to disable Send while an upload is in flight.
        onPendingUploadsChange?.(editorHasPendingChip(editor));
        // What another window wrote is already kept.
        if (!transaction.getMeta(FROM_OTHER_WINDOW)) triggerDraftSave();
      },
    });

    editorRef.current = editor;

    // The placeholder can change while the editor lives (the composer names
    // the queue's keys while its chat works). An empty transaction redraws it.
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      editor.view.dom.setAttribute('aria-label', ariaLabel ?? placeholder ?? 'Message');
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
    }, [editor, placeholder, ariaLabel]);

    useEffect(() => {
      if (!editor) return;
      editor.setEditable(!disabled);
    }, [editor, disabled]);

    // Load/swap drafts when the editor mounts or the key changes. The
    // previous key's content is flushed synchronously first so a fast
    // session switch doesn't lose A's draft or mis-route it to B.
    useLayoutEffect(() => {
      if (!editor) return;
      const previousKey = draftKeyRef.current;
      if (previousKey && previousKey !== draftKey) {
        writeDraftSync(previousKey);
      }
      draftKeyRef.current = draftKey;
      // The doc is about to be replaced with this key's draft, so any recall
      // navigation from the previous key is over. Reset after the flush
      // above (which still needs the stash) so history state doesn't leak
      // across a session switch.
      resetHistoryNav();
      if (!draftKey) return;
      try {
        const doc = restoreChatDraft(window.localStorage, draftKey, homeScope, personalDrafts);
        if (doc) {
          showDraft(editor, draftKey, doc);
          return scheduleEditorAutoFocus(editor.view.dom, () => {
            if (!editor.isDestroyed) editor.view.focus();
          });
        }
      } catch { /* Unavailable storage never replaces the live document. */ }
      // No draft for this key, so from here on an empty editor genuinely
      // means "user cleared it" and what's typed is new. The populate-time
      // empty `onUpdate` that fired before this found nothing kept and skipped.
      keptRef.current.set(draftKey, null);
      // Only wipe the editor if we're switching *between* keys; on the very
      // first mount (previousKey undefined) leave whatever the editor was
      // constructed with intact.
      if (previousKey && previousKey !== draftKey) {
        editor.chain().setMeta('addToHistory', false).clearContent(true).run();
        forgetUndo(editor.view);
      }
    }, [editor, draftKey, homeScope, personalDrafts, writeDraftSync, resetHistoryNav, showDraft]);

    useEffect(() => {
      const follow = (event: StorageEvent) => {
        const key = draftKeyRef.current;
        const ed = editorRef.current;
        if (!key || !ed || ed.isDestroyed || event.key !== DRAFT_STORAGE_PREFIX + key) return;
        // As it is now. The event can come after this window took that in and wrote more.
        takeStored(ed, key, window.localStorage.getItem(event.key));
      };
      window.addEventListener('storage', follow);
      return () => window.removeEventListener('storage', follow);
    }, [takeStored]);

    // Apps hands references to an exact chat. Hydrate its existing draft first,
    // append a real chip, and leave sending and access approval to the person.
    // A starter prompt (Try in chat) goes after its chip on a line of its own,
    // below anything already typed, so it never overwrites a draft.
    useEffect(() => {
      if (!editor || !sourceChatId || disabled) return;
      return receiveChatSources(sourceChatId, ({ sourceRef, prompt }) => {
        if (editor.isDestroyed || !editor.isEditable) return false;
        let present = false;
        editor.state.doc.descendants(node => {
          if (node.type.name === SOURCE_CHIP_NAME && node.attrs.sourceRef === sourceRef) present = true;
        });
        if (!prompt) return present || editor.chain().focus('end').insertSourceChip({ sourceRef }).insertContent(' ').run();
        if (present && editor.getText().includes(prompt)) return editor.chain().focus('end').run();
        const line = { type: 'paragraph', content: [{ type: SOURCE_CHIP_NAME, attrs: { sourceRef } }, { type: 'text', text: ` ${prompt}` }] };
        return editor.isEmpty
          ? editor.chain().setContent({ type: 'doc', content: [line] }, { emitUpdate: true }).focus('end').run()
          : editor.chain().insertContentAt(editor.state.doc.content.size, line).focus('end').run();
      });
    }, [editor, sourceChatId, disabled]);

    // Register after this key's saved draft has been restored. App suggestions
    // append a paragraph, preserving typed text, chips and history: text,
    // titled items and files from connected apps, or a line of plain text.
    // What a connected app writes lands in the draft, for the person to send.
    useEffect(() => {
      const base = draftKey ? draftIdentity(draftKey).base : '';
      if (!editor || !base.startsWith('exec:')) return;
      const appendParagraph = (content: Record<string, unknown>[]) => {
        if (editor.isDestroyed) return;
        if (content.length) {
          const line = { type: 'paragraph', content };
          if (editor.isEmpty) editor.commands.setContent({ type: 'doc', content: [line] }, { emitUpdate: true });
          else editor.commands.insertContentAt(editor.state.doc.content.size, line);
        }
        editor.commands.focus('end');
      };
      return registerAppChatComposer(base.slice(5), (text) => appendParagraph(text ? [{ type: 'text', text }] : []), {
        appendParts: (parts) => appendParagraph(appPartsContent(parts)),
      });
    }, [editor, draftKey]);

    useEffect(() => {
      editor?.storage.slashMenu?.refresh();
    }, [editor, slashCommands, slashCommandsLoading]);

    // A reload verifies the same retained JSON used on mount. Failed storage
    // or an uploading chip leaves the live editor open, never silently lost.
    useEffect(() => registerChatDraftWriter(editorRef, () => {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return true;
      if (editorHasPendingChip(ed)) return false;
      const key = draftKeyRef.current;
      if (!key) return ed.isEmpty;
      return writeDraftSync(key);
    }), [writeDraftSync, editorHasPendingChip]);

    // Final flush on unmount, when the editor tears down (page nav, parent
    // unmount). Spoken words that arrive later are added to what's saved here.
    useLayoutEffect(() => {
      return () => {
        const key = draftKeyRef.current;
        if (key) writeDraftSync(key);
      };
    }, [writeDraftSync]);

    // Global hotkey focuses the chat input. More than one composer can be
    // on screen (an agent's main chat with a chat beside it), so every
    // composer registers and the first listener to see the key sends it to
    // the one `composer-focus.ts` picks: the last focused while it still
    // shows, else the first on screen. Skip when focus is in another rich
    // editor (note/task body) so the user's italic shortcut still works
    // there. Plain inputs/textareas don't bind Cmd+I, so it's safe to
    // steal from those.
    useEffect(() => {
      if (!editor) return;
      const entry: ComposerEntry = {
        el: editor.view.dom,
        focus: () => editor.chain().focus('end').run(),
        insertPull: (pull) => {
          if (editor.isDestroyed || !editor.isEditable) return;
          // Added from outside the draft (Code review's Add to chat), so it
          // goes at the end, not wherever the caret was last left.
          const away = !editor.view.hasFocus();
          // Focus immediately so the next space types in the draft.
          editor.view.focus();
          let present = false;
          editor.state.doc.descendants(node => {
            if (node.type.name === PR_CHIP_NAME && node.attrs.url?.toLowerCase() === pull.url.toLowerCase()) present = true;
          });
          if (present) return;
          const { selection } = editor.state;
          if (away) editor.commands.setTextSelection(editor.state.doc.content.size);
          else if (!selection.empty) editor.commands.setTextSelection(selection.to);
          const prev = editor.state.selection.$from.nodeBefore;
          const chain = editor.chain();
          if (prev && (!prev.isText || !/\s$/.test(prev.text ?? ''))) chain.insertContent(' ');
          chain.insertPrChip(pull).insertContent(' ').run();
        },
        insertParts: (parts) => {
          if (editor.isDestroyed || !editor.isEditable) return;
          const { doc } = editor.state;
          const last = doc.lastChild;
          const from = last?.type.name === 'paragraph' && !last.content.size ? doc.content.size - last.nodeSize : doc.content.size;
          editor.chain().insertContentAt({ from, to: doc.content.size }, [{ type: 'paragraph', content: appPartsContent(parts) }, { type: 'paragraph' }]).run();
          editor.commands.setTextSelection(editor.state.doc.content.size);
          // At once, so what they type next goes here.
          editor.view.focus();
        },
        insert: (text) => editor.chain().focus('end').insertContent(text).run(),
      };
      const unregister = registerComposer(entry);
      const onEditorFocus = () => noteComposerFocus(entry);
      editor.on('focus', onEditorFocus);
      const handler = (e: KeyboardEvent) => {
        if (e.defaultPrevented || !matchesHotkey(e, HOTKEYS.focusChatInput)) return;
        const target = e.target;
        if (target instanceof HTMLElement) {
          const ce = target.closest('[contenteditable="true"]');
          if (ce && !isComposerElement(ce)) return;
        }
        const to = composerTarget();
        if (!to) return;
        e.preventDefault();
        to.focus();
      };
      window.addEventListener('keydown', handler);
      return () => {
        window.removeEventListener('keydown', handler);
        editor.off('focus', onEditorFocus);
        unregister();
      };
    }, [editor]);

    // Tell the composer whether ⌘I comes here, for its "to focus" hint.
    const onHotkeyTargetChangeRef = useRef(onHotkeyTargetChange);
    useEffect(() => {
      onHotkeyTargetChangeRef.current = onHotkeyTargetChange;
    }, [onHotkeyTargetChange]);
    useEffect(() => {
      if (!editor) return;
      const dom = editor.view.dom;
      const update = () => onHotkeyTargetChangeRef.current?.(composerTarget()?.el === dom);
      update();
      return subscribeComposers(update);
    }, [editor]);

    useImperativeHandle(
      ref,
      (): ChatInputEditorHandle => ({
        isEmpty: () => editor?.isEmpty ?? true,
        hasPendingUploads: () => (editor ? editorHasPendingChip(editor) : false),
        failedUploads: () => failedUploadsRef.current,
        isFocused: () => editor?.isFocused ?? false,
        textLength: () => (editor ? editor.state.doc.textContent.length : 0),
        focus: (opts) => {
          if (!editor) return;
          editor
            .chain()
            .focus(opts?.end ? 'end' : undefined)
            .run();
        },
        scheduleAutoFocus: () => {
          if (!editor || editor.isDestroyed) return () => {};
          return scheduleEditorAutoFocus(editor.view.dom, () => {
            // Tiptap's focus command adds an unguarded animation frame.
            // ProseMirror focuses synchronously after our final-frame guard.
            if (!editor.isDestroyed) editor.view.focus();
          });
        },
        clear: () => {
          if (!editor) return;
          // A send/clear ends any recall navigation. The stashed draft is
          // intentionally discarded (the user committed the recalled text),
          // unless another window wrote it: that one is still being written.
          const waiting = historyStashRef.current;
          resetHistoryNav();
          if (waiting?.theirs && draftKeyRef.current) showDraft(editor, draftKeyRef.current, waiting.doc);
          else editor.commands.clearContent(true);
        },
        insertTextAtCursor: (text) => {
          if (!editor) return;
          editor.chain().focus().insertContent(text).run();
        },
        dictation: {
          active: () => !!editor && isDictating(editor),
          start: () => { if (editor && !editor.isDestroyed) startDictation(editor); },
          note: (text) => { if (editor && !editor.isDestroyed) noteDictation(editor, text); },
          show: (text, since) => { if (editor && !editor.isDestroyed) showDictation(editor, text, since); },
          finish: (text, since) => {
            if (!editor || editor.isDestroyed) return false;
            resetHistoryNav();
            const placed = finishDictation(editor, text, since);
            // Ready to go on typing, where a key press can send. Never taken from
            // another field the person went to meanwhile, or raising a phone's keyboard.
            const typingIn = document.activeElement?.closest('input, textarea, [contenteditable="true"]');
            if (submitOnEnterRef.current && !typingIn) editor.view.focus();
            return placed;
          },
          discard: () => { if (editor && !editor.isDestroyed) discardDictation(editor); },
          end: () => editor && !editor.isDestroyed ? endDictation(editor) : '',
        },
        insertAppPrompt: (sourceRef, parts) => {
          if (!editor || editor.isDestroyed) return;
          const content = [
            ...(sourceRef ? [{ type: SOURCE_CHIP_NAME, attrs: { sourceRef } }, { type: 'text', text: ' ' }] : []),
            ...appPartsContent(parts),
          ];
          if (content.length) editor.chain().focus().insertContent(content).run();
          else editor.commands.focus();
        },
        insertEntityChip: (attrs) => {
          if (!editor) return;
          editor
            .chain()
            .focus()
            .insertEntityChip(attrs)
            .insertContent(' ')
            .run();
        },
        snapshot: () => {
          if (!editor || editor.isEmpty) return null;
          return { doc: editor.getJSON() };
        },
        restore: (snap) => {
          if (!editor) return;
          // A failed-send rollback puts the real draft back — end any recall
          // navigation so the restored text is treated as the live draft.
          resetHistoryNav();
          // `setContent` with `emitUpdate: true` so `onUpdate` runs and
          // the parent's `hasContent` flips back to true after a
          // failed-send rollback. Focus to the end matches what the
          // editor was at right before send (typing position).
          editor.chain().setContent(snap.doc as never, { emitUpdate: true }).focus('end').run();
        },
        uploadFile: (file, name) => {
          // The file came from outside the editor (the + menu, a drop on the
          // transcript), and focus stayed out there: on the button that picked
          // it, the next Enter opened the file picker again instead of sending.
          // Bring it back wherever Enter sends. A touch composer keeps its
          // focus, so attaching a photo doesn't raise the keyboard.
          if (editor && submitOnEnterRef.current) editor.commands.focus();
          return uploadAndInsertSafe(file, name ?? (file as File).name ?? 'upload');
        },
        openMentionMenu: (prefix = '') => {
          if (!editor) return;
          // Tiptap's focus command waits a frame, too late for a phone's keyboard.
          editor.view.focus();
          const before = editor.state.selection.$from.nodeBefore;
          // The `@` menu opens only after a space, or at the start of a line.
          const space = before?.isText && !/\s$/.test(before.text ?? '') ? ' ' : '';
          editor.chain().insertContent(`${space}@${prefix}`).run();
        },
        openSkillMenu: () => {
          if (!editor) return;
          editor.view.focus();
          const firstNode = editor.state.doc.firstChild?.firstChild;
          if (firstNode?.type.name === SLASH_CHIP_NAME) {
            editor.chain().deleteRange({ from: 1, to: 1 + firstNode.nodeSize }).insertContentAt(1, '/').run();
            return;
          }
          // A command already there is the search, so a pick replaces it.
          const typed = /^\/\S*/.exec(editor.state.doc.firstChild?.textContent ?? '')?.[0];
          if (typed) {
            editor.commands.setTextSelection(1 + typed.length);
            editor.storage.slashMenu?.open();
          }
          else editor.commands.insertContentAt(1, '/');
        },
        getMarkerOutput: () => buildMarkerOutput(editor),
        getUiMessageParts: () => buildUiMessageParts(editor),
      }),
      [editor, uploadAndInsertSafe, editorHasPendingChip, resetHistoryNav, showDraft],
    );

    return (
      <EditorSourceProvider editor={editor} chatId={sourceChatId}><EditorContent
        editor={editor}
        className={cn(
          // Tiptap renders a `.ProseMirror` div inside; we let its
          // editorProps.attributes carry the layout classes so the
          // wrapper here is just a positioning shell.
          'flex-1 min-w-0',
          // Style placeholder via the extension's `is-editor-empty`
          // class. Otherwise placeholder bleeds into the chip when an
          // attachment exists with no typed text.
          //
          // A full-width float whose right margin cancels its width takes
          // no room on the line, so the caret still starts at the first
          // character. It keeps its real height, though, and the editor
          // (a scroll container, so it holds its floats) grows to fit every
          // line. The usual `h-0` float spilled a wrapped placeholder below
          // a one-line box, where it was cut off.
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground/50',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:w-full',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:-mr-[100%]',
          // "Transcribing…" takes the placeholder's place before the words are there.
          '[&_.ProseMirror_p.is-editor-empty:has([data-voice-note]:not(:empty))::before]:hidden',
          className,
        )}
      /></EditorSourceProvider>
    );
  },
);

// ─── Pending-chip helpers ────────────────────────────────────────
//
// Walk the doc to find a chip with the given `pendingId` (set at
// insert time). Swap its attrs to the real Attachment on success, or
// delete it on failure. Tiptap's transactional API gives us atomic
// updates — no flicker, no orphan chips on race.

function findPendingChip(editor: Editor, pendingId: string): { pos: number; size: number } | null {
  let found: { pos: number; size: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name !== FILE_CHIP_NAME) return true;
    if ((node.attrs as FileChipAttrs).pendingId === pendingId) {
      found = { pos, size: node.nodeSize };
      return false;
    }
    return true;
  });
  return found;
}

function replacePendingChip(editor: Editor, pendingId: string, attachment: Attachment): void {
  const hit = findPendingChip(editor, pendingId);
  if (!hit) return;
  const tr = editor.state.tr.setNodeMarkup(hit.pos, undefined, {
    ...attachment,
    pending: false,
    pendingId: '',
  } as FileChipAttrs);
  editor.view.dispatch(tr);
}

function removePendingChip(editor: Editor, pendingId: string): void {
  const hit = findPendingChip(editor, pendingId);
  if (!hit) return;
  const tr = editor.state.tr.delete(hit.pos, hit.pos + hit.size);
  editor.view.dispatch(tr);
}

// ─── App parts ───────────────────────────────────────────────────

/**
 * A connected app's message parts as one paragraph's content: text (with
 * its line breaks), titled items as `AppSnippetNode` chips with any files of
 * their own inside, and files as ordinary file chips, separated by spaces.
 * Exported for tests.
 */
export function appPartsContent(parts: readonly AppDraftPart[]): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = [];
  parts.forEach((part, index) => {
    if (index > 0) content.push({ type: 'text', text: ' ' });
    if (part.type === 'snippet') {
      content.push({ type: APP_SNIPPET_NAME, attrs: { title: part.title, text: part.text, files: part.files ?? [] } satisfies AppSnippetAttrs });
    } else if (part.type === 'file') {
      content.push({ type: FILE_CHIP_NAME, attrs: { ...part.attachment, pending: false, pendingId: '' } satisfies FileChipAttrs });
    } else {
      part.text.split('\n').forEach((line, lineIndex) => {
        if (lineIndex > 0) content.push({ type: 'hardBreak' });
        if (line) content.push({ type: 'text', text: line });
      });
    }
  });
  // A leading separator has nothing to separate.
  while (content[0]?.type === 'text' && content[0].text === ' ') content.shift();
  return content;
}

// ─── Output builders ─────────────────────────────────────────────

export function buildMarkerOutput(editor: Pick<Editor, 'state'> | null): { text: string; attachments: Attachment[] } {
  if (!editor) return { text: '', attachments: [] };
  const seenFileNames = new Set<string>();
  const attachments: Attachment[] = [];
  const lines: string[] = [];
  const attach = (file: Attachment) => {
    if (seenFileNames.has(file.fileName)) return;
    seenFileNames.add(file.fileName);
    attachments.push(file);
  };

  editor.state.doc.descendants((node) => {
    if (node.type.name === FILE_CHIP_NAME) {
      const attrs = node.attrs as FileChipAttrs;
      // Skip chips that are still uploading. Caller is expected to
      // disable Send while any chip is pending, but if a race slips
      // through (Enter pressed during the upload roundtrip), we'd
      // rather drop the placeholder than ship an empty fileName.
      if (attrs.pending || !attrs.fileName) return false;
      const { pending: _p, pendingId: _pid, ...persisted } = attrs;
      attach(persisted);
      // Marker token uses a double-bracket prefix so it doesn't collide
      // with real bracketed text the user might type. fileName is
      // `<uuidv7>.<ext>` — safe in a regex character class.
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + `[[file:${attrs.fileName}]]`;
      return false;
    }
    if (node.type.name === PR_CHIP_NAME) {
      // PR chips self-serialize to a full context line via `formatPrRef`.
      // Doing it here means the chip is self-contained — no dependency on
      // the PR list cache being fresh at send time.
      const attrs = node.attrs as PrChipAttrs;
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + formatPrRef(attrs);
      return false;
    }
    if (node.type.name === ISSUE_CHIP_NAME) {
      // Issue chips the same way, via `formatIssueRef`.
      const attrs = node.attrs as IssueChipAttrs;
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + formatIssueRef(attrs);
      return false;
    }
    if (node.type.name === MENTION_CHIP_NAME) {
      // File/folder chips emit `@<relative-path>` — same wire format
      // the manual `@<path>` typing path uses, so the agent sees one
      // canonical shape regardless of how the user composed it.
      const attrs = node.attrs as MentionChipAttrs;
      if (attrs.path) {
        lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + `@${attrs.path}`;
      }
      return false;
    }
    if (node.type.name === SOURCE_CHIP_NAME) {
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + sourceMarker(node.attrs.sourceRef);
      return false;
    }
    if (node.type.name === SLASH_CHIP_NAME) {
      const attrs = node.attrs as SlashChipAttrs;
      if (attrs.name) {
        lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + skillMarker(attrs.name);
      }
      return false;
    }
    if (node.type.name === APP_SNIPPET_NAME) {
      // A titled app item sends as its files and its text. Its title is only for the person.
      const attrs = node.attrs as AppSnippetAttrs;
      attrs.files.forEach(attach);
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + [...attrs.files.map(file => `[[file:${file.fileName}]]`), attrs.text].join(' ');
      return false;
    }
    if (node.type.name === ENTITY_CHIP_NAME) {
      // Task / note / agent / scratchpad chips emit `[[task:id]]`,
      // `[[note:id]]`, `[[agent:id]]` or `[[scratchpad]]`. The server-side
      // expandEntityMarkers resolves these into inline `<task>` / `<note>` /
      // `<agent>` / `<scratchpad>` blocks before dispatch.
      const attrs = node.attrs as EntityChipAttrs;
      const marker =
        attrs.kind === 'scratchpad'
          ? '[[scratchpad]]'
          : attrs.id
            ? `[[${attrs.kind}:${attrs.id}]]`
            : '';
      if (marker) {
        lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + marker;
      }
      return false;
    }
    if (node.type.name === 'paragraph') {
      lines.push('');
      return true;
    }
    if (node.isText) {
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + (node.text ?? '');
      return false;
    }
    if (node.type.name === 'hardBreak') {
      lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + '\n';
      return false;
    }
    return true;
  });

  // Drop the leading empty if the doc started with a paragraph (Tiptap
  // always wraps in one).
  while (lines.length && lines[0] === '') lines.shift();

  return { text: lines.join('\n').trim(), attachments };
}

export function buildUiMessageParts(editor: Pick<Editor, 'state'> | null): {
  parts: Array<{ type: 'text'; text: string } | FileUIPart>;
} {
  if (!editor) return { parts: [] };
  const parts: Array<{ type: 'text'; text: string } | FileUIPart> = [];
  let textBuf = '';

  const flushText = () => {
    if (textBuf.length > 0) {
      parts.push({ type: 'text', text: textBuf });
      textBuf = '';
    }
  };

  // Flush any pending text run, then push the file part immediately after,
  // so it keeps the position it has in the draft.
  const pushFile = (file: Attachment) => {
    flushText();
    parts.push({
      type: 'file',
      mediaType: file.mimeType,
      filename: file.originalName || file.fileName,
      url: attachmentUrl(file.fileName),
    });
  };

  editor.state.doc.descendants((node) => {
    if (node.type.name === FILE_CHIP_NAME) {
      const attrs = node.attrs as FileChipAttrs;
      // Skip pending chips — same rationale as buildMarkerOutput.
      if (attrs.pending || !attrs.fileName) return false;
      pushFile(attrs);
      return false;
    }
    if (node.type.name === PR_CHIP_NAME) {
      // PR chips inline as expanded text — the coordinator chat model
      // doesn't have a native PR part type, so we surface the context
      // as a text run that flows with the surrounding sentence.
      const attrs = node.attrs as PrChipAttrs;
      textBuf += formatPrRef(attrs);
      return false;
    }
    if (node.type.name === ISSUE_CHIP_NAME) {
      textBuf += formatIssueRef(node.attrs as IssueChipAttrs);
      return false;
    }
    if (node.type.name === MENTION_CHIP_NAME) {
      // File/folder chips inline as `@<path>` text — the path itself
      // is the canonical reference the agent acts on.
      const attrs = node.attrs as MentionChipAttrs;
      if (attrs.path) textBuf += `@${attrs.path}`;
      return false;
    }
    if (node.type.name === SOURCE_CHIP_NAME) {
      textBuf += sourceMarker(node.attrs.sourceRef);
      return false;
    }
    if (node.type.name === SLASH_CHIP_NAME) {
      const attrs = node.attrs as SlashChipAttrs;
      if (attrs.name) textBuf += skillMarker(attrs.name);
      return false;
    }
    if (node.type.name === APP_SNIPPET_NAME) {
      const attrs = node.attrs as AppSnippetAttrs;
      attrs.files.forEach(pushFile);
      textBuf += attrs.text;
      return false;
    }
    if (node.type.name === ENTITY_CHIP_NAME) {
      // Entity chips inline as `[[task:id]]` / `[[note:id]]` / `[[scratchpad]]`.
      // The coordinator chat doesn't hydrate these (that's an execution
      // path); we still emit the marker so a user looking at the message
      // later sees a stable reference token rather than a vanished chip.
      const attrs = node.attrs as EntityChipAttrs;
      const marker =
        attrs.kind === 'scratchpad'
          ? '[[scratchpad]]'
          : attrs.id
            ? `[[${attrs.kind}:${attrs.id}]]`
            : '';
      if (marker) textBuf += marker;
      return false;
    }
    if (node.type.name === 'paragraph') {
      // Tiptap wraps content in paragraph nodes. Add a newline between
      // paragraphs so multi-paragraph text reads naturally.
      if (textBuf.length > 0 && !textBuf.endsWith('\n')) textBuf += '\n';
      return true;
    }
    if (node.isText) {
      textBuf += node.text ?? '';
      return false;
    }
    if (node.type.name === 'hardBreak') {
      textBuf += '\n';
      return false;
    }
    return true;
  });

  flushText();

  // Trim trailing/leading whitespace on the very first/last text part
  // so the message doesn't ship with an opening newline from Tiptap's
  // outer paragraph wrapper.
  if (parts.length > 0) {
    const first = parts[0];
    if (first?.type === 'text') first.text = first.text.replace(/^\n+/, '');
    const last = parts[parts.length - 1];
    if (last?.type === 'text') last.text = last.text.replace(/\n+$/, '');
    // Drop any all-empty text parts that survived the trim.
    return { parts: parts.filter((p) => p.type !== 'text' || p.text.length > 0) };
  }

  return { parts };
}
