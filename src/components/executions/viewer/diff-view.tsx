'use client';

import { useEffect, useMemo, useRef } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorView } from '@codemirror/view';
import { EditorState, type Extension } from '@codemirror/state';
import { FileX, Lock, FileWarning } from 'lucide-react';
import { useFolderBaseFile, useFolderFile } from '@/hooks/use-folder';
import type { FolderSource } from '@/lib/folders/source';
import { useDocumentTheme } from '@/lib/client/theme';
import type { TreeEntryStatus } from '@/lib/api/sessions';
import { FileSkeleton } from '../skeletons';
import { DIFF_CONFIG } from './diff-config';
import { languageFor } from './language-for';
import { cmTheme } from './cm-theme';

interface DiffViewProps {
  source: FolderSource;
  path: string;
  /** From the tree entry — drives whether old/new might be empty. A
   *  'conflict' file normally routes to the conflict resolver, not here;
   *  if it ever reaches the diff it's treated like 'modified' (base vs
   *  current), which is a sane fallback. */
  status: TreeEntryStatus;
}

/**
 * Side-by-side diff view backed by `@codemirror/merge`'s `MergeView`.
 * Old content is read from `base:<path>` (the worktree's base commit);
 * new content is the working-tree file. Both sides are read-only.
 *
 * On mount and on file change, scrolls to the first hunk so the user
 * lands on the actual change rather than at the top of an unchanged
 * preamble — matches GitHub PR review behavior.
 */
export function DiffView({ source, path, status }: DiffViewProps) {
  // For deleted files we don't read the working-tree file (it's gone) —
  // we only need the base. For added/untracked files there's no base.
  const needsBase = status !== 'added' && status !== 'untracked';
  const needsCurrent = status !== 'deleted';

  const currentQuery = useFolderFile(source, needsCurrent ? path : null);
  const baseQuery = useFolderBaseFile(source, needsBase ? path : null);

  // Strings we'll feed into the MergeView. Defaults handle the
  // added/deleted edges cleanly: added file → empty base, deleted →
  // empty current.
  const baseContent = useMemo(() => {
    if (!needsBase) return '';
    return baseQuery.data?.content ?? '';
  }, [needsBase, baseQuery.data?.content]);

  const currentContent = useMemo(() => {
    if (!needsCurrent) return '';
    return currentQuery.data?.content ?? '';
  }, [needsCurrent, currentQuery.data?.content]);

  // Surface error / oversize / binary states like FileView does.
  const isLoading =
    (needsCurrent && currentQuery.isLoading) ||
    (needsBase && baseQuery.isLoading);
  const error = currentQuery.error || baseQuery.error;
  const tooLarge = currentQuery.data?.tooLarge || baseQuery.data?.tooLarge;
  const isBinary = currentQuery.data?.isBinary || baseQuery.data?.isBinary;

  if (isLoading) {
    // Two panes, because that's what lands: a centered spinner in a
    // wide column gives no hint that the answer is side-by-side.
    return <FileSkeleton variant="split" />;
  }

  if (error) {
    return (
      <EmptyState
        icon={<FileX size={18} className="text-muted-foreground/70" />}
        title="Couldn't load diff"
        detail={error instanceof Error ? error.message : 'Unknown error'}
      />
    );
  }

  if (tooLarge) {
    return (
      <EmptyState
        icon={<FileWarning size={18} className="text-amber-500" />}
        title="File too large to diff"
        detail="Diff view is disabled for files over 1 MiB."
      />
    );
  }

  if (isBinary) {
    return (
      <EmptyState
        icon={<Lock size={18} className="text-muted-foreground/70" />}
        title="Binary file"
        detail="No diff available."
      />
    );
  }

  return <DiffContents path={path} baseContent={baseContent} currentContent={currentContent} />;
}

/**
 * The worktree and Code review share the same read-only comparison. It fills
 * its box and scrolls itself, or with `fit` grows to its content (unchanged
 * stretches folded) so several files can sit in one scroll.
 */
export function DiffContents({ path, baseContent, currentContent, gutters, fit }: {
  path: string; baseContent: string; currentContent: string;
  gutters?: { left: Extension; right: Extension };
  fit?: boolean;
}) {
  const theme = useDocumentTheme();
  const isDark = theme === 'dark';

  const hostRef = useRef<HTMLDivElement>(null);
  const mergeViewRef = useRef<MergeView | null>(null);

  const extensions = useMemo(
    () => [
      languageFor(path),
      cmTheme(isDark ? 'dark' : 'light'),
      EditorView.editable.of(false),
      EditorState.readOnly.of(true),
      EditorView.lineWrapping,
    ],
    [path, isDark],
  );

  // Construct / recreate the MergeView whenever the file or its
  // contents change. The library's `reconfigure` API doesn't cover
  // doc changes, so a tear-down/rebuild is the cleanest path.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    mergeViewRef.current?.destroy();
    const view = new MergeView({
      a: {
        doc: baseContent,
        extensions: gutters ? [...extensions, gutters.left] : extensions,
      },
      b: {
        doc: currentContent,
        extensions: gutters ? [...extensions, gutters.right] : extensions,
      },
      parent: host,
      orientation: 'a-b',
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
      diffConfig: DIFF_CONFIG,
    });
    // CodeMirror treats line numbers as decoration. Review gutters also
    // contain buttons, which need to be reachable by assistive technology.
    if (gutters) {
      for (const gutter of host.querySelectorAll('.cm-gutters')) gutter.removeAttribute('aria-hidden');
    }
    mergeViewRef.current = view;

    // Scroll the first changed chunk into view (left side; the views
    // are synchronized so scrolling one moves the other). A fitted view
    // has no scroll of its own, and moving the page around it would jump.
    const firstChunk = fit ? undefined : view.chunks[0];
    if (firstChunk) {
      const line = view.b.state.doc.lineAt(Math.min(firstChunk.fromB, view.b.state.doc.length));
      view.b.dispatch({
        effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }),
      });
    }

    return () => {
      view.destroy();
      if (mergeViewRef.current === view) mergeViewRef.current = null;
    };
  }, [baseContent, currentContent, extensions, gutters, fit]);

  return (
    <div
      ref={hostRef}
      className={fit ? 'diff-view-host diff-view-fit w-full' : 'diff-view-host h-full w-full overflow-hidden'}
    />
  );
}

function EmptyState({
  icon,
  title,
  detail,
}: {
  icon: React.ReactNode;
  title: string;
  detail?: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center text-[11px] text-muted-foreground/80">
      {icon}
      <span className="text-foreground/85 text-[12px] font-medium">{title}</span>
      {detail && <span className="text-muted-foreground/70">{detail}</span>}
    </div>
  );
}
