'use client';

import type { ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/system/menu';

export interface MenuPoint { x: number; y: number }

/** A menu where the pointer is, for a right-click. Its items are `MenuAction kind="menu"`. */
export function PointMenu({ at, onClose, label, children }: { at: MenuPoint | null; onClose: () => void; label: string; children: ReactNode }) {
  if (!at) return null;
  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} align="start" sideOffset={2} className="w-48"
        // Nothing opened this menu but the pointer, so there's no control to give focus back to.
        onCloseAutoFocus={(event) => event.preventDefault()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
