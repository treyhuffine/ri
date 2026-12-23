'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Ban, ClipboardPaste, Download, EllipsisVertical, Ellipsis, Globe, Keyboard, KeyRound, Layers, Loader2, Minus, Plus, RotateCw, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { ActionPrimitive } from '@/components/ui/button';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/system/menu';
import { MenuAction } from '@/components/system/menu-action';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/system/sheet';
import { toast } from 'sonner';
import { HOTKEYS } from '@/constants/commands';
import { useBrowserView, type BrowserHandle } from '@/hooks/use-browser-view';
import { HERE, hasNativeBrowser, useNativeBrowser } from '@/hooks/use-native-browser';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { BrowserViewCommand, BrowserViewSize, BrowserViewTarget } from '@/lib/browser/viewer-contract';
import { trpc } from '@/lib/trpc/client';
import { BrowserAddress, shortUrl } from './browser-address';
import { DownloadList, DownloadsButton, useDownloadNews, type LocalFile } from './browser-downloads';
import { BrowserNotice } from './browser-notice';
import { BrowserPage, type BrowserPageHandle } from './browser-page';
import { NativePage } from './native-page';
import { usePickedBrowser } from './show-browser';
import { BrowserChoices, BrowserSwitcher, BrowserTabs, TabIcon, tabName, type BrowserChoice } from './browser-tabs';

/** Room for the browser's name beside the tabs. */
const WIDE = 640;
/** A finger needs the controls where the thumb is. */
const PHONE = 600;
const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];

/**
 * A browser, the person's or the one an agent works in. The same view beside a
 * chat, on an agent's page, on Home and on a phone.
 *
 * An agent's runs on the Home and is watched as a picture, and so is the
 * person's own on a phone or the web. In the desktop app theirs is made of
 * real pages in the window, signed in to the same sites.
 */
export function BrowserView({ workspaceId, profile }: BrowserViewTarget) {
  const team = useOptionalHomeContext()?.home.kind === 'team';
  if (team) return <Cover title="Your browsers are in My Ri" detail="A browser holds one person's sign-ins, so a team doesn't have one." />;
  // One opened on a browser by name stays on it. The others show whichever one they're asked to.
  return profile ? <Named key={profile} profile={profile} /> : <Beside key={workspaceId ?? ''} workspaceId={workspaceId} />;
}

function Named({ profile }: { profile: string }) {
  const [picked, pick] = useState(profile);
  return <Browser key={picked} target={{ profile: picked }} pick={pick} />;
}

function Beside({ workspaceId }: { workspaceId?: string }) {
  const [picked, pick] = usePickedBrowser(workspaceId ?? null);
  return <Browser key={picked ?? ''} target={picked ? { profile: picked } : { workspaceId }} pick={pick} />;
}

interface BrowserProps { target: BrowserViewTarget; pick: (profile: string) => void }

function Browser({ target, pick }: BrowserProps) {
  const native = useSyncExternalStore(never, hasNativeBrowser, () => null);
  // Until it's known, neither. The other one would start a browser nobody asked for.
  if (native === null) return null;
  const own = target.profile ? target.profile === HERE : !target.workspaceId;
  return native && own ? <NativeBrowser pick={pick} /> : <StreamedBrowser target={target} pick={pick} />;
}
const never = () => () => {};

/** Browsing on the Home, seen as pictures of its pages. */
function StreamedBrowser({ target, pick }: BrowserProps) {
  const touch = useTouchFirst();
  const page = useRef<BrowserPageHandle>(null);
  const [spaceRef, space] = useSpace();
  const [typing, setTyping] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [nudge, setNudge] = useState(0);
  const size = useSettledSize(space, zoom, touch && typing);
  const view = useBrowserView({
    target, size,
    onFrame: useCallback(frame => page.current?.draw(frame), []),
    onRefused: useCallback(() => setNudge(count => count + 1), []),
    onError: useCallback((message: string) => { toast.error(message); }, []),
  });
  const watching = view.state?.control.state === 'agent';
  const [wasWatching, setWasWatching] = useState(watching);
  if (wasWatching !== watching) { setWasWatching(watching); setNudge(0); }

  const focusPage = () => page.current?.focus();
  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
  const paste = () => {
    void navigator.clipboard.readText().then(text => { if (text) view.send({ kind: 'text', text: text.slice(0, 100_000) }); }, () => { toast.error('Ri isn\'t allowed to read the clipboard here.'); });
    if (!touch) focusPage();
  };
  return (
    <BrowserFrame view={view} target={target} pick={pick} touch={touch} zoom={zoom} setZoom={setZoom} nudge={nudge} spaceRef={spaceRef} focusPage={focusPage} paste={canPaste ? paste : undefined}>
      {({ blank, edit, children }) => <BrowserPage ref={page} view={view} space={space} zoom={zoom} touch={touch} blank={blank} onAddress={edit} onTyping={setTyping}>{children}</BrowserPage>}
    </BrowserFrame>
  );
}

