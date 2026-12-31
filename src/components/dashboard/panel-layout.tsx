"use client";

import { IconButton } from '@/components/system/icon-button';
import { useEffect, useState } from 'react';
import {
  useDefaultLayout,
  useGroupRef,
  type Layout,
  type LayoutStorage,
} from 'react-resizable-panels';
import { useDashboard } from '@/contexts/dashboard-context';
import { ContentPanel } from './content-panel';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useHomeStorageScope } from '@/components/home/home-context';
import { homeStorageIdentity } from '@/lib/home/document-scope';
import { readWindowChoice, writeWindowChoice } from '@/lib/client/window-state';
import type { PanelId, PanelTab } from '@/types/dashboard';

// Split-panel sizing lives entirely inside react-resizable-panels — it owns
// percentages and the keyboard-accessible handle. `useDefaultLayout` remembers
// them, for this window (window-state.ts); we expose an imperative reset to the dashboard
// context so `resetLayout` can snap the divider back without lifting state up.
//
// v4 quirk: numeric size props are PIXELS; percentages must be strings.
const PANEL_A = 'panel-a';
const PANEL_B = 'panel-b';
const DEFAULT_SIZE = '50%';
const MIN_SIZE = '25%';
const MAX_SIZE = '75%';
const STORAGE_ID = 'ri.dashboard.panel-layout';

// Layout values are flexGrow numbers (not percentages); equal numbers = equal share.
const DEFAULT_LAYOUT: Layout = {
  [PANEL_A]: 50,
  [PANEL_B]: 50,
};

// react-resizable-panels defaults `storage = localStorage` via a default
// parameter, which evaluates at render time and crashes during SSR with
// ReferenceError. Passing `undefined` triggers the default — so we need
// a real shim here, not undefined.
const NOOP_STORAGE: LayoutStorage = {
  getItem: () => null,
  setItem: () => {},
};
const WINDOW_STORAGE: LayoutStorage = { getItem: readWindowChoice, setItem: writeWindowChoice };

/** Where a split keeps its sizes: this window, and nowhere while the server renders. */
export function useSplitStorage(): LayoutStorage {
  const [storage] = useState<LayoutStorage>(() => (typeof window === 'undefined' ? NOOP_STORAGE : WINDOW_STORAGE));
  return storage;
}

/** A thin line between two panes, with a wider hit target on the ::after pseudo. */
export const SPLIT_HANDLE = 'w-[3px] bg-border transition-colors hover:bg-primary/50 after:absolute after:inset-y-0 after:-left-1.5 after:-right-1.5 after:w-auto after:translate-x-0';

/** Home's two panels. `only` names what each is for, where Home has tabs of its own (docs/home-tabs.md). */
export function PanelLayout({ only }: { only?: Readonly<Record<PanelId, readonly PanelTab[]>> } = {}) {
  const { registerPanelLayoutReset, resetLayout, expandedPanel } = useDashboard();
  const groupRef = useGroupRef();
  // Lazy init so SSR sees the noop shim; client picks up what it remembers
  // on mount. Accepts the documented slight layout shift for server-rendered
  // percentages.
  const storage = useSplitStorage();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: homeStorageIdentity(STORAGE_ID, useHomeStorageScope()),
    storage,
  });

  useEffect(() => {
    registerPanelLayoutReset(() => {
      groupRef.current?.setLayout(DEFAULT_LAYOUT);
    });
    return () => registerPanelLayoutReset(null);
  }, [registerPanelLayoutReset, groupRef]);

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden relative" data-expanded-panel={expandedPanel ?? undefined}>
      <ResizablePanelGroup
        // Panel className styles its inner scroller. Hide the sizing wrapper
        // here so its sibling fills the group and both contents stay mounted.
        orientation="horizontal"
        groupRef={groupRef}
        defaultLayout={defaultLayout ?? DEFAULT_LAYOUT}
        onLayoutChanged={(layout) => { if (!expandedPanel) onLayoutChanged(layout); }}
        className={cn('flex-1', expandedPanel === 'a' && '[&>#panel-b]:hidden!', expandedPanel === 'b' && '[&>#panel-a]:hidden!')}
      >
        <ResizablePanel
          id={PANEL_A}
          defaultSize={DEFAULT_SIZE}
          minSize={MIN_SIZE}
          maxSize={MAX_SIZE}
          className="flex flex-col min-w-0 min-h-0"
        >
          <ContentPanel panelId="a" besideOf="b" only={only?.a} />
        </ResizablePanel>

        <ResizableHandle
          className={cn(SPLIT_HANDLE, expandedPanel && 'hidden')}
        />

        <ResizablePanel
          id={PANEL_B}
          defaultSize={DEFAULT_SIZE}
          minSize={MIN_SIZE}
          maxSize={MAX_SIZE}
          className="flex flex-col min-w-0 min-h-0"
        >
          <ContentPanel panelId="b" besideOf="a" only={only?.b} />
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Reset layout — context.resetLayout snaps tabs + focus + panel split */}
      {!expandedPanel &&
        <div className="group absolute bottom-3 left-1/2 -translate-x-1/2 z-40">
          <IconButton
            onClick={resetLayout}
            label="Reset layout to default"
            variant="ghost"
            size="sm"
            reveal
          >
            <RotateCcw size={12} />
          </IconButton>
        </div>
      }
    </div>
  );
}
