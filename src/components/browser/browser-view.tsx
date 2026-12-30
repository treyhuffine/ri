'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppWindow, ArrowLeft, ArrowRight, Ban, Check, ClipboardPaste, Download, EllipsisVertical, Ellipsis, Globe, Import, Keyboard, Loader2, Minus, Plus, RotateCw, Smartphone, SquareDashedMousePointer, TextSearch, Trash2, Video, Volume2, VolumeX, X } from 'lucide-react';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { ActionPrimitive } from '@/components/ui/button';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/system/menu';
import { MenuAction } from '@/components/system/menu-action';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/system/sheet';
import { toast } from 'sonner';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { useBrowserView, type BrowserHandle } from '@/hooks/use-browser-view';
import { useBrowsers, useCheckDeleted, useIsDeleted } from '@/hooks/use-browser-profiles';
import { HERE, hasNativeBrowser, hasNativeProfiles, hereOn, profileHere, useNativeBrowser } from '@/hooks/use-native-browser';
import { canImportInto, useImportSources } from '@/hooks/use-import-sign-ins';
import { useClientLocation } from '@/hooks/use-client-location';
import { thisComputer, useSignInSharing } from '@/hooks/use-sign-in-sharing';
import { localPortOptions, useLocalApps } from '@/hooks/use-local-apps';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { AGENT_PREFIX, INCOGNITO } from '@/lib/browser/agent-profile';
import type { ListedBrowser } from '@/lib/browser/profiles';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';
import { isLocalAddress } from '@/lib/local-apps/local-address';
import type { BrowserViewCommand, BrowserViewPointer, BrowserViewSize, BrowserViewTarget } from '@/lib/browser/viewer-contract';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';
import { BrowserAddress, shortUrl } from './browser-address';
import { DownloadList, DownloadsButton, useDownloadNews, type LocalFile } from './browser-downloads';
import { BrowserFind } from './browser-find';
import { BrowserNotice } from './browser-notice';
import { BrowserPage, type AgentPointerAt, type BrowserPageHandle } from './browser-page';
import { PickBar, type Picking, type Stroke } from './browser-picker';
import { NativePage } from './native-page';
import { StopRecording, usePageRecording, type PageRecording } from './page-recording';
import { openSettings } from '@/components/settings/settings-store';
import { ImportDialog } from './import-dialog';
import { ProfileNameDialog } from './profile-name-dialog';
import { askForAddress, useAskedAddress, usePickedBrowser } from './show-browser';
import { BrowserChoices, BrowserSwitcher, BrowserTabs, MarkedTabIcon, tabLabel, tabName, useAfterMenu, type BrowserChoice, type BrowserChoicesProps } from './browser-tabs';

/** Room for the browser's name beside the tabs. */
const WIDE = 440;
/** A finger needs the controls where the thumb is. */
const PHONE = 600;
/** A page as a phone shows it, on a screen with room to spare around it. */
const PHONE_PAGE = { width: 390, height: 844, around: 40 };
/** The browsers they look at that way, until Ri is loaded again. */
const phoneSized = new Set<string>();
const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];

/**
 * A browser, the person's or the one an agent works in. The same view beside a
 * chat, on an agent's page, on Home and on a phone.
 *
 * An agent's runs on the Home and is watched as a picture, and so is the
 * person's own on a phone or the web. In the desktop app theirs is made of
 * real pages in the window, signed in to the same sites.
 */
export function BrowserView({ workspaceId, profile, chat, onAddToChat }: BrowserViewTarget & {
  /** The chat it's beside, whose tab it opens on. */
  chat?: string;
  /** Put something from the page in that chat's message box. */
  onAddToChat?: (parts: AppDraftPart[]) => void;
}) {
  const team = useOptionalHomeContext()?.home.kind === 'team';
  if (team) return <Cover title="Your browsers are in My Ri" detail="A browser holds one person's sign-ins, so a team doesn't have one." />;
  // One opened on a browser by name stays on it. The others show whichever one they're asked to.
  return profile ? <Named key={profile} profile={profile} onAddToChat={onAddToChat} /> : <Beside key={workspaceId ?? ''} workspaceId={workspaceId} chat={chat} onAddToChat={onAddToChat} />;
}

function Named({ profile, onAddToChat }: { profile: string } & Pick<BrowserProps, 'onAddToChat'>) {
  const [last, pick] = useState<string | undefined>(profile);
  const picked = useIsDeleted(last) ? undefined : last;
  return <Browser key={picked} target={{ profile: picked }} pick={pick} onAddToChat={onAddToChat} />;
}

