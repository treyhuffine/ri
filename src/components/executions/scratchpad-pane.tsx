'use client';

import { Button } from '@/components/system/button';
import { tasksApi } from '@/lib/api/tasks';
import { notesApi } from '@/lib/api/notes';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEditor, EditorContent } from '@tiptap/react';
import { RiStarterKit } from '@/components/editor/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Placeholder from '@tiptap/extension-placeholder';
import { Plus, Loader2, ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { hot } from '@/lib/_debug/hot-path';
import { useWorkstreamScratchpad } from '@/hooks/use-scratchpad';
import type { ScratchpadSaver } from '@/lib/client/scratchpad-saver';
import { replaceChanged } from '@/components/scratchpad/pad-target';
import { Tip } from '@/components/ui/tip';
import { useHomeStorageScope, useOptionalHomeContext } from '@/components/home/home-context';

interface ScratchpadPaneProps {
  /** The workstream whose pad this is. Every chat tab in it shows the same one. */
  executionId: string;
  /** The chat tab on screen, whose references a promoted task or note joins. */
  sessionId: string;
  workspaceId: string | null;
  /** Insert raw text into the composer (used by "Send to chat"). */
  onInsertText: (text: string) => void;
  /** Insert a task / note chip into the composer (used by Promote). */
  onInsertChip: (attrs: { kind: 'task' | 'note'; id: string; title: string }) => void;
  /**
   * Drop the caret into the editor on mount. True when the user just opened
   * the scratchpad, false when the panel restored it on load, so a restore
   * never steals focus from the message box.
   */
  autoFocus?: boolean;
}

const SAVE_DEBOUNCE_MS = 500;

/**
 * The Scratchpad view in the execution workbench panel. A private draft
 * space for the workstream, shared by every chat tab in it like the rest of
 * the panel (docs/scratchpad.md, "A workstream's pad"), so switching tabs
 * keeps the same editor, caret and undo. Single Tiptap editor, saved by the
 * same `ScratchpadSaver` as the personal pad (`useWorkstreamScratchpad`):
 * typing is kept in this browser until it's saved, a failed save says so and
 * retries, and another tab, device or team member's lines are merged in. The
 * body is Markdown text in the DB,
 * round-tripped through the @tiptap/markdown extension (getMarkdown on
 * save, markdown.parse on load) so multi-line notes survive a remount —
 * reloading the stored string as HTML collapsed every newline into one
 * block. Promote / Send-to-chat selection actions live in a thin toolbar
 * above the editor (visible whenever the user has a non-empty selection).
 *
 * The panel owns the chrome (tab, close, expand), so this just fills its
 * container.
 */
export function ScratchpadPane({
  executionId,
  sessionId,
  workspaceId,
  onInsertText,
  onInsertChip,
  autoFocus = false,
}: ScratchpadPaneProps) {
  const home = useOptionalHomeContext();
  const shared = home?.capabilities.privatePlanning === false;
  // A different sign-in on the same browser starts over with its own saver
  // and its own unsent typing.
  const viewer = useHomeStorageScope();
  return (
    <div className="flex flex-col h-full w-full bg-background" aria-label="Scratchpad">
      {shared && <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">This scratchpad is shared with everyone in this team.</p>}
      <ScratchpadEditor
        // A different workstream is a different scratchpad: remount so the
        // editor loads its text instead of carrying the last one's. Another
        // tab of the same workstream keeps this editor.
        key={`${executionId}:${viewer?.homeId ?? ''}:${viewer?.viewerId ?? ''}`}
        executionId={executionId}
        sessionId={sessionId}
        workspaceId={workspaceId}
        onInsertText={onInsertText}
        onInsertChip={onInsertChip}
        autoFocus={autoFocus}
      />
    </div>
  );
}

function ScratchpadEditor({
  executionId,
  sessionId,
  workspaceId,
  onInsertText,
  onInsertChip,
  autoFocus,
}: {
  executionId: string;
  sessionId: string;
  workspaceId: string | null;
  onInsertText: (text: string) => void;
  onInsertChip: (attrs: { kind: 'task' | 'note'; id: string; title: string }) => void;
  autoFocus: boolean;
}) {
  const { saver, snapshot, loadError, retry } = useWorkstreamScratchpad(executionId);
  // The editor waits for the stored text, so typing never starts on an empty
  // page and saves over what's there.
  if (!snapshot.ready) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 px-4 text-[12px] text-muted-foreground">
        {loadError ? (
          <>
            <span>Couldn&apos;t load the scratchpad.</span>
            <Button type="button" variant="secondary" size="sm" onClick={retry}>Try again</Button>
          </>
        ) : (
          <><Loader2 size={12} className="animate-spin" /> Loading…</>
        )}
      </div>
    );
  }
  return (
    <ScratchpadBody
      saver={saver}
      draft={snapshot.draft}
      revision={snapshot.revision}
      saving={snapshot.saving}
      error={snapshot.error}
      sessionId={sessionId}
      workspaceId={workspaceId}
      onInsertText={onInsertText}
      onInsertChip={onInsertChip}
      autoFocus={autoFocus}
    />
  );
}

