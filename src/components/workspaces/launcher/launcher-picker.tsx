'use client';

import type { ComponentProps, CSSProperties, ReactElement, ReactNode, RefObject } from 'react';
import { X } from 'lucide-react';
import { DialogPrimitive } from '@/components/system/dialog';
import { IconButton } from '@/components/system/icon-button';
import { Popover, PopoverAnchor, PopoverTrigger } from '@/components/system/popover';
import { dismissOpenSuggestions } from '@/components/chat/editor/suggestion/escape-guard';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useVisualViewportBottom } from '@/hooks/use-visual-viewport-bottom';
import { LauncherPopoverContent } from './launcher-popover';

/** Match the CSS md breakpoint when choosing the drawer or popover primitive. */
export function LauncherPicker({
  open,
  onOpenChange,
  title,
  trigger,
  children,
  hideHeader = false,
  anchorRef,
  ...popoverProps
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  trigger: ReactElement;
  children: ReactNode;
  hideHeader?: boolean;
  /** What the popover lines up with, when that isn't its trigger. */
  anchorRef?: RefObject<HTMLElement | null>;
} & Pick<ComponentProps<typeof LauncherPopoverContent>, 'align' | 'className' | 'style' | 'onOpenAutoFocus'>) {
  const touch = useTouchFirst();
  const drawer = useViewportTier() === 'phone';
  const visibleBottom = useVisualViewportBottom();

  const onOpenAutoFocus = (event: Event) => {
    if (drawer || touch) dismissOpenSuggestions();
    popoverProps.onOpenAutoFocus?.(event);
    const surface = event.currentTarget;
    if (!(surface instanceof HTMLElement)) return;
    // Touch searches are opt-in, even in a wide viewport's popover.
    const target = touch ? surface : drawer ? surface.querySelector('input') : null;
    if (target && !event.defaultPrevented) {
      event.preventDefault();
      target.focus({ preventScroll: true });
    }
  };

  if (!drawer) {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        {anchorRef && <PopoverAnchor virtualRef={anchorRef as RefObject<HTMLElement>} />}
        <LauncherPopoverContent {...popoverProps} onOpenAutoFocus={onOpenAutoFocus}>{children}</LauncherPopoverContent>
      </Popover>
    );
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay />
        <DialogPrimitive.Content
          placement="custom"
          padding="none"
          className="ri-launch-picker"
          aria-describedby={undefined}
          style={{ '--launcher-viewport-bottom': visibleBottom ? `${visibleBottom}px` : undefined } as CSSProperties}
          onOpenAutoFocus={onOpenAutoFocus}
        >
          {hideHeader ? <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title> : <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2">
            <DialogPrimitive.Title className="text-base">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton label="Close picker" variant="ghost" size="touch"><X size={18} /></IconButton>
            </DialogPrimitive.Close>
          </div>}
          <div className="ri-launch-picker-body">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