function Beside({ workspaceId, chat, onAddToChat }: { workspaceId?: string } & Pick<BrowserProps, 'chat' | 'onAddToChat'>) {
  const [last, pick] = usePickedBrowser(workspaceId ?? null);
  const picked = useIsDeleted(last) ? null : last;
  return <Browser key={picked ?? ''} target={picked ? { profile: picked } : { workspaceId }} chat={chat} pick={pick} onAddToChat={onAddToChat} />;
}

interface BrowserProps { target: BrowserViewTarget; chat?: string; pick: (profile: string) => void; onAddToChat?: (parts: AppDraftPart[]) => void }

function Browser({ target, chat, pick, onAddToChat }: BrowserProps) {
  const native = useSyncExternalStore(never, hasNativeBrowser, () => null);
  // Until it's known, neither. The other one would start a browser nobody asked for.
  if (native === null) return null;
  const here = target.profile ? profileHere(target.profile) : target.workspaceId ? undefined : null;
  return native && here !== undefined ? <NativeBrowser profile={here} pick={pick} onAddToChat={onAddToChat} /> : <StreamedBrowser target={target} chat={chat} pick={pick} onAddToChat={onAddToChat} />;
}
const never = () => () => {};

/** Browsing on the Home, seen as pictures of its pages. */
function StreamedBrowser({ target, chat, pick, onAddToChat }: BrowserProps) {
  const touch = useTouchFirst();
  const page = useRef<BrowserPageHandle>(null);
  const [spaceRef, space] = useSpace();
  const [typing, setTyping] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [nudge, setNudge] = useState(0);
  const [pointer, setPointer] = useState<AgentPointerAt | null>(null);
  const size = useSettledSize(space, zoom, touch && typing);
  const view = useBrowserView({
    target, chat, size,
    onFrame: useCallback(async frame => { await page.current?.draw(frame); }, []),
    onPointer: useCallback((at: BrowserViewPointer) => setPointer(was => ({ ...at, step: (was?.step ?? 0) + 1 })), []),
    onRefused: useCallback(() => setNudge(count => count + 1), []),
    onError: useCallback((message: string) => { toast.error(message); }, []),
  });
  const watching = view.state?.control.state === 'agent';
  const [wasWatching, setWasWatching] = useState(watching);
  if (wasWatching !== watching) { setWasWatching(watching); setNudge(0); setPointer(null); }

  const focusPage = () => page.current?.focus();
  // On this page, until they go to another or an agent is using it.
  const tab = view.state?.tabs.find(tab => tab.id === view.state?.activeTabId);
  const here = tab && !tab.blank && view.state?.page !== 'crashed' && !watching && view.state?.control.state !== 'taking' ? `${tab.id} ${tab.url}` : null;
  const [finding, setFinding] = useState({ on: '', asked: 0 });
  const openFind = here === null ? null : () => setFinding(({ asked }) => ({ on: here, asked: asked + 1 }));
  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
  const paste = () => {
    void navigator.clipboard.readText().then(text => { if (text) view.send({ kind: 'text', text: text.slice(0, 100_000) }); }, () => { toast.error('Ri isn\'t allowed to read the clipboard here.'); });
    if (!touch) focusPage();
  };
  return (
    <BrowserFrame view={view} target={target} pick={pick} onAddToChat={onAddToChat} touch={touch} zoom={zoom} setZoom={setZoom} nudge={nudge} spaceRef={spaceRef} focusPage={focusPage} paste={canPaste ? paste : undefined} find={openFind}>
      {({ blank, edit, picking, recording, children }) => <BrowserPage ref={page} view={view} space={space} zoom={zoom} touch={touch} blank={blank} picking={picking} recording={recording} pointer={watching && pointer?.tabId === view.state?.activeTabId ? pointer : null} onAddress={edit} onFind={() => openFind?.()} onTyping={setTyping}>
        {children}
        {here !== null && finding.on === here && <BrowserFind find={view.find} asked={finding.asked} touch={touch} onClose={() => { setFinding(({ asked }) => ({ on: '', asked })); if (!touch) focusPage(); }} />}
      </BrowserPage>}
    </BrowserFrame>
  );
}

