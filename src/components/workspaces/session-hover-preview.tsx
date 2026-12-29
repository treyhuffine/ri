'use client';

import { OverlaySurface } from '@/components/system/overlay';
import { AgentInitials } from '@/components/agents/agent-icon';
import type { AreaRecord, WorkspaceRecord } from '@/db/types';
import { useAreas } from '@/hooks/use-areas';
import { useSession } from '@/hooks/use-execution';
import { useWorkspaces } from '@/hooks/use-workspaces';
import type { ChatSessionRecord } from '@/lib/api/dto/records';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChatPreviewMessages } from './chat-preview-messages';
import { useSessionHover } from './session-hover-context';

const PANEL_WIDTH = 360;
const PANEL_GAP = 8;
const PANEL_MAX_HEIGHT = 520;
const VIEWPORT_MARGIN = 8;

interface PanelPosition {
  top: number;
  left: number;
  maxHeight: number;
}

/**
 * Floating chat-preview panel anchored to the rail row currently being
 * hovered. Single panel for the whole rail — `SessionHoverProvider`
 * tracks which session is hovered, this component renders one panel
 * positioned next to that row's vertical center.
 *
 * The panel is itself hoverable: moving the cursor over it cancels the
 * pending close, so users can pause to read.
 */
export function SessionHoverPreview() {
  const { state, cancelClose, onRowLeave } = useSessionHover();

  return state ? (
    <PreviewPortal
      sessionId={state.sessionId}
      anchorTop={state.anchor.top}
      anchorBottom={state.anchor.bottom}
      railRight={state.anchor.railRight}
      onMouseEnter={cancelClose}
      onMouseLeave={onRowLeave}
    />
  ) : null;
}

interface PreviewPortalProps {
  sessionId: string;
  anchorTop: number;
  anchorBottom: number;
  railRight: number;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

function PreviewPortal({
  sessionId,
  anchorTop,
  anchorBottom,
  railRight,
  onMouseEnter,
  onMouseLeave,
}: PreviewPortalProps) {
  const { closeNow } = useSessionHover();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const panelRef = useRef<HTMLDivElement | null>(null);

  // A scroll outside the panel (rail body, window, an ancestor) shifts
  // the anchored row without updating the stored anchor, leaving the
  // panel stranded in a stale spot — close it. Scrolls *inside* the
  // panel's own message list must be ignored, or it dismisses itself the
  // instant the user tries to read past the fold. Capture phase is
  // required: scroll events don't bubble, but they do reach listeners on
  // the way down, and `e.target` is always the element that scrolled.
  useEffect(() => {
    const handler = (e: Event) => {
      const panel = panelRef.current;
      if (panel && e.target instanceof Node && panel.contains(e.target)) return;
      closeNow();
    };
    window.addEventListener('scroll', handler, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', handler, { capture: true });
  }, [closeNow]);
  // `null` until first measurement — the panel renders hidden on the
  // initial frame so a wrong-height estimate doesn't flash the panel at
  // the top of the viewport before snapping back to the row.
  const [pos, setPos] = useState<PanelPosition | null>(null);

  const reposition = () => {
    const measured =
      panelRef.current?.getBoundingClientRect().height ?? PANEL_MAX_HEIGHT;
    setPos((prev) => {
      const next = computePosition(anchorTop, anchorBottom, railRight, measured);
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.maxHeight === next.maxHeight
      ) {
        return prev;
      }
      return next;
    });
  };

  // Reposition synchronously before paint whenever the anchor changes
  // (cursor moved to another row). Runs once on mount to convert the
  // hidden-first state into the real position.
  useLayoutEffect(reposition, [anchorTop, anchorBottom, railRight]);

  // Repaint when the panel's own height changes — content arriving
  // async (events finish loading, more messages stream in) grows the
  // panel; we want the anchor center to track that.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => reposition());
    ro.observe(el);
    return () => ro.disconnect();
    // reposition closes over anchor props; deps cover them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorTop, anchorBottom, railRight]);

  if (!mounted) return null;

  return createPortal(
    <OverlaySurface kind="preview" padding="none"
      ref={panelRef}
      role="dialog"
      aria-label="Session preview"
      // A rail flyout the preview opened from holds while the pointer is here.
      data-session-preview=""
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        position: 'fixed',
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        width: PANEL_WIDTH,
        maxHeight: pos?.maxHeight ?? PANEL_MAX_HEIGHT,
        visibility: pos ? 'visible' : 'hidden',
        zIndex: 40,
      }}
      className={cn(
        'flex flex-col',
        pos && 'animate-in fade-in zoom-in-95 duration-150',
      )}
    >
      <PreviewBody sessionId={sessionId} />
    </OverlaySurface>,
    document.body,
  );
}

