'use client';

import { useEffect, useRef } from 'react';
import { Check, ChevronDown, Globe, HatGlasses, Loader2, Plus, X } from 'lucide-react';
import { ActionPrimitive } from '@/components/ui/button';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/system/menu';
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

/** The site's icon, with a mark on it while an agent is in a page they aren't looking at. */
export function MarkedTabIcon({ tab, front, loading }: { tab: BrowserViewTab; front: boolean; loading: boolean }) {
  return <span className="ri-browser-tab-icon"><TabIcon tab={tab} loading={loading} />{tab.agent && !front && <span className="ri-browser-tab-agent" data-agent={tab.agent} aria-hidden />}</span>;
}

/** For someone who can't see the mark. */
export const tabLabel = (tab: BrowserViewTab) => tabName(tab) + (tab.agent === 'asked' ? ', needs you' : tab.agent ? ', an agent is using it' : '');

export interface BrowserChoice {
  profile: string;
  name: string;
  /** `own`: theirs, by profile. `incognito`: theirs, and forgotten as it closes. `agent`: where a chat browses. */
  kind: 'own' | 'incognito' | 'agent';
  /** The profile an agent is signed in with, when it isn't the person's own. */
  signedInAs?: string | null;
}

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
                <ActionPrimitive role="tab" aria-selected={on} aria-label={tab.agent && tabLabel(tab)} className="ri-browser-tab-name" onClick={() => { if (!on) run({ kind: 'select-tab', tabId: tab.id }); }}>
                  <MarkedTabIcon tab={tab} front={on} loading={on && !!state?.loading} />
                  <span className="truncate">{name}</span>
                </ActionPrimitive>
              </Tip>
              <span className="ri-browser-tab-end">
                <Tip label="Close tab">
                  <ActionPrimitive aria-label={`Close ${name}`} className="ri-browser-tab-close" onClick={() => run({ kind: 'close-tab', tabId: tab.id })}><X size={12} /></ActionPrimitive>
                </Tip>
              </span>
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

export interface BrowserChoicesProps {
  profile: string | null;
  browsers: BrowserChoice[];
  onPick: (profile: string) => void;
  onNew: () => void;
  /** To rename or delete one. Null while there's none to. */
  onManage: (() => void) | null;
}

/** For a choice that opens something to type in. A menu that's closing takes the keyboard back for a moment, and what was typed by then would be replaced, so it waits for the menu to go. */
export function useAfterMenu() {
  const next = useRef<(() => void) | null>(null);
  return {
    then: (run: () => void) => () => { next.current = run; },
    onCloseAutoFocus: (event: Event) => { event.preventDefault(); next.current?.(); next.current = null; },
  };
}

/** Whose browser this is, and whose accounts it's signed in to. */
export function BrowserSwitcher({ name, ...choices }: { name: string } & BrowserChoicesProps) {
  const { then, onCloseAutoFocus } = useAfterMenu();
  const showing = choices.browsers.find(({ profile }) => profile === choices.profile);
  const label = showing?.signedInAs ? `${name} · ${showing.signedInAs}` : name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="min-w-0 max-w-48" aria-label={`Browser: ${label}`}>{showing?.kind === 'incognito' && <HatGlasses aria-hidden />}<span className="truncate">{label}</span><ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-52 max-w-72" onCloseAutoFocus={onCloseAutoFocus}><BrowserChoices {...choices} onNew={then(choices.onNew)} /></DropdownMenuContent>
    </DropdownMenu>
  );
}

/** `touch`: in a sheet on a phone, rather than in a menu. */
export function BrowserChoices({ profile, browsers, onPick, onNew, onManage, touch = false }: BrowserChoicesProps & { touch?: boolean }) {
  const kind = touch ? { size: 'touch' as const, className: 'w-full' } : { kind: 'menu' as const };
  const press = (run: () => void) => (touch ? { onClick: run } : { onSelect: run });
  const row = (browser: BrowserChoice) => (
    <MenuAction key={browser.profile} {...kind as object} {...press(() => onPick(browser.profile))} selected={touch && browser.profile === profile}
      label={<>{browser.name}{browser.signedInAs && <span className="text-muted-foreground"> · {browser.signedInAs}</span>}</>}
      trailing={<span className="ml-auto flex items-center gap-1.5 text-muted-foreground">{browser.kind === 'incognito' && <HatGlasses size={14} aria-hidden />}{browser.profile === profile && !touch && <Check size={14} className="text-foreground" aria-label="Showing" />}</span>} />
  );
  const agents = browsers.filter(browser => browser.kind === 'agent');
  const line = touch ? <div className="mx-3 my-1.5 border-t border-border" /> : <DropdownMenuSeparator />;
  return (
    <>
      {browsers.filter(browser => browser.kind !== 'agent').map(row)}
      {agents.length > 0 && line}
      {agents.map(row)}
      {line}
      <MenuAction {...kind as object} {...press(onNew)} label="New profile…" />
      {onManage && <MenuAction {...kind as object} {...press(onManage)} label="Manage profiles…" />}
    </>
  );
}