/** Browsing on this computer, in real pages the desktop app puts in the space. */
function NativeBrowser({ profile, pick, onAddToChat }: { profile: string | null } & Pick<BrowserProps, 'pick' | 'onAddToChat'>) {
  const touch = useTouchFirst();
  const editor = useRef<() => void>(() => {});
  const view = useNativeBrowser({
    profile,
    onAddress: useCallback(() => editor.current(), []),
    onError: useCallback((message: string) => { toast.error(message); }, []),
  });
  const { act, failure, allowed } = view;
  const local = useCallback<LocalFile>((id, show) => { void act({ type: 'download', id, show }); }, [act]);
  // Whose history the address field offers. Everywhere they browse on a profile adds to the same one.
  const target = useMemo<BrowserViewTarget>(() => (profile ? { profile } : {}), [profile]);
  return (
    <BrowserFrame view={view} target={target} pick={pick} onAddToChat={onAddToChat} touch={touch} zoom={view.zoom} setZoom={zoom => void act({ type: 'zoom', zoom })} find={() => void act({ type: 'find' })} nudge={0} focusPage={() => void act({ type: 'focus' })} local={local}
      stopAllowing={allowed.length ? { what: allowed.join(' and '), run: () => void act({ type: 'forget-site' }) } : undefined}>
      {({ blank, edit, picking, recording, children }) => {
        editor.current = edit;
        return (
          <NativePage view={view} picking={picking} recording={recording} hidden={blank || !!failure || view.state?.page === 'crashed' || !view.state}>
            {failure && <Cover title={failure.title} detail={failure.detail} action={<div className="flex flex-wrap justify-center gap-2">
              <Button size="md" onClick={() => void view.run({ kind: 'reload' })}>Try again</Button>
              <OpenOnHome profile={profile} url={view.state?.tabs.find(tab => tab.id === view.state?.activeTabId)?.url ?? ''} pick={pick} />
            </div>} />}
            {children}
          </NativePage>
        );
      }}
    </BrowserFrame>
  );
}

/** `localhost` is this computer, and what they're after may be running on the Home's. It opens there in the same profile. */
function OpenOnHome({ profile, url, pick }: { profile: string | null; url: string; pick: (profile: string) => void }) {
  const away = useClientLocation().kind === 'remote' && isLocalAddress(url);
  const { data } = useQuery({ ...localPortOptions(url), enabled: away, refetchInterval: 4_000 });
  const { data: browsers } = useBrowsers({ enabled: away });
  const there = profile ?? browsers?.find(({ kind }) => kind === 'default')?.profile;
  if (!away || !data?.running || !there) return null;
  return <Button variant="primary" size="md" onClick={() => { askForAddress(there, url); pick(there); }}>Open it on {data.computer}</Button>;
}

interface FrameProps extends Omit<BrowserProps, 'chat'> {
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
  /** Find words on the page. Null when they can't now. */
  find: (() => void) | null;
  /** The page, with what's drawn over it. `edit` opens the address field. */
  children: (page: { blank: boolean; edit: () => void; picking: Picking | null; recording: PageRecording | null; children: React.ReactNode }) => React.ReactNode;
}