function computePosition(
  anchorTop: number,
  _anchorBottom: number,
  railRight: number,
  panelHeight: number,
): PanelPosition {
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const left = railRight + PANEL_GAP;

  // Top-align the panel with the row. This is the convention for side
  // previews (Slack threads, Linear sidebar) and is what makes the panel
  // read as "attached to" the row instead of floating somewhere nearby.
  let top = anchorTop;

  // Cap height to whatever fits in the viewport so we never have to
  // shift the panel above the row's top to make room.
  const maxHeight = Math.min(PANEL_MAX_HEIGHT, viewportHeight - VIEWPORT_MARGIN * 2);
  const effectiveHeight = Math.min(panelHeight, maxHeight);

  // Only shift up if the bottom would overflow — and shift just enough
  // to fit. Floor at VIEWPORT_MARGIN so an absurdly short viewport
  // doesn't push the top off-screen.
  const overflow = top + effectiveHeight - (viewportHeight - VIEWPORT_MARGIN);
  if (overflow > 0) top = Math.max(VIEWPORT_MARGIN, top - overflow);

  return { top, left, maxHeight };
}

function PreviewBody({ sessionId }: { sessionId: string }) {
  const { data: session } = useSession(sessionId);
  const { data: workspaces } = useWorkspaces({ status: 'active' });
  const { data: areas } = useAreas();

  const workspaceId = session?.workspaceId;
  const workspace = useMemo(
    () => (workspaceId ? workspaces?.find((w) => w.id === workspaceId) : undefined),
    [workspaceId, workspaces],
  );
  const areaId = workspace?.areaId;
  const area = useMemo(
    () => (areaId ? areas?.find((a) => a.id === areaId) : undefined),
    [areaId, areas],
  );

  return (
    <div className="flex flex-col min-h-0">
      <PreviewHeader session={session} workspace={workspace} area={area} />
      <ChatPreviewMessages sessionId={sessionId} />
    </div>
  );
}

function PreviewHeader({
  session,
  workspace,
  area,
}: {
  session: ChatSessionRecord | undefined;
  workspace: WorkspaceRecord | undefined;
  area: AreaRecord | undefined;
}) {
  // Icon resolution mirrors AgentIcon: workspace's own image / emoji,
  // falling back to the linked area's, then the agent's initials.
  const wsImage = workspace ? coverAttachmentUrl(workspace.attachments) : null;
  const areaImage = area ? coverAttachmentUrl(area.attachments) : null;
  const iconImage = wsImage ?? (workspace?.emoji ? null : areaImage);
  const iconEmoji = workspace?.emoji ?? (wsImage ? null : area?.emoji ?? null);

  const { text: labelText, kind } = chatTitle(session, { own: true });
  const labelIsPlaceholder = kind !== 'title';
  const wsName = workspace?.name ?? 'No agent';

  return (
    <div className="flex items-start gap-2.5 px-3 py-2.5 border-b border-border/60">
      <span
        className="relative w-7 h-7 flex items-center justify-center flex-shrink-0 rounded-md bg-muted/60"
        aria-hidden
      >
        {iconImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={iconImage} alt="" className="w-7 h-7 rounded-md object-cover" />
        ) : iconEmoji ? (
          <span className="text-base leading-none">{iconEmoji}</span>
        ) : (
          workspace && <AgentInitials name={workspace.name} />
        )}
      </span>
      <div className="flex-1 min-w-0">
        <div
          className={cn(
            'text-[12px] truncate leading-tight',
            labelIsPlaceholder ? placeholderTitleClass(kind) : 'font-semibold text-foreground',
          )}
        >
          {labelText}
        </div>
        <div className="text-[10px] text-muted-foreground/80 truncate mt-0.5">
          {wsName}
        </div>
      </div>
    </div>
  );
}