/** The editor, from the moment the stored text has arrived. The saver owns what it shows (`ScratchpadSaver`). */
function ScratchpadBody({
  saver,
  draft,
  revision,
  saving,
  error,
  sessionId,
  workspaceId,
  onInsertText,
  onInsertChip,
  autoFocus,
}: {
  saver: ScratchpadSaver;
  draft: string;
  revision: number;
  saving: boolean;
  error: string | null;
  sessionId: string;
  workspaceId: string | null;
  onInsertText: (text: string) => void;
  onInsertChip: (attrs: { kind: 'task' | 'note'; id: string; title: string }) => void;
  autoFocus: boolean;
}) {
  // The editor starts from the text as it arrived. Everything after comes
  // through the saver's revisions below, never through the editor's content.
  const [initial] = useState(draft);
  const applied = useRef(revision);
  const [selectionText, setSelectionText] = useState('');

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      RiStarterKit.configure({
        codeBlock: false,
        horizontalRule: false,
      }),
      // Serialize/parse the body as Markdown, matching rich-editor.tsx.
      // Enables editor.getMarkdown() on save and editor.markdown.parse()
      // on load so paragraph breaks round-trip instead of collapsing.
      Markdown,
      Placeholder.configure({
        placeholder: 'Jot notes for this work. Every tab here shares them, and nothing is sent until you choose to.',
      }),
    ],
    content: initial,
    // Parse the stored string as Markdown, not HTML — otherwise Tiptap
    // treats a bare string as HTML and collapses its newlines.
    ...(initial ? { contentType: 'markdown' as const } : {}),
    editorProps: {
      attributes: {
        class: cn(
          'outline-none text-[12.5px] text-foreground leading-relaxed',
          'min-h-full px-4 pt-3 pb-6 break-words',
          'prose prose-sm dark:prose-invert max-w-none',
          '[&_p]:my-1.5 [&_ul]:my-1 [&_ol]:my-1',
        ),
        'aria-label': 'Scratchpad editor',
      },
    },
    onUpdate({ editor }) {
      hot('editor onUpdate Scratchpad');
      saver.edit(editor.getMarkdown());
    },
    onSelectionUpdate({ editor }) {
      const { from, to } = editor.state.selection;
      const sel = editor.state.doc.textBetween(from, to, '\n');
      setSelectionText(sel);
    },
  });

  // Text from outside this editor (another tab, device or team member, or a
  // merge) changes only the part that differs, so the caret stays where it
  // is. It isn't an edit here, so it neither saves again nor joins undo.
  useEffect(() => {
    if (!editor || revision === applied.current) return;
    applied.current = revision;
    queueMicrotask(() => {
      if (editor.isDestroyed || editor.getMarkdown() === draft) return;
      const json = editor.markdown?.parse(draft);
      if (!json) return;
      const tr = replaceChanged(editor.state, editor.schema.nodeFromJSON(json));
      if (tr) editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false));
    });
  }, [editor, revision, draft]);

  // Autofocus once Tiptap is mounted, when the user just opened the
  // scratchpad. A restored panel leaves focus where it was.
  useEffect(() => {
    if (!editor || !autoFocus) return;
    const t = setTimeout(() => editor.commands.focus('end'), 0);
    return () => clearTimeout(t);
  }, [editor, autoFocus]);

  // Click anywhere inside the editor surface focuses Tiptap. Without
  // this, clicks below the last text line (in the empty padding area)
  // wouldn't register — the user had to land on an actual line of
  // text or the slim padded strip around it.
  const handleSurfaceClick = () => {
    if (editor && !editor.isFocused) editor.commands.focus('end');
  };

  const hasSelection = selectionText.trim().length > 0;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <PromotionBar
        sessionId={sessionId}
        workspaceId={workspaceId}
        selectionText={selectionText}
        hasSelection={hasSelection}
        onInsertText={onInsertText}
        onInsertChip={onInsertChip}
      />
      {/* The whole surface is the click target so users can land
          anywhere — including the empty space below the last line —
          and start typing. `cursor-text` reinforces the affordance.
          Tiptap's `is-editor-empty` selector drives the placeholder
          render; the rules below mirror chat-input-editor.tsx so an
          empty scratchpad shows the placeholder prompt rather than an
          invisible void. */}
      <div
        className={cn(
          'flex-1 min-h-0 scrolls-down cursor-text',
          '[&_.ProseMirror]:min-h-full',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground/50',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0',
        )}
        onClick={handleSurfaceClick}
      >
        <EditorContent editor={editor} />
      </div>
      <div className="flex-shrink-0 flex items-center justify-between gap-2 px-3 py-1 border-t border-border text-[10px] text-muted-foreground/60">
        {/* A failed save stays said until one succeeds. The text is kept in
            this browser meanwhile and the saver keeps trying. */}
        <span role="status" className={cn('min-w-0 truncate', error && 'text-destructive')}>
          {error ? (
            error
          ) : saving ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 size={9} className="animate-spin" />
              Saving…
            </span>
          ) : (
            'Auto-saves while you type'
          )}
        </span>
        <span className="shrink-0">@scratchpad to reference in chat</span>
      </div>
    </div>
  );
}