/** Everything around a page: tabs, the address, downloads, and who has it. */
function BrowserFrame({ view, target, pick, onAddToChat, touch, zoom, setZoom, nudge, spaceRef, focusPage, paste, local, stopAllowing, find, children }: FrameProps) {
  const [frameRef, frame] = useSpace();
  const [editing, setEditing] = useState(false);
  const phone = touch && frame !== null && frame.width < PHONE;
  const { state, connection } = view;
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  useDownloadNews(state?.downloads, downloadsOpen, local);
  const lost = useLasting(connection === 'lost', 1_200);

  const { data: onHome } = useBrowsers();
  useCheckDeleted(connection === 'closed' || (!state && !!view.error));
  // One that closed has nothing to say, and they can still go to another.
  const here = state?.profile ?? (connection === 'closed' ? target.profile : undefined);
  const stateName = state?.name ?? '';
  const signedInAs = state?.signedInAs ?? null;
  const browsers = useMemo(() => {
    const choices = browserChoices(onHome ?? [], here);
    // An agent is only listed once it has been somewhere, and this may be its first page.
    if (onHome && here?.startsWith(AGENT_PREFIX) && !choices.some(({ profile }) => profile === here)) choices.push({ profile: here, name: stateName, kind: 'agent', signedInAs });
    return choices;
  }, [onHome, here, stateName, signedInAs]);
  const showing = browsers.find(({ profile }) => profile === here);
  const name = showing?.name ?? state?.name ?? '';
  const incognito = showing?.kind === 'incognito' || target.profile === INCOGNITO;
  const [naming, setNaming] = useState(false);
  const switcher: BrowserChoicesProps = { profile: here ?? null, browsers, onPick: pick, onNew: () => setNaming(true), onManage: onHome?.some(({ kind }) => kind === 'profile') ? () => openSettings('browser') : null };
  const tab = state?.tabs.find(tab => tab.id === state.activeTabId);
  const blank = !!tab?.blank;
  const run = useCallback((command: BrowserViewCommand) => void view.run(command), [view]);
  const go = (address: string) => {
    run({ kind: 'go', address });
    if (!touch) focusPage();
  };
  useAskedAddress(connection === 'live' ? target.profile ?? null : null, address => run(blank ? { kind: 'go', address } : { kind: 'new-tab', address }));
  // An app on the Home's computer opens there, in the same profile. The desktop app's own pages are on this one, which may be another.
  const away = useClientLocation().kind === 'remote';
  const home = onHome?.find(({ kind }) => kind === 'default')?.profile;
  const goToApp = (address: string) => {
    const inApp = here && profileHere(here);
    const there = inApp ?? home;
    if (!away || !there || inApp === undefined) return go(address);
    askForAddress(there, address);
    pick(there);
  };
  const newTab = () => { void view.run({ kind: 'new-tab' }).then(opened => { if (opened && !phone) setEditing(true); }); };
  // Another tab in front, or the page gone, and there's nothing to pick from.
  const [pickingOn, setPickingOn] = useState<string | null>(null);
  // An agent works on the page at its own size, and a new tab is Ri's.
  const canBePhone = !phone && (frame?.width ?? 0) >= PHONE_PAGE.width + PHONE_PAGE.around && !blank && connection !== 'closed' && state?.control.state !== 'agent' && state?.control.state !== 'taking';
  const phoneKey = target.profile ?? target.workspaceId ?? '';
  const [asPhone, setAsPhone] = useState(() => phoneSized.has(phoneKey));
  const phoneSize = canBePhone ? { on: asPhone, set: (on: boolean) => { phoneSized[on ? 'add' : 'delete'](phoneKey); setAsPhone(on); if (!touch) focusPage(); } } : null;
  const canPick = !!onAddToChat && !!tab && !blank && !!state && state.page !== 'crashed';
  const record = usePageRecording({ url: tab?.url ?? '', title: tab?.title ?? '' }, onAddToChat);
  const isPicking = canPick && !record.recording && pickingOn === tab.id;
  const [strokes, setStrokes] = useState<Stroke[] | null>(null);
  const [taking, setTaking] = useState(false);
  const addDrawing = useRef<(() => void) | null>(null);
  const sendingPick = useRef<AbortController | null>(null);
  const startPicking = (on: string | null) => { setPickingOn(on); setStrokes(null); setTaking(false); };
  const setPicking = (on: boolean) => {
    if (!on) sendingPick.current?.abort();
    startPicking(on ? tab?.id ?? null : null);
    if (!on && !touch) focusPage();
  };
  const [importing, setImporting] = useState(false);
  // Incognito starts signed out, and that's what it's for.
  const importInto = !incognito && state && canImportInto(state.profile) ? () => setImporting(true) : null;
  const site = tab && !blank && /^https?:/.test(tab.url) ? new URL(tab.url).hostname.replace(/^www\./, '') : null;
  const imported = () => {
    // Going there again is what signs them in, and an agent on the page would lose its place.
    if (site && state?.control.state !== 'agent' && state?.control.state !== 'taking') run({ kind: 'reload' });
  };
  const undoStroke = () => setStrokes(drawn => drawn && drawn.slice(0, -1));
  const picking: Picking | null = isPicking ? {
    strokes, onStroke: stroke => setStrokes(drawn => drawn && [...drawn, stroke]), onUndo: undoStroke, add: addDrawing, sending: sendingPick, onTaking: setTaking,
    onPick: parts => { startPicking(null); onAddToChat(parts); }, onCancel: () => setPicking(false),
  } : null;
  const pickBar = isPicking ? <PickBar strokes={strokes} taking={taking} touch={phone} onDraw={() => setStrokes([])} onUndo={undoStroke} onAdd={() => addDrawing.current?.()} onCancel={() => setPicking(false)} /> : null;
  const startRecording = () => { setPickingOn(null); record.start(); if (!touch) focusPage(); };
  const browser: BrowserControls = { phoneSize, pickBar, picking: canPick && !record.recording ? isPicking : null, setPicking, record: canPick && !record.recording && !record.saving ? startRecording : null, stopRecording: <StopRecording {...record} touch={phone} onStop={record.stop} />, view, name, run, go, newTab, target, switcher, incognito, marked: incognito || (showing?.kind === 'own' && browsers[0] !== showing), zoom, setZoom, editing, setEditing, downloadsOpen, setDownloadsOpen, url: tab?.url ?? '', focusPage, paste, local, stopAllowing, importInto, find: tab && !blank ? find : null };

  const [passkeyClosed, setPasskeyClosed] = useState(false);
  if (passkeyClosed && !state?.passkey) setPasskeyClosed(false);
  const passkey = state?.passkey && !passkeyClosed ? { onImport: importInto, onClose: () => setPasskeyClosed(true) } : null;
  const notice = connection === 'closed' ? null : <BrowserNotice state={state} lost={lost} nudge={nudge} passkey={passkey} run={run} />;
  // When the page is theirs to use, it could cover the very button they need. While they only watch, the page keeps its size.
  const beside = phone || state?.control.state === 'asked' || state?.control.state === 'person' || (state?.control.state === 'free' && !!passkey);
  return (
    <section ref={frameRef} aria-label={state ? `Browser: ${name}` : 'Browser'} className="ri-browser relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
      onKeyDown={event => { if (matchesHotkey(event.nativeEvent, HOTKEYS.browserFind) && browser.find) { event.preventDefault(); event.stopPropagation(); browser.find(); } }}>
      {!phone && <Toolbar {...browser} wide={(frame?.width ?? 0) >= WIDE} touch={touch} />}
      <div className={cn('flex min-h-0 flex-1', phoneSize?.on && 'bg-muted')}>
        {/* On whole pixels, or the page is a little blurry. */}
        <div ref={spaceRef} className={cn('relative flex min-w-0 flex-1', phoneSize?.on && 'flex-none shadow-[0_0_0_1px_var(--border)]')}
          style={phoneSize?.on ? { width: PHONE_PAGE.width, maxHeight: PHONE_PAGE.height, marginLeft: Math.floor((frame!.width - PHONE_PAGE.width) / 2) } : undefined}>
          {children({ blank, edit: () => setEditing(true), picking, recording: record.recording, children: <>
            {blank && connection !== 'closed' && <StartPage target={target} touch={touch} onGo={go} onApp={goToApp} away={away} name={name} incognito={incognito} shared={!!state?.sharesSignIns} browser={state?.profile ?? null} onImport={importInto} />}
            <PageCover view={view} incognito={incognito} back={browsers[0] && (() => pick(browsers[0].profile))} />
            {!beside && !isPicking && <div data-over-page className="ri-browser-notice-space pointer-events-none absolute inset-x-3 bottom-4 z-10">{notice}</div>}
          </> })}
        </div>
      </div>
      {beside && <div className="ri-browser-notice-space ri-browser-notice-space--row shrink-0 px-2 not-empty:border-t not-empty:py-1">{notice}</div>}
      {phone && <PhoneBar {...browser} />}
      <ImportDialog browser={state?.profile ?? null} open={importing} onOpenChange={setImporting} site={site} onDone={imported} />
      <ProfileNameDialog open={naming} onOpenChange={setNaming} onDone={id => pick(hasNativeProfiles() ? hereOn(id) : id)} />
    </section>
  );
}

