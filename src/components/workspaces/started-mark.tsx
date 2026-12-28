'use client';

import type { ComponentProps } from 'react';
import { CornerDownRight } from 'lucide-react';
import { useCoordinatorName } from '@/hooks/use-user-state';
import { useWorkNavigation } from '@/contexts/work-context';
import { IconButton } from '@/components/system/icon-button';
import { MenuAction } from '@/components/system/menu-action';
import { startedByTitle, type StartedBy } from '@/lib/sessions/started-by';
import { Tip } from '@/components/ui/tip';
import { cn } from '@/lib/utils';
import { useDismissRailFlyout } from './rail-flyout';

/** All starter links use the owning document's chat navigation. */
export function useOpenStartedParent(startedBy: StartedBy) {
  const { openAgent, openExecution, goHome, openCurrentChat } = useWorkNavigation();
  const dismiss = useDismissRailFlyout();
  return () => {
    dismiss?.();
    if (startedBy.kind === 'agent' && startedBy.workspaceId) openAgent(startedBy.workspaceId);
    else if (startedBy.kind === 'home') {
      if (openCurrentChat) openCurrentChat(null);
      else goHome();
    }
    else openExecution(startedBy.sessionId);
  };
}

/**
 * The mark on a chat another chat started (docs/started-chats.md): a corner
 * arrow before its title, the usual sign for a sub-item. Pointing at it names
 * the chat that started it. Chats you started carry nothing.
 */
export function StartedMark({ startedBy, size = 10, className }: { startedBy: StartedBy; size?: number; className?: string }) {
  const coordinatorName = useCoordinatorName();
  const label = `Started by ${startedByTitle(startedBy, coordinatorName)}`;
  return (
    <Tip label={label}>
      <span role="img" aria-label={label} data-started-mark className={cn('inline-flex flex-shrink-0 items-center text-muted-foreground/60', className)}>
        <CornerDownRight size={size} aria-hidden />
      </span>
    </Tip>
  );
}

/** "from <starter>", for a card or a stack that has room to say it. */
export function StartedFromLine({ startedBy, className, iconSize = 11 }: { startedBy: StartedBy; className?: string; iconSize?: number }) {
  const coordinatorName = useCoordinatorName();
  return (
    <span className={cn('flex min-w-0 items-center gap-1 text-muted-foreground', className)}>
      <CornerDownRight size={iconSize} className="flex-shrink-0" aria-hidden />
      <span className="truncate">from {startedByTitle(startedBy, coordinatorName)}</span>
    </span>
  );
}

/**
 * A started chat's way back to the chat that started it, before its title in
 * its header (docs/started-chats.md): the same corner arrow its rows carry,
 * here a button. The chat's menu says it in words (`StartedFromMenuItem`),
 * and its first message carries the same link.
 */
export function StartedFromLink({ startedBy, className }: { startedBy: StartedBy; className?: string }) {
  const coordinatorName = useCoordinatorName();
  const open = useOpenStartedParent(startedBy);
  const title = startedByTitle(startedBy, coordinatorName);
  return (
    <IconButton
      type="button"
      onClick={open}
      label={`Go to ${title}, which started this chat`}
      tooltip={`Started by ${title}. Its answer goes back there.`}
      variant="ghost"
      size="xs"
      data-started-from
      className={className}
    >
      <CornerDownRight aria-hidden />
    </IconButton>
  );
}

/** The same way back, in words, in the chat's menu. */
export function StartedFromMenuItem({ startedBy, onClick, ...props }: { startedBy: StartedBy } & Omit<ComponentProps<'button'>, 'children'>) {
  const coordinatorName = useCoordinatorName();
  const open = useOpenStartedParent(startedBy);
  return (
    <MenuAction {...props} density="compact" onClick={(e) => { onClick?.(e); open(); }} className="flex w-full items-center gap-2">
      <CornerDownRight size={12} className="flex-shrink-0" aria-hidden />
      <span className="min-w-0 truncate">From {startedByTitle(startedBy, coordinatorName)}</span>
    </MenuAction>
  );
}
