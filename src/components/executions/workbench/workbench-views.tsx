'use client';

import { ReviewTool, type ReviewToolProps } from '@/components/code-review/review-tool';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';
import type { FileHistoryEntry } from '@/hooks/use-file-history';
import { ReferencesPane, type EntityChipInsert } from '../references-pane';
import { ScratchpadPane } from '../scratchpad-pane';
import { SetupPlaceholder } from '../setup-placeholder';
import { PreviewView } from '../preview/preview-view';
import { RunView } from '../preview/run-view';
import type { PreviewController } from '../preview/use-preview-controller';
import { ChangesView } from './changes-view';
import { FilesView } from './files-view';
import { ArtifactsView } from './artifacts-view';
import { StartedChatsView } from './started-chats-view';
import type { PanelView } from './workbench-state';
import { HOTKEYS } from '@/constants/commands';
import { BesideFileView } from '@/components/chat-ui/artifacts/artifact-beside';
import { PREVIEW_HOST_ATTRIBUTE } from '@/components/chat-ui/artifacts/artifact-preview-store';
import { ResultsBrowser } from '@/components/results/results-browser';
import { BrowserView } from '@/components/browser/browser-view';

/** Everything the workbench's views need, gathered once by the execution view. */
export interface WorkbenchViewContext {
  sessionId: string;
  workspaceId: string | null;
  /** Execution id, or the chat's own id without one. */
  worktreeId: string;
  worktreePath: string | null;
  baseBranch: string | null;
  /** The worktree is still being created (or failed to be). */
  settingUp: { failed: boolean } | null;
  controller: PreviewController;
  selectedPath: string | null;
  onSelectFile: (path: string | null) => void;
  /** The handoff open in Results, or null for its list. */
  resultId: string | null;
  onSelectResult: (resultId: string | null) => void;
  /** Results is listed: handoffs are on, or this chat made some. */
  hasResults: boolean;
  review?: Omit<ReviewToolProps, 'active'>;
  fileHistory: FileHistoryEntry[];
  /** Bring the chat forward with these in its message box. */
  onAddToChat: (parts: AppDraftPart[]) => void;
  onReferenceInChat: (relativePath: string) => void;
  onInsertChip: (attrs: EntityChipInsert) => void;
  onInsertText: (text: string) => void;
  onOpenWorkspaceSettings?: () => void;
  onStartAndPreview: () => void;
  /** A peer switch to another view (no back pill). */
  show: (view: PanelView) => void;
  /** A drill-down to another view (gets a back pill). */
  jump: (view: PanelView) => void;
  /** The user opened this view during this visit, so it may take focus. */
  autoFocus: (view: PanelView) => boolean;
  /** The surface the chat's files open beside (`artifact-preview-store.ts`), for the `file` view. */
  besideHost: string;
}

const WORKTREE_VIEWS: ReadonlySet<PanelView> = new Set(['run', 'preview', 'changes', 'files']);

/** The body of one workbench view. Shared by the desktop panel and the phone. */
export function WorkbenchViewBody({ view, ctx, active = true }: { view: PanelView; ctx: WorkbenchViewContext; active?: boolean }) {
  if (ctx.settingUp && WORKTREE_VIEWS.has(view)) {
    return (
      <SetupPlaceholder
        variant="viewer"
        animated={!ctx.settingUp.failed}
        label={ctx.settingUp.failed ? 'Setup failed, see chat to retry' : 'Preparing environment…'}
      />
    );
  }

  switch (view) {
    case 'browser':
      return active ? <BrowserView workspaceId={ctx.workspaceId ?? undefined} chat={ctx.sessionId} onAddToChat={ctx.onAddToChat} /> : null;
    case 'artifacts':
      return <ArtifactsView key={ctx.worktreeId} sessionId={ctx.sessionId} executionId={ctx.worktreeId === ctx.sessionId ? null : ctx.worktreeId} active={active} previewHost={ctx.besideHost} />;
    case 'run':
      return (
        <RunView
          controller={ctx.controller}
          onStartAndPreview={ctx.onStartAndPreview}
          onOpenPreview={() => ctx.show('preview')}
          onOpenWorkspaceSettings={ctx.onOpenWorkspaceSettings}
        />
      );
    case 'preview':
      return (
        <PreviewView
          controller={ctx.controller}
          onOpenRun={() => ctx.show('run')}
          onOpenWorkspaceSettings={ctx.onOpenWorkspaceSettings}
        />
      );
    case 'changes':
      return (
        <ChangesView
          sessionId={ctx.sessionId}
          baseBranch={ctx.baseBranch}
          onOpenFile={(path) => {
            ctx.onSelectFile(path);
            ctx.jump('files');
          }}
        />
      );
    case 'files':
      return (
        <FilesView
          sessionId={ctx.sessionId}
          worktreeId={ctx.worktreeId}
          worktreePath={ctx.worktreePath}
          selectedPath={ctx.selectedPath}
          onSelect={ctx.onSelectFile}
          fileHistory={ctx.fileHistory}
          onReferenceInChat={ctx.onReferenceInChat}
        />
      );
    case 'review':
      return ctx.review ? <ReviewTool key={ctx.worktreeId} {...ctx.review} active={active} /> : null;
    case 'results':
      // Every tab of a chat shares its results, as it does its files. A file
      // in one opens beside the chat, like the chat's own.
      return ctx.worktreeId !== ctx.sessionId ? (
        <section aria-label="Results" {...{ [PREVIEW_HOST_ATTRIBUTE]: ctx.besideHost }} className="h-full min-h-0">
          <ResultsBrowser
            key={ctx.worktreeId}
            executionId={ctx.worktreeId}
            resultId={ctx.resultId}
            onSelect={ctx.onSelectResult}
            empty="When this chat finishes work for you to check, it shows here."
          />
        </section>
      ) : null;
    case 'started':
      // An execution's chats started them. A chat without an execution has none to list.
      return ctx.worktreeId !== ctx.sessionId
        ? <StartedChatsView scope={{ executionId: ctx.worktreeId }} starter="This chat" />
        : null;
    case 'notes':
      return (
        <ReferencesPane
          sessionId={ctx.sessionId}
          workspaceId={ctx.workspaceId}
          autoFocus={ctx.autoFocus('notes')}
          onInsertChip={ctx.onInsertChip}
        />
      );
    case 'scratch':
      // The pad belongs to the workstream, so a chat without one has none.
      return ctx.worktreeId !== ctx.sessionId ? (
        <ScratchpadPane
          executionId={ctx.worktreeId}
          sessionId={ctx.sessionId}
          workspaceId={ctx.workspaceId}
          onInsertText={ctx.onInsertText}
          onInsertChip={ctx.onInsertChip}
          autoFocus={ctx.autoFocus('scratch')}
        />
      ) : (
        <p className="p-4 text-[12.5px] text-muted-foreground">
          This chat has no scratchpad of its own. Yours is a press of {HOTKEYS.scratchpad.label} away.
        </p>
      );
    case 'file':
      return <BesideFileView host={ctx.besideHost} />;
  }
}