/**
 * In the desktop app theirs are on this computer. The ones on the Home are
 * where chats browse: the main chat in their own, and any that was asked to use
 * another of their profiles in that. An app on a Home elsewhere opens there too.
 */
function browserChoices(onHome: Array<ListedBrowser & { open: boolean }>, showing?: string): BrowserChoice[] {
  const here = hasNativeBrowser();
  const all = hasNativeProfiles();
  return onHome.flatMap(({ kind, profile, name, signedInAs, open }): BrowserChoice[] => {
    if (kind === 'default') return here ? [{ profile: HERE, name, kind: 'own' }, { profile, name: 'Main chat', kind: 'agent' }] : [{ profile, name, kind: 'own' }];
    if (kind === 'agent' || kind === 'other') return [{ profile, name, kind: 'agent', signedInAs }];
    const theirs: BrowserChoice = { profile: all ? hereOn(profile) : profile, name, kind: kind === 'incognito' ? kind : 'own' };
    return all && (open || profile === showing) ? [theirs, { profile, name: `Chats in ${name}`, kind: 'agent' }] : [theirs];
  });
}

interface BrowserControls {
  /** Whether they're picking something for the chat. Null when there's no chat, or no page. */
  picking: boolean | null;
  setPicking: (on: boolean) => void;
  /** While they pick, in place of the address and what goes with it. */
  pickBar: React.ReactNode;
  /** Start recording the page for the chat. Null when that can't be done now. */
  record: (() => void) | null;
  stopRecording: React.ReactNode;
  view: BrowserHandle;
  name: string;
  run: (command: BrowserViewCommand) => void;
  go: (address: string) => void;
  newTab: () => void;
  target: BrowserViewTarget;
  switcher: BrowserChoicesProps;
  incognito: boolean;
  /** The page as wide as a phone's. Null where it can't be, or already is. */
  phoneSize: { on: boolean; set: (on: boolean) => void } | null;
  /** It isn't the one they're usually in, so it says so even where there's little room. */
  marked: boolean;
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
  /** Bring in the sign-ins of another browser. Null where there's no point, or no way. */
  importInto: (() => void) | null;
  find: (() => void) | null;
}

