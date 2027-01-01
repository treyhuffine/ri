'use client';

import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useRouter, useSearchParams } from '@/lib/navigation';
import { ChevronLeft, Maximize2, X } from 'lucide-react';
import { useOptionalHomeContext, useHomeStorageScope } from '@/components/home/home-context';
import { Button } from '@/components/system/button';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { useDragResize } from '@/hooks/use-drag-resize';
import { homeStorageIdentity } from '@/lib/home/document-scope';
import { homeResourceHref } from '@/lib/home/resource-href';
import { currentSpaceId } from '@/lib/spaces/document';
import { cn } from '@/lib/utils';
import type { DocumentRef } from '@/types/dashboard';
import { EntitySheet } from './entity-sheet';
import type { EntityFrame } from './entity-pane';

const DEFAULT_WIDTH = 1200;
const MIN_WIDTH = 420;
const MAX_WIDTH = 1400;

export interface EntitySlideoutProps {
  onClose: () => void;
  onCloseAll: () => void;
  hasHistory: boolean;
}

/**
 * A note or task over whatever you were doing: the frame of `NoteSlideout`
 * and `TaskSlideout`. ⌘↩ and the expand button move it to the Notes & tasks
 * page as a tab, or in a team, over the whole window.
 */
export function EntitySlideout({ type, id, onClose, onCloseAll, hasHistory, children }: EntitySlideoutProps & {
  type: DocumentRef['type'];
  id: string | null;
  children: (frame: EntityFrame) => ReactNode;
}) {
  const team = useOptionalHomeContext()?.home.kind === 'team';
  const storageScope = useHomeStorageScope();
  const full = useSearchParams().get('full') === '1';
  const router = useRouter();
  const { openDocument } = useDashboard();
  const href = id
    ? homeResourceHref(type, id, team ? { kind: 'team', spaceId: currentSpaceId() } : undefined) + (team ? '&full=1' : '')
    : '#';
  const { size: width, isResizing, handleResizeStart } = useDragResize({
    edge: 'left',
    min: MIN_WIDTH,
    max: MAX_WIDTH,
    defaultSize: DEFAULT_WIDTH,
    storageKey: homeStorageIdentity(`ri.${type}-slideout.width`, storageScope),
  });
  const content = useRef<HTMLDivElement>(null);

  const expand = useCallback(() => {
    if (!id) return;
    if (team) router.push(href);
    else openDocument({ type, id });
  }, [id, team, router, href, openDocument, type]);
  useEffect(() => {
    if (!id) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!matchesHotkey(e, HOTKEYS.openFullPage)) return;
      e.preventDefault();
      expand();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [id, expand]);

  const label = team ? 'Open full page' : 'Open in Notes & tasks';
  return (
    <EntitySheet
      open={id !== null}
      label={type === 'note' ? 'Note' : 'Task'}
      width={width}
      fullWidth={Boolean(team && full)}
      contentRef={content}
      resizing={isResizing}
      onClose={onClose}
      onCloseAll={onCloseAll}
      showCloseButton={false}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        // A new one opens with the caret in its empty title.
        const title = content.current?.querySelector<HTMLTextAreaElement>('textarea[data-entity-title]');
        if (title && !title.value) title.focus();
      }}
    >
      {/* Resize handle, where there's room to drag it */}
      <div
        className={cn(
          'hidden md:block w-1.5 cursor-col-resize flex-shrink-0 group relative',
          'hover:bg-primary/20 active:bg-primary/30 transition-colors',
          isResizing && 'bg-primary/30',
        )}
        onPointerDown={handleResizeStart}
        style={{ touchAction: 'none' }}
      >
        <div className="absolute inset-y-0 -left-1 -right-1" />
      </div>
      <div className="flex-1 flex flex-col bg-background border-l border-border overflow-hidden">
        {children({
          width,
          onDone: onClose,
          nav: <>
            <Button onClick={onClose} aria-label="Back" variant="ghost" size="sm" className="flex items-center gap-1.5">
              <ChevronLeft size={16} />
              <NavKey className="hidden group-hover/nav:inline">esc</NavKey>
            </Button>
            {hasHistory && (
              <Button onClick={onCloseAll} aria-label="Close all" reveal="nav" variant="ghost" size="sm" className="flex items-center gap-1.5">
                <X size={14} />
                <NavKey>⇧esc</NavKey>
              </Button>
            )}
          </>,
          expand: (
            <Button asChild variant="ghost" size="sm" className="flex items-center gap-1.5">
              <a
                className="group/expand"
                href={href}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  expand();
                }}
                aria-label={label}
              >
                <NavKey className="hidden group-hover/expand:inline">{HOTKEYS.openFullPage.label}</NavKey>
                <Maximize2 size={14} />
              </a>
            </Button>
          ),
        })}
      </div>
    </EntitySheet>
  );
}

function NavKey({ className, children }: { className?: string; children: ReactNode }) {
  return <kbd className={cn('px-1.5 py-0.5 bg-muted rounded text-[9px] text-muted-foreground/60 font-sans', className)}>{children}</kbd>;
}