function PromotionBar({
  sessionId,
  workspaceId,
  selectionText,
  hasSelection,
  onInsertText,
  onInsertChip,
}: {
  sessionId: string;
  workspaceId: string | null;
  selectionText: string;
  hasSelection: boolean;
  onInsertText: (text: string) => void;
  onInsertChip: (attrs: { kind: 'task' | 'note'; id: string; title: string }) => void;
}) {
  const qc = useQueryClient();
  const [pendingKind, setPendingKind] = useState<'task' | 'note' | null>(null);

  const promoteMutation = useMutation({
    meta: { carriesInput: true },
    mutationFn: async (input: { kind: 'task' | 'note'; text: string }) => {
      if (input.kind === 'task') {
        const firstLine = input.text.split('\n')[0]?.trim() ?? '';
        const title = firstLine.length > 0 ? firstLine.slice(0, 200) : 'Untitled task';
        return tasksApi.create( {
          title,
          body: input.text,
          workspaceId: workspaceId,
          rawInput: input.text,
        });
      }
      const firstLine = input.text.split('\n')[0]?.trim() ?? '';
      const title = firstLine.length > 0 ? firstLine.slice(0, 200) : 'Untitled note';
      return notesApi.create( {
        title,
        body: input.text,
        workspaceId: workspaceId,
      });
    },
    onSettled: (_data, _err, _input) => {
      setPendingKind(null);
    },
    onSuccess: (created, input) => {
      qc.invalidateQueries({ queryKey: ['session', sessionId, 'references'] });
      qc.invalidateQueries({ queryKey: ['session', sessionId, 'picker'] });
      qc.invalidateQueries({ queryKey: ['session', sessionId, 'entities'] });
      onInsertChip({ kind: input.kind, id: created.id, title: created.title || input.kind });
    },
  });

  const handlePromote = (kind: 'task' | 'note') => {
    if (!hasSelection || promoteMutation.isPending) return;
    setPendingKind(kind);
    promoteMutation.mutate({ kind, text: selectionText.trim() });
  };

  const handleSendToChat = () => {
    if (!hasSelection) return;
    // Insert raw selection text into the composer; not a marker —
    // pasting is the right model here so the agent reads the selection
    // directly in the next turn.
    onInsertText(selectionText.trim() + ' ');
  };

  return (
    <div
      className={cn(
        'flex-shrink-0 flex items-center gap-1 px-3 py-1.5 border-b border-border',
        'bg-muted/20',
      )}
    >
      <span className="text-[10px] text-muted-foreground/60">
        {hasSelection ? 'Selection:' : 'Select text to promote'}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Tip label="Create a task from the selection">
          <Button
            type="button"
            disabled={!hasSelection || promoteMutation.isPending}
            onClick={() => handlePromote('task')}
            variant="secondary"
            size="sm"
            className="inline-flex items-center gap-1"
          >
            {pendingKind === 'task' ? (
              <Loader2 size={10} className="animate-spin" />
            ) : (
              <Plus size={10} />
            )}
            Task
          </Button>
        </Tip>
        <Tip label="Create a note from the selection">
          <Button
            type="button"
            disabled={!hasSelection || promoteMutation.isPending}
            onClick={() => handlePromote('note')}
            variant="secondary"
            size="sm"
            className="inline-flex items-center gap-1"
          >
            {pendingKind === 'note' ? (
              <Loader2 size={10} className="animate-spin" />
            ) : (
              <Plus size={10} />
            )}
            Note
          </Button>
        </Tip>
        <Tip label="Insert the selected text into the composer">
          <Button
            type="button"
            disabled={!hasSelection}
            onClick={handleSendToChat}
            variant="secondary"
            size="sm"
            className="inline-flex items-center gap-1"
          >
            <ArrowRight size={10} />
            To chat
          </Button>
        </Tip>
      </div>
    </div>
  );
}