const PICK = 'Pick something for the chat';

// ── A computer: tabs, then the address ──────────────────────────────────────

function Toolbar({ wide, touch, ...browser }: BrowserControls & { wide: boolean; touch: boolean }) {
  const { view, name, run, go, newTab, target, switcher, editing, setEditing, url } = browser;
  const { state } = view;
  const { then, onCloseAutoFocus } = useAfterMenu();
  return (
    <header className="shrink-0">
      <BrowserTabs state={state} run={run} onNewTab={newTab}>
        {(wide || browser.marked) && (state || view.connection === 'closed') && name && <BrowserSwitcher name={name} {...switcher} />}
      </BrowserTabs>
      {browser.pickBar ? <div className="ri-browser-row border-b border-border pb-1">{browser.pickBar}</div> : <div className="ri-browser-row relative border-b border-border pb-1">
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
        {browser.stopRecording}
        {browser.phoneSize?.on && <IconButton label="Phone size" tipSide="top" aria-pressed onClick={() => browser.phoneSize?.set(false)}><Smartphone /></IconButton>}
        {browser.picking !== null && <IconButton label={PICK} tipSide="top" onClick={() => browser.setPicking(true)}><SquareDashedMousePointer /></IconButton>}
        <DownloadsButton downloads={state?.downloads ?? []} run={run} open={browser.downloadsOpen} setOpen={browser.setDownloadsOpen} local={browser.local} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><IconButton label="More" tipSide="top"><Ellipsis /></IconButton></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={onCloseAutoFocus}>
            <MoreItems {...browser} keys={!touch} />
            {!wide && !browser.marked && <><DropdownMenuSeparator /><DropdownMenuLabel>Browser</DropdownMenuLabel><BrowserChoices {...switcher} onNew={then(switcher.onNew)} /></>}
          </DropdownMenuContent>
        </DropdownMenu>
        {state?.loading && <div className="ri-browser-progress" aria-hidden />}
      </div>}
    </header>
  );
}

function MoreItems({ view, zoom, setZoom, phoneSize, paste, record, stopAllowing, importInto, find, incognito, keys }: BrowserControls & { keys?: boolean }) {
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
      <MenuAction kind="menu" leading={<TextSearch size={14} />} label="Find on page" trailing={keys && <DropdownMenuShortcut>{HOTKEYS.browserFind.label}</DropdownMenuShortcut>} disabled={!find} onSelect={() => find?.()} />
      {phoneSize && <MenuAction kind="menu" leading={<Smartphone size={14} />} label="Phone size" trailing={phoneSize.on && <Check size={14} className="ml-auto" aria-label="On" />} onSelect={() => phoneSize.set(!phoneSize.on)} />}
      {record && <MenuAction kind="menu" leading={<Video size={14} />} label="Record for the chat" onSelect={record} />}
      {paste && <MenuAction kind="menu" leading={<ClipboardPaste size={14} />} label="Paste into the page" disabled={!view.state} onSelect={paste} />}
      {stopAllowing && <MenuAction kind="menu" leading={<Ban size={14} />} label={`Stop allowing the ${stopAllowing.what}`} onSelect={stopAllowing.run} />}
      {importInto && <MenuAction kind="menu" leading={<Import size={14} />} label="Import sign-ins…" onSelect={importInto} />}
      {!incognito && <MenuAction kind="menu" leading={<Trash2 size={14} />} label="Clear browsing history" disabled={!view.state}
        onSelect={() => void view.run({ kind: 'clear-history' }).then(cleared => {
          if (!cleared) return;
          void client.resetQueries(trpc.browserView.history.pathFilter());
          toast.success('Browsing history cleared. Your sign-ins stay.');
        })} />}
    </>
  );
}

// ── A phone: the page, then one bar under the thumb ─────────────────────────

