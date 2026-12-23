'use client';

import { useEffect, useRef } from 'react';
import { Check, ChevronDown, Globe, Loader2, Plus, X } from 'lucide-react';
import { ActionPrimitive } from '@/components/ui/button';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/system/menu';
import { MenuAction } from '@/components/system/menu-action';
import { Tip } from '@/components/ui/tip';
import type { BrowserViewCommand, BrowserViewState, BrowserViewTab } from '@/lib/browser/viewer-contract';

export const tabName = (tab: BrowserViewTab) => tab.title || tab.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') || (tab.blank ? 'New tab' : 'Untitled');

export function TabIcon({ tab, loading }: { tab: BrowserViewTab; loading: boolean }) {
  if (loading) return <Loader2 className="ri-browser-icon animate-spin motion-reduce:animate-none" aria-hidden />;
  // A site's own icon, fetched by the browser that has the page open.
  // eslint-disable-next-line @next/next/no-img-element
  if (tab.icon) return <img src={tab.icon} alt="" className="ri-browser-icon" />;
  return <Globe className="ri-browser-icon" aria-hidden />;
}

export interface BrowserChoice { profile: string; name: string }

export function BrowserTabs({ state, run, onNewTab, children }: {
  state: BrowserViewState | null;
  run: (command: BrowserViewCommand) => void;
  onNewTab: () => void;
  children?: React.ReactNode;
}) {
  const active = useRef<HTMLDivElement>(null);
  const activeTabId = state?.activeTabId;
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [activeTabId]);
  return (
    <div className="ri-browser-row">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Tabs">
        {(state?.tabs ?? []).map(tab => {
          const on = tab.id === activeTabId;
          const name = tabName(tab);
          return (
            <div key={tab.id} ref={on ? active : undefined} className="ri-browser-tab" data-active={on || undefined}
              onAuxClick={event => { if (event.button === 1) { event.preventDefault(); run({ kind: 'close-tab', tabId: tab.id }); } }}>
              <Tip label={name} onlyWhenTextHidden>
                <ActionPrimitive role="tab" aria-selected={on} className="ri-browser-tab-name" onClick={() => { if (!on) run({ kind: 'select-tab', tabId: tab.id }); }}>
                  <TabIcon tab={tab} loading={on && !!state?.loading} />
                  <span className="truncate">{name}</span>
                </ActionPrimitive>
              </Tip>
              <Tip label="Close tab">
                <ActionPrimitive aria-label={`Close ${name}`} className="ri-browser-tab-close" onClick={() => run({ kind: 'close-tab', tabId: tab.id })}><X size={12} /></ActionPrimitive>
              </Tip>
            </div>
          );
        })}
      </div>
      <IconButton label="New tab" onClick={onNewTab} disabled={!state}><Plus /></IconButton>
      <span className="flex-1" />
      {children}
    </div>
  );
}

/** Whose browser this is. Each agent signs in to its own, apart from yours. */
export function BrowserSwitcher({ name, profile, browsers, onPick }: { name: string; profile: string | null; browsers: BrowserChoice[]; onPick: (profile: string) => void }) {
  if (browsers.length < 2) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="min-w-0 max-w-48" aria-label={`Browser: ${name}`}><span className="truncate">{name}</span><ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-72"><BrowserChoices profile={profile} browsers={browsers} onPick={onPick} /></DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BrowserChoices({ profile, browsers, onPick }: { profile: string | null; browsers: BrowserChoice[]; onPick: (profile: string) => void }) {
  return browsers.map(browser => (
    <MenuAction key={browser.profile} kind="menu" onSelect={() => onPick(browser.profile)} label={browser.name}
      trailing={browser.profile === profile ? <Check size={14} className="ml-auto" aria-label="Showing" /> : undefined} />
  ));
}