/** Browsing on this computer, in real pages the desktop app puts in the space. */
function NativeBrowser({ pick }: { pick: (profile: string) => void }) {
  const touch = useTouchFirst();
  const editor = useRef<() => void>(() => {});
  const view = useNativeBrowser({
    onAddress: useCallback(() => editor.current(), []),
    onError: useCallback((message: string) => { toast.error(message); }, []),
  });
  const { act, failure, allowed } = view;
  const local = useCallback<LocalFile>((id, show) => { void act({ type: 'download', id, show }); }, [act]);
  return (
    <BrowserFrame view={view} target={OWN} pick={pick} touch={touch} zoom={view.zoom} setZoom={zoom => void act({ type: 'zoom', zoom })} nudge={0} focusPage={() => void act({ type: 'focus' })} local={local}
      stopAllowing={allowed.length ? { what: allowed.join(' and '), run: () => void act({ type: 'forget-site' }) } : undefined}>
      {({ blank, edit, children }) => {
        editor.current = edit;
        return (
          <NativePage view={view} hidden={blank || !!failure || view.state?.page === 'crashed' || !view.state}>
            {failure && <Cover title={failure.title} detail={failure.detail} action={<Button size="md" onClick={() => void view.run({ kind: 'reload' })}>Try again</Button>} />}
            {children}
          </NativePage>
        );
      }}
    </BrowserFrame>
  );
}
/** Whose history the address field offers. Everywhere they browse adds to the same one. */
const OWN: BrowserViewTarget = {};

interface FrameProps extends BrowserProps {
  view: BrowserHandle;
  touch: boolean;
  zoom: number;
  setZoom: (zoom: number) => void;
  /** Changes each time they click a page an agent has. */
  nudge: number;
  spaceRef?: React.Ref<HTMLDivElement>;
  focusPage: () => void;
  /** Only for a page that can't be pasted into directly. */
  paste?: () => void;
  local?: LocalFile;
  stopAllowing?: { what: string; run: () => void };
  /** The page, with what's drawn over it. `edit` opens the address field. */
  children: (page: { blank: boolean; edit: () => void; children: React.ReactNode }) => React.ReactNode;
}