function PhoneBar(browser: BrowserControls) {
  const { view, run, go, newTab, target, switcher, editing, setEditing, url, focusPage, downloadsOpen, setDownloadsOpen } = browser;
  const [tabsOpen, setTabsOpen] = useState(false);
  const { state } = view;
  const downloads = state?.downloads ?? [];
  const count = state?.tabs.length ?? 0;
  if (browser.pickBar) return <div className="flex h-14 shrink-0 items-center border-t border-border px-2">{browser.pickBar}</div>;
  return (
    <>
      <nav aria-label="Browser controls" className="relative flex h-14 shrink-0 items-center gap-0.5 border-t border-border px-2">
        <IconButton size="touch" label="Back" disabled={!state?.canGoBack} onClick={() => run({ kind: 'back' })}><ArrowLeft /></IconButton>
        <BrowserAddress url={url} target={target} touch editing={false} onEditing={setEditing} onGo={go} />
        {browser.stopRecording}
        <IconButton size="touch" label="Keyboard" disabled={!url} onClick={focusPage}><Keyboard /></IconButton>
        <IconButton size="touch" label={count === 1 ? '1 tab' : `${count} tabs`} disabled={!state} onClick={() => setTabsOpen(true)}>
          <b className="flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border-[1.5px] border-current px-0.5 text-[10px] font-semibold leading-none tabular-nums">{count}</b>
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><IconButton size="touch" label="More"><EllipsisVertical /></IconButton></DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-64" onCloseAutoFocus={event => event.preventDefault()}>
            <MenuAction kind="menu" size="touch" leading={<ArrowRight size={16} />} label="Forward" disabled={!state?.canGoForward} onSelect={() => run({ kind: 'forward' })} />
            {state?.loading
              ? <MenuAction kind="menu" size="touch" leading={<X size={16} />} label="Stop loading" onSelect={() => run({ kind: 'stop' })} />
              : <MenuAction kind="menu" size="touch" leading={<RotateCw size={16} />} label="Reload" disabled={!url} onSelect={() => run({ kind: 'reload' })} />}
            {state?.playing && <MenuAction kind="menu" size="touch" leading={view.muted ? <Volume2 size={16} /> : <VolumeX size={16} />} label={view.muted ? 'Unmute' : 'Mute'} onSelect={() => view.mute(!view.muted)} />}
            {browser.picking !== null && <MenuAction kind="menu" size="touch" leading={<SquareDashedMousePointer size={16} />} label={PICK} onSelect={() => browser.setPicking(true)} />}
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
        <SheetContent side="bottom" className="max-h-[80dvh]" aria-describedby={undefined}>
          <SheetHeader><SheetTitle>Downloads</SheetTitle></SheetHeader>
          <div className="min-h-0 overflow-y-auto px-2 pb-3"><DownloadList downloads={downloads} run={run} touch /></div>
        </SheetContent>
      </Sheet>
      <Sheet open={tabsOpen} onOpenChange={setTabsOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh]" aria-describedby={undefined}>
          <SheetHeader><SheetTitle>Tabs</SheetTitle></SheetHeader>
          <div className="min-h-0 overflow-y-auto px-2 pb-3">
            {state?.tabs.map(tab => (
              <div key={tab.id} className="flex items-center">
                <MenuAction size="touch" className="min-w-0 flex-1" selected={tab.id === state.activeTabId} leading={<MarkedTabIcon tab={tab} front={tab.id === state.activeTabId} loading={false} />} aria-label={tab.agent && tabLabel(tab)} label={<span className="block truncate">{tabName(tab)}</span>}
                  onClick={() => { run({ kind: 'select-tab', tabId: tab.id }); setTabsOpen(false); }} />
                <IconButton size="touch" label={`Close ${tabName(tab)}`} tooltip="Close tab" onClick={() => run({ kind: 'close-tab', tabId: tab.id })}><X /></IconButton>
              </div>
            ))}
            <MenuAction size="touch" className="w-full" leading={<Plus size={16} />} label="New tab" onClick={() => { newTab(); setTabsOpen(false); }} />
            <p className="px-3 pt-4 pb-1 text-xs text-muted-foreground">Browser</p>
            <BrowserChoices {...switcher} touch onPick={profile => { switcher.onPick(profile); setTabsOpen(false); }} onNew={() => { setTabsOpen(false); switcher.onNew(); }} onManage={switcher.onManage && (() => { setTabsOpen(false); switcher.onManage?.(); })} />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

// ── In place of a page ──────────────────────────────────────────────────────

/** A new tab: what's running on the Home's computer and where they've been lately, one click away. */
function StartPage({ target, touch, name, incognito, shared, browser, away, onImport, onGo, onApp }: { target: BrowserViewTarget; touch: boolean; name: string; incognito: boolean; shared: boolean; browser: string | null; /** They're at another computer than the Home's. */ away: boolean; onImport: (() => void) | null; onGo: (address: string) => void; onApp: (address: string) => void }) {
  const { data, isPending } = useQuery(trpc.browserView.history.queryOptions({ ...target, limit: 60 }, { staleTime: 0 }));
  const running = useLocalApps();
  const apps = running.data?.apps ?? [];
  const seen = new Set<string>(apps.map(app => new URL(app.url).host));
  const sites = (data ?? []).filter(page => {
    const { host } = new URL(page.url);
    return !seen.has(host) && !!seen.add(host);
  }).slice(0, 8);
  // Someone who hasn't been anywhere here is signed in to everything in the browser they use every day.
  const isNew = !!data && !data.length;
  const { data: others } = useImportSources(browser, { enabled: isNew && !!onImport });
  const sharing = useSignInSharing();
  // Asked first, since it decides where what they bring in ends up.
  const asks = sharing.state === 'ask' && !incognito && !!browser && profileHere(browser) !== undefined;
  // Both at once, or the second pushes the first from under the pointer.
  const ready = !isPending && !running.isPending;
  const row = cn('ri-browser-suggestion hover:bg-muted', touch && 'ri-browser-suggestion--touch');
  return (
    <div data-over-page className="absolute inset-0 flex touch-auto flex-col items-center overflow-y-auto bg-background px-6 pt-[14vh] pb-20">
      <div className="w-full max-w-md">
        <h2 className="px-2.5 text-lg font-semibold text-balance">{name}</h2>
        {asks && <ShareQuestion {...sharing} />}
        {ready && !sites.length && !asks && <p className="px-2.5 text-sm text-pretty text-muted-foreground">{incognito ? 'You start signed out everywhere. Close the last tab and it\'s all forgotten.' : shared ? 'Sign in to a site once, and your agents are signed in too.' : 'Sites you sign in to here stay signed in.'}</p>}
        {isNew && onImport && !asks && others?.some(({ locked }) => !locked) && <Button size="md" className="mt-4 ml-2.5" onClick={onImport}><Import size={13} />Import sign-ins from another browser</Button>}
        {ready && apps.length > 0 && <StartSection title={away ? `Running on ${running.data!.computer}` : 'Running on this computer'}>
          {apps.map(app => (
            <ActionPrimitive key={app.url} className={row} onClick={() => onApp(app.url)}>
              <AppWindow size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{app.name}</span>
              <span className="shrink-0 text-muted-foreground">{shortUrl(app.url)}</span>
              {app.runBy && <span className="ml-auto max-w-[45%] min-w-0 truncate pl-2 text-muted-foreground">{app.runBy}</span>}
            </ActionPrimitive>
          ))}
        </StartSection>}
        {ready && sites.length > 0 && <StartSection title="Recently here">
          {sites.map(page => (
            <ActionPrimitive key={page.url} className={row} onClick={() => onGo(page.url)}>
              <Globe size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{page.title || shortUrl(page.url)} <span className="text-muted-foreground">{new URL(page.url).host.replace(/^www\./, '')}</span></span>
            </ActionPrimitive>
          ))}
        </StartSection>}
      </div>
    </div>
  );
}

/** Whether this computer and the Home are one set of sign-ins. Asked once, before they've signed in anywhere. */
function ShareQuestion({ newKey, share, isSaving }: ReturnType<typeof useSignInSharing>) {
  const id = useId();
  return (
    <Card as="section" padding="md" className="mt-4" aria-labelledby={id}>
      <h3 id={id} className="text-sm font-medium text-balance text-foreground">{newKey ? 'Share sign-ins with your Home again?' : `Sign in once for ${thisComputer()} and your Home?`}</h3>
      <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{newKey ? 'Your Home has changed since last time. That\'s normal if you restored or moved it. If you didn\'t, keep them separate.' : 'Your agents will be signed in too.'}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant={newKey ? 'secondary' : 'primary'} size="md" disabled={isSaving} onClick={() => share(true)}>Share sign-ins</Button>
        <Button size="md" disabled={isSaving} onClick={() => share(false)}>Keep separate</Button>
      </div>
    </Card>
  );
}

function StartSection({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="pt-4">
      <h3 id={id} className="px-2.5 pb-1 text-sm text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function PageCover({ view: { connection, state, error, open, run }, incognito, back }: { view: BrowserHandle; incognito: boolean; /** To the one they're usually in. */ back?: () => void }) {
  const slow = useLasting(connection === 'connecting' && !state, 400);
  // Long enough to hear that it was deleted instead, and nothing of it was kept.
  const closed = useLasting(connection === 'closed', 300);
  if (connection === 'closed' && !closed) return null;
  if (closed && incognito) return <Cover title="Incognito is closed" detail="Nothing from it was kept." action={<div className="flex flex-wrap justify-center gap-2">
    <Button size="md" onClick={open}>Open a new one</Button>
    {back && <Button variant="primary" size="md" onClick={back}>Back to your browser</Button>}
  </div>} />;
  if (closed) return <Cover title="The browser is closed" detail="Its tabs and sign-ins are kept." action={<Button variant="primary" size="md" onClick={open}>Open it again</Button>} />;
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
