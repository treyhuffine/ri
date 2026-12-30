'use client';

import { useEffect, useState } from 'react';
import { AppWindow } from 'lucide-react';
import { MenuAction } from '@/components/system/menu-action';
import { isMacPlatform } from '@/constants/commands';
import { canOpenWindow, openWindow, windowHref } from '@/lib/client/open-window';
import { PointMenu, type MenuPoint } from './point-menu';

export const openWindowLabel = () => typeof window !== 'undefined' && window.riDesktop ? 'Open in new window' : 'Open in new tab';

/** ⌘-click and right-click on anything that says what it opens (`opensInWindow`). Mounted once, by the dashboard. */
export function WindowLinks() {
  const [menu, setMenu] = useState<(MenuPoint & { href: string }) | null>(null);
  useEffect(() => {
    if (!canOpenWindow()) return;
    // Capture, so the row's own click never runs. Control-click is a right-click on a Mac.
    const click = (event: MouseEvent) => {
      if (!(isMacPlatform() ? event.metaKey : event.ctrlKey) || event.button !== 0) return;
      const href = windowHref(event.target, 'click');
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      openWindow(href);
    };
    const context = (event: MouseEvent) => {
      // A finger's long press is the row's own. Something inside may have a menu of its own.
      if (event.defaultPrevented || (event as PointerEvent).pointerType === 'touch') return;
      const href = windowHref(event.target, 'menu');
      if (!href) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, href });
    };
    document.addEventListener('click', click, true);
    document.addEventListener('contextmenu', context);
    return () => { document.removeEventListener('click', click, true); document.removeEventListener('contextmenu', context); };
  }, []);
  return (
    <PointMenu at={menu} onClose={() => setMenu(null)} label="Open">
      <MenuAction kind="menu" onSelect={() => { if (menu) openWindow(menu.href); }}><AppWindow size={12} /> {openWindowLabel()}</MenuAction>
    </PointMenu>
  );
}
