'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { FileX2, Pencil } from 'lucide-react';
import { SlideoutChat, type DocumentChatHandle } from '@/components/ai-elements/slideout-chat';
import { EntityHistoryButton } from '@/components/chat-ui/edits/entity-history-button';
import { ReferencingSessionsButton } from '@/components/shared/referencing-sessions-button';
import { SegmentedPanel, SegmentedRoot } from '@/components/system/segmented-control';
import { ToastSurface } from '@/components/system/toast';
import { TeamAudience, TeamEntityHistory } from '@/components/team/team-document-controls';
import { resolveEntityView, useEntityViewMode, type EntityViewMode } from '@/lib/client/entity-view-mode';
import { cn } from '@/lib/utils';
import type { DocumentRef } from '@/types/dashboard';
import { EntityAgentView } from '@/components/entities/entity-agent-view';
import { EntityDetailHeader } from './entity-detail-header';
import { EntityViewToggle } from './entity-view-toggle';

/** Where a note or task is showing: in the slide-over, as a tab on the Notes & tasks page, or filling a phone. */
export interface EntityFrame {
  /** The room it has, for what fits beside the text. */
  width: number;
  /** Its way back, at the header's left. A tab has none: its tab is. */
  nav?: ReactNode;
  /** Opens it on the Notes & tasks page. */
  expand?: ReactNode;
  /** It was archived, deleted or taken off the list, so there's nothing left to show here. */
  onDone: () => void;
  /** A page of its own: the text keeps a comfortable measure, and its chat docks only beside a wide one. */
  page?: boolean;
  /** An open tab behind the one showing. Its text stays as it was left, without a chat running beside it. */
  behind?: boolean;
}

/** Beside the slide-over's text from here, and beside a page's only where the text keeps its full measure. */
const CHAT_BESIDE = 740;
const CHAT_BESIDE_PAGE = 1240;

/**
 * One note or task with everything around its text, the same wherever it
 * shows: its header and actions, the agent view, the change banner's place,
 * and the chat about it. `NotePane` and `TaskPane` supply what differs.
 */
export function EntityPane({ doc, frame, record, gone, shared, team, chat, actions, onOpenTask, children }: {
  doc: DocumentRef | null;
  frame: EntityFrame;
  /** Loaded, with the revision a team's history starts from. */
  record: { bodyRevision: number } | null;
  /** It was deleted, here or in another window. */
  gone: boolean;
  /** It belongs to a team, whose text its document chat must not write. */
  shared: boolean;
  /** This is a team's own Home. */
  team: boolean;
  chat: DocumentChatHandle;
  /** At the header's right, after what every document has. */
  actions: ReactNode;
  onOpenTask?: (id: string) => void;
  children: ReactNode;
}) {
  const { width, nav, expand, page = false, behind = false } = frame;
  const aiBusy = chat.status === 'streaming' || chat.status === 'submitted';
  // Agent-first trial (Settings > General > Notes and tasks). Per open: the
  // pref decides the starting view, the header toggle flips it for this one.
  const { agentFirst } = useEntityViewMode();
  const [viewOverride, setViewOverride] = useState<{ id: string; view: EntityViewMode } | null>(null);
  const id = doc?.id ?? null;
  const view = shared || team ? 'editor' : resolveEntityView(agentFirst, viewOverride, id);
  const setView = useCallback((next: EntityViewMode) => { if (id) setViewOverride({ id, view: next }); }, [id]);
  const present = record && doc && !gone;

  return (
    <SegmentedRoot mode="tabs" value={view} onChange={setView}>
      <EntityDetailHeader className={cn(page && 'border-b-0')}>
        <div className="flex items-center gap-1.5 group/nav">{nav}</div>
        <div className="flex min-w-0 items-center gap-2">
          {present && <>
            {agentFirst && !shared && !team && <EntityViewToggle compact={width < 700} />}
            {!shared && (team
              ? <TeamEntityHistory kind={doc.type} id={doc.id} bodyRevision={record.bodyRevision} />
              : <EntityHistoryButton entityType={doc.type} entityId={doc.id} />)}
            <ReferencingSessionsButton entityType={doc.type} entityId={doc.id} />
          </>}
          {!gone && expand}
          {!gone && actions}
        </div>
        {team && <div className="basis-full"><TeamAudience /></div>}
      </EntityDetailHeader>

      <SegmentedPanel value={view} asChild>
        {gone ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
            <FileX2 size={20} className="opacity-40" />
            <p className="text-sm">This {doc?.type ?? 'note'} was deleted.</p>
          </div>
        ) : view === 'agent' && present ? (
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
            {!behind && <EntityAgentView entityType={doc.type} entityId={doc.id} chat={chat} onOpenDocument={() => setView('editor')} onOpenTask={onOpenTask} />}
          </div>
        ) : (
          <div className="flex-1 flex min-h-0 overflow-hidden relative">
            <div className="flex-1 scrolls-down min-w-0 relative">
              {record ? (page ? <div className="mx-auto w-full max-w-[54rem]">{children}</div> : children) : (
                <div className="flex items-center justify-center h-full text-muted-foreground text-sm">Loading...</div>
              )}
              {aiBusy && (
                <div className="absolute inset-0 bg-background/40 backdrop-blur-[1px] flex items-center justify-center pointer-events-auto transition-opacity duration-200">
                  <ToastSurface padding="md" role="status" className="flex items-center gap-2">
                    <Pencil size={14} className="text-muted-foreground animate-pulse" />
                    <span className="text-muted-foreground">AI is editing...</span>
                  </ToastSurface>
                </div>
              )}
            </div>
            {!shared && !team && !behind && (
              <SlideoutChat slideoutWidth={width} collapseThreshold={page ? CHAT_BESIDE_PAGE : CHAT_BESIDE}
                contextLabel={doc?.type === 'task' ? 'this task' : 'this note'} chat={chat} disabled={!record} />
            )}
          </div>
        )}
      </SegmentedPanel>
    </SegmentedRoot>
  );
}