/** Everything around a page: tabs, the address, downloads, and who has it. */
function BrowserFrame({ view, target, pick, touch, zoom, setZoom, nudge, spaceRef, focusPage, paste, local, stopAllowing, children }: FrameProps) {
  const [frameRef, frame] = useSpace();
  const [editing, setEditing] = useState(false);
  const phone = touch && frame !== null && frame.width < PHONE;
  const { state, connection } = view;
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  useDownloadNews(state?.downloads, downloadsOpen, local);
  const lost = useLasting(connection === 'lost', 1_200);

  const { data: onHome = [] } = useQuery(trpc.browserView.browsers.queryOptions());
  const browsers = useMemo(() => browserChoices(onHome), [onHome]);
  const name = browsers.find(({ profile }) => profile === state?.profile)?.name ?? state?.name ?? '';
  const mine = state?.profile === HERE || onHome.some(({ profile, mine }) => mine && profile === state?.profile);
  const tab = state?.tabs.find(tab => tab.id === state.activeTabId);
  const blank = !!tab?.blank;
  const run = useCallback((command: BrowserViewCommand) => void view.run(command), [view]);
  const go = (address: string) => {
    run({ kind: 'go', address });
    if (!touch) focusPage();
  };
  const newTab = () => { void view.run({ kind: 'new-tab' }).then(opened => { if (opened && !phone) setEditing(true); }); };
  const browser: BrowserControls = { view, name, run, go, newTab, target, browsers, pick, zoom, setZoom, editing, setEditing, downloadsOpen, setDownloadsOpen, url: tab?.url ?? '', focusPage, paste, local, stopAllowing };

  const notice = connection === 'closed' ? null : <BrowserNotice state={state} lost={lost} nudge={nudge} run={run} />;
  // When the page is theirs to use, it could cover the very button they need. While they only watch, the page keeps its size.
  const beside = phone || state?.control.state === 'asked' || state?.control.state === 'person';
  return (
    <section ref={frameRef} aria-label={state ? `Browser: ${name}` : 'Browser'} className="ri-browser relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
      {!phone && <Toolbar {...browser} wide={(frame?.width ?? 0) >= WIDE} touch={touch} />}
      <div ref={spaceRef} className="relative flex min-h-0 flex-1">
        {children({ blank, edit: () => setEditing(true), children: <>
          {blank && connection !== 'closed' && <StartPage target={target} onGo={go} name={name} mine={mine} />}
          <PageCover view={view} />
          {!beside && <div data-over-page className="ri-browser-notice-space pointer-events-none absolute inset-x-3 bottom-4 z-10">{notice}</div>}
        </> })}
      </div>
      {beside && <div className="ri-browser-notice-space ri-browser-notice-space--row shrink-0 px-2 not-empty:border-t not-empty:py-1">{notice}</div>}
      {phone && <PhoneBar {...browser} />}
    </section>
  );
}

/** In the desktop app theirs is on this computer. The one on the Home is where Ri's main chat browses, signed in as them. */
function browserChoices(onHome: Array<BrowserChoice & { mine: boolean }>): BrowserChoice[] {
  if (!hasNativeBrowser()) return onHome;
  return [{ profile: HERE, name: 'Your browser' }, ...onHome.map(({ profile, name, mine }) => ({ profile, name: mine ? 'Main chat' : name }))];
}

interface BrowserControls {
  view: BrowserHandle;
  name: string;
  run: (command: BrowserViewCommand) => void;
  go: (address: string) => void;
  newTab: () => void;
  target: BrowserViewTarget;
  browsers: BrowserChoice[];
  pick: (profile: string) => void;
  zoom: number;
  setZoom: (zoom: number) => void;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  downloadsOpen: boolean;
  setDownloadsOpen: (open: boolean) => void;
  url: string;
  focusPage: () => void;
  paste?: () => void;
  local?: LocalFile;
  stopAllowing?: { what: string; run: () => void };
}

// ── A computer: tabs, then the address ──────────────────────────────────────

function Toolbar({ wide, touch, ...browser }: BrowserControls & { wide: boolean; touch: boolean }) {
  const { view: { state }, name, run, go, newTab, target, browsers, pick, editing, setEditing, url } = browser;
  return (
    <header className="shrink-0">
      <BrowserTabs state={state} run={run} onNewTab={newTab}>
        {wide && state && <BrowserSwitcher name={name} profile={state.profile} browsers={browsers} onPick={pick} />}
      </BrowserTabs>
      <div className="ri-browser-row relative border-b border-border pb-1">
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton label="Back" tipSide="top" shortcut={HOTKEYS.navigateBack.label} disabled={!state?.canGoBack} onClick={() => run({ kind: 'back' })}><ArrowLeft /></IconButton>
          <IconButton label="Forward" tipSide="top" shortcut={HOTKEYS.navigateForward.label} disabled={!state?.canGoForward} onClick={() => run({ kind: 'forward' })}><ArrowRight /></IconButton>
          {state?.loading
            ? <IconButton label="Stop loading" tipSide="top" onClick={() => run({ kind: 'stop' })}><X /></IconButton>
            : <IconButton label="Reload" tipSide="top" shortcut={HOTKEYS.browserReload.label} disabled={!url} onClick={() => run({ kind: 'reload' })}><RotateCw /></IconButton>}
        </div>
        <div className="flex min-w-0 flex-1 justify-center">
          <BrowserAddress key={state?.activeTabId} url={url} target={target} touch={touch} editing={editing} onEditing={setEditing} onGo={go} />
        </div>
        {state?.playing && <IconButton label={browser.view.muted ? 'Unmute' : 'Mute'} tipSide="top" onClick={() => browser.view.mute(!browser.view.muted)}>{browser.view.muted ? <VolumeX /> : <Volume2 />}</IconButton>}
        <DownloadsButton downloads={state?.downloads ?? []} run={run} open={browser.downloadsOpen} setOpen={browser.setDownloadsOpen} local={browser.local} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><IconButton label="More" tipSide="top"><Ellipsis /></IconButton></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={event => event.preventDefault()}>
            <MoreItems {...browser} />
            {!wide && browsers.length > 1 && <><DropdownMenuSeparator /><DropdownMenuLabel>Browser</DropdownMenuLabel><BrowserChoices profile={state?.profile ?? null} browsers={browsers} onPick={pick} /></>}
          </DropdownMenuContent>
        </DropdownMenu>
        {state?.loading && <div className="ri-browser-progress" aria-hidden />}
      </div>
    </header>
  );
}

function MoreItems({ view, run, zoom, setZoom, paste, stopAllowing }: BrowserControls) {
  const client = useQueryClient();
  const at = ZOOMS.indexOf(zoom);
  return (
    <>
      <div className="flex items-center gap-1 py-1 pr-1 pl-2 text-[13px]" role="group" aria-label="Zoom">
        <span className="flex-1">Zoom</span>
        <IconButton label="Smaller" disabled={at <= 0} onClick={() => setZoom(ZOOMS[at - 1])}><Minus /></IconButton>
        <Button variant="ghost" className="w-14 tabular-nums" aria-label="Actual size" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</Button>
        <IconButton label="Bigger" disabled={at >= ZOOMS.length - 1} onClick={() => setZoom(ZOOMS[at + 1])}><Plus /></IconButton>
      </div>
      <DropdownMenuSeparator />
      {paste && <MenuAction kind="menu" leading={<ClipboardPaste size={14} />} label="Paste into the page" disabled={!view.state} onSelect={paste} />}
      {view.state?.lent && <MenuAction kind="menu" leading={<KeyRound size={14} />} label="Stop using my sign-in here" onSelect={() => { run({ kind: 'take-back-sign-in' }); toast.success(`${view.state!.name} is signed out here. You aren't.`); }} />}
      {stopAllowing && <MenuAction kind="menu" leading={<Ban size={14} />} label={`Stop allowing the ${stopAllowing.what}`} onSelect={stopAllowing.run} />}
      <MenuAction kind="menu" leading={<Trash2 size={14} />} label="Clear browsing history" disabled={!view.state}
        onSelect={() => void view.run({ kind: 'clear-history' }).then(cleared => {
          if (!cleared) return;
          void client.resetQueries(trpc.browserView.history.pathFilter());
          toast.success('Browsing history cleared. Your sign-ins stay.');
        })} />
    </>
  );
}

// ── A phone: the page, then one bar under the thumb ─────────────────────────

function PhoneBar(browser: BrowserControls) {
  const { view, run, go, newTab, target, browsers, pick, editing, setEditing, url, focusPage, downloadsOpen, setDownloadsOpen } = browser;
  const [tabsOpen, setTabsOpen] = useState(false);
  const { state } = view;
  const downloads = state?.downloads ?? [];
  const count = state?.tabs.length ?? 0;
  return (
    <>
      <nav aria-label="Browser controls" className="relative flex h-14 shrink-0 items-center gap-0.5 border-t border-border px-2">
        <IconButton size="touch" label="Back" disabled={!state?.canGoBack} onClick={() => run({ kind: 'back' })}><ArrowLeft /></IconButton>
        <BrowserAddress url={url} target={target} touch editing={false} onEditing={setEditing} onGo={go} />
        <IconButton size="touch" label="Keyboard" disabled={!url} onClick={focusPage}><Keyboard /></IconButton>
        <IconButton size="touch" label={count === 1 ? '1 tab' : `${count} tabs`} disabled={!state} onClick={() => setTabsOpen(true)}><Layers /></IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><IconButton size="touch" label="More"><EllipsisVertical /></IconButton></DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-64" onCloseAutoFocus={event => event.preventDefault()}>
            <MenuAction kind="menu" size="touch" leading={<ArrowRight size={16} />} label="Forward" disabled={!state?.canGoForward} onSelect={() => run({ kind: 'forward' })} />
            {state?.loading
              ? <MenuAction kind="menu" size="touch" leading={<X size={16} />} label="Stop loading" onSelect={() => run({ kind: 'stop' })} />
              : <MenuAction kind="menu" size="touch" leading={<RotateCw size={16} />} label="Reload" disabled={!url} onSelect={() => run({ kind: 'reload' })} />}
            {state?.playing && <MenuAction kind="menu" size="touch" leading={view.muted ? <Volume2 size={16} /> : <VolumeX size={16} />} label={view.muted ? 'Unmute' : 'Mute'} onSelect={() => view.mute(!view.muted)} />}
            {downloads.length > 0 && <MenuAction kind="menu" size="touch" leading={<Download size={16} />} label="Downloads" onSelect={() => setDownloadsOpen(true)} />}
            <DropdownMenuSeparator />
            <MoreItems {...browser} />
          </DropdownMenuContent>
        </DropdownMenu>
        {state?.loading && <div className="ri-browser-progress top-0 bottom-auto" aria-hidden />}
      </nav>
      {editing && (
        <div className="absolute inset-0 z-30 flex items-start gap-1 bg-background p-3">
          <BrowserAddress url={url} target={target} touch inline editing onEditing={setEditing} onGo={go} />
          <IconButton size="touch" label="Cancel" onClick={() => setEditing(false)}><X /></IconButton>
        </div>
      )}
      <Sheet open={downloadsOpen} onOpenChange={setDownloadsOpen}>
        <SheetContent side="bottom" safeArea className="max-h-[80dvh]" aria-describedby={undefined}>
          <SheetHeader><SheetTitle>Downloads</SheetTitle></SheetHeader>
          <div className="min-h-0 overflow-y-auto px-2 pb-3"><DownloadList downloads={downloads} run={run} touch /></div>
        </SheetContent>
      </Sheet>
      <Sheet open={tabsOpen} onOpenChange={setTabsOpen}>
        <SheetContent side="bottom" safeArea className="max-h-[80dvh]" aria-describedby={undefined}>
          <SheetHeader><SheetTitle>Tabs</SheetTitle></SheetHeader>
          <div className="min-h-0 overflow-y-auto px-2 pb-3">
            {state?.tabs.map(tab => (
              <div key={tab.id} className="flex items-center">
                <MenuAction size="touch" className="min-w-0 flex-1" selected={tab.id === state.activeTabId} leading={<TabIcon tab={tab} loading={false} />} label={<span className="block truncate">{tabName(tab)}</span>}
                  onClick={() => { run({ kind: 'select-tab', tabId: tab.id }); setTabsOpen(false); }} />
                <IconButton size="touch" label={`Close ${tabName(tab)}`} tooltip="Close tab" onClick={() => run({ kind: 'close-tab', tabId: tab.id })}><X /></IconButton>
              </div>
            ))}
            <MenuAction size="touch" className="w-full" leading={<Plus size={16} />} label="New tab" onClick={() => { newTab(); setTabsOpen(false); }} />
            {browsers.length > 1 && (
              <>
                <p className="px-3 pt-4 pb-1 text-xs text-muted-foreground">Browser</p>
                {browsers.map(browser => <MenuAction key={browser.profile} size="touch" className="w-full" selected={browser.profile === state?.profile} label={browser.name} onClick={() => { pick(browser.profile); setTabsOpen(false); }} />)}
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

// ── In place of a page ──────────────────────────────────────────────────────

/** A new tab: where they've been lately, one click away. */
function StartPage({ target, name, mine, onGo }: { target: BrowserViewTarget; name: string; mine: boolean; onGo: (address: string) => void }) {
  const { data } = useQuery(trpc.browserView.history.queryOptions({ ...target, limit: 60 }, { staleTime: 0 }));
  const seen = new Set<string>();
  const sites = (data ?? []).filter(page => {
    const { host } = new URL(page.url);
    return !seen.has(host) && !!seen.add(host);
  }).slice(0, 8);
  return (
    <div data-over-page className="absolute inset-0 flex touch-auto flex-col items-center overflow-y-auto bg-background px-6 pt-[14vh] pb-20">
      <div className="w-full max-w-md">
        <h2 className="px-2.5 text-lg font-semibold text-balance">{name}</h2>
        {sites.length ? (
          <>
            <p className="px-2.5 pb-3 text-sm text-muted-foreground">Recently here</p>
            {sites.map(page => (
              <ActionPrimitive key={page.url} className="ri-browser-suggestion hover:bg-muted" onClick={() => onGo(page.url)}>
                <Globe size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">{page.title || shortUrl(page.url)} <span className="text-muted-foreground">{new URL(page.url).host.replace(/^www\./, '')}</span></span>
              </ActionPrimitive>
            ))}
          </>
        ) : <p className="px-2.5 text-sm text-pretty text-muted-foreground">Sites you sign in to here stay signed in, on every device you open Ri on.{mine && ' Your main chat can use them too.'}</p>}
      </div>
    </div>
  );
}

function PageCover({ view: { connection, state, error, open, run } }: { view: BrowserHandle }) {
  const slow = useLasting(connection === 'connecting' && !state, 400);
  if (connection === 'closed') return <Cover title="The browser is closed" detail="Its tabs and sign-ins are kept." action={<Button variant="primary" size="md" onClick={open}>Open it again</Button>} />;
  if (!state) {
    if (error) return <Cover title="The browser didn't open" detail={error} action={<Button size="md" onClick={open}>Try again</Button>} />;
    return slow ? <Cover icon={<Loader2 size={18} className="animate-spin motion-reduce:animate-none" />} title="Opening the browser" /> : null;
  }
  if (state.page === 'crashed') return <Cover title="This page stopped working" detail="Reloading usually brings it back." action={<Button variant="primary" size="md" onClick={() => void run({ kind: 'reload' })}>Reload</Button>} />;
  return null;
}

function Cover({ icon, title, detail, action }: { icon?: React.ReactNode; title: string; detail?: string; action?: React.ReactNode }) {
  return (
    <div data-over-page className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-background p-6 text-center">
      {icon && <span className="pb-1 text-muted-foreground">{icon}</span>}
      <p className="text-sm font-medium">{title}</p>
      {detail && <p className="max-w-xs text-sm text-pretty text-muted-foreground">{detail}</p>}
      {action && <div className="pt-3">{action}</div>}
    </div>
  );
}

// ── Measuring ───────────────────────────────────────────────────────────────

type Space = { width: number; height: number };

/** An element's size. A panel that's hidden has none, and keeps the one it had. */
function useSpace(): [(node: HTMLElement | null) => (() => void) | undefined, Space | null] {
  const [space, setSpace] = useState<Space | null>(null);
  const watch = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    const update = () => {
      const { width, height } = node.getBoundingClientRect();
      if (width && height) setSpace(was => (was?.width === Math.floor(width) && was.height === Math.floor(height) ? was : { width: Math.floor(width), height: Math.floor(height) }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [watch, space];
}

/** The size to give the page. A phone's keyboard covers it for a moment, and laying the page out again under someone's finger loses their place. */
function useSettledSize(space: Space | null, zoom: number, keyboard: boolean): BrowserViewSize | null {
  const [kept, setKept] = useState<Space | null>(space);
  const covered = keyboard && kept !== null && space !== null && space.width === kept.width && space.height < kept.height;
  if (!covered && (kept?.width !== space?.width || kept?.height !== space?.height)) setKept(space);
  const settled = covered ? kept : space;
  return useMemo(() => {
    if (!settled) return null;
    const between = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
    return {
      width: between(Math.round(settled.width / zoom), 240, 3840), height: between(Math.round(settled.height / zoom), 200, 2400),
      scale: between((typeof window === 'undefined' ? 1 : window.devicePixelRatio) * zoom, 1, 3),
    };
  }, [settled, zoom]);
}

/** True once something has gone on long enough to be worth saying. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  if (!on && lasted) setLasted(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && lasted;
}
