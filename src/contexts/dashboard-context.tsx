'use client';

import { useRailCollapse } from '@/hooks/use-rail-collapse';
import { useViewportTier } from '@/hooks/use-viewport-tier';

import { createContext, useContext, useState, useCallback, useMemo, useRef, type ReactNode, useEffect, useLayoutEffect } from 'react';
import { useSearchParams, usePathname } from '@/lib/navigation';
import { useQuickCaptureOpen, setQuickCaptureOpen, toggleQuickCapture } from '@/lib/client/quick-capture';
import type { Theme, ThemePreference, WorkMode, ActiveView, AnyPanelTab, DocumentRef, HomeTab, PanelId, MobileTab, Task, StreamEvent } from '@/types/dashboard';
import { hot } from '@/lib/_debug/hot-path';
import { DEFAULT_HOME_PANELS, panelForTab } from '@/lib/client/home-panels';
import { boardStep, homeTabFor, isMyList, lastHomeTab, lastMyView, onBoardStep, rememberHomeTab, rememberMyView, useHomeTabs, useMyLists, type MyLists, type MyView } from '@/lib/client/home-tabs';
import {
  HOME_VIEW,
  activeSessionIdOf,
  agentView,
  skillView,
  applyViewToSearchParams,
  executionView,
  homeTabOf,
  homeView,
  sameView,
  documentsView,
  viewFromSearchParams,
  viewKey,
  viewPath,
  mobileTabForView,
} from '@/lib/client/active-view';
import type { AgentTab } from '@/types/dashboard';
import { useDocumentTheme, useThemePreference } from '@/lib/client/theme';
import { WorkContext } from '@/contexts/work-context';
import { useOptionalHomeContext, useHomeStorageScope } from '@/components/home/home-context';
import { homeStorageIdentity } from '@/lib/home/document-scope';
import { readWindowChoice, writeWindowChoice } from '@/lib/client/window-state';
import { teamDashboardView, teamHomePanels } from '@/lib/client/team-dashboard';
import { currentSpaceId, spacePath } from '@/lib/spaces/document';
import { documentTabs } from '@/lib/client/document-tabs';
import { closeTaskBoard, isTaskBoardOpen } from '@/lib/client/task-board';
import { closeCalendarModal, getCalendarModalState } from '@/lib/client/calendar-modal';

interface FocusTask {
  title: string;
  project: string;
  context?: string;
  taskId: string;
}

// ─── Slideout navigation stack ──────────────────────────────────
// Each entry is a discriminated union. New slideout types just add a member.

export type SlideoutEntry =
  | { type: 'areas-list' }
  | { type: 'area'; id: string }
  | { type: 'task'; id: string }
  | { type: 'note'; id: string };

// Controls what the default close gesture (X / back button) does.
// 'back'    — pop one level (navigate to previous slideout)
// 'dismiss' — close everything
export type SlideoutCloseBehavior = 'back' | 'dismiss';

const SLIDEOUT_CLOSE_BEHAVIOR: SlideoutCloseBehavior = 'back';

interface DashboardState {
  /** The theme the page is drawn in. */
  theme: Theme;
  /** This browser's choice: Automatic, Light or Dark. */
  themePreference: ThemePreference;
  activeView: ActiveView;
  /** Home is the three-tab trial (docs/home-tabs.md). Never in a team, or on a phone. */
  homeTabs: boolean;
  /** The Home tab on screen. Null outside Home, and with the trial off. */
  homeTab: HomeTab | null;
  /** What My stuff's panels show. */
  myLists: MyLists;
  /** The one agent Board shows, or null for all of them. Never saved, so Board starts with everything. */
  boardAgentId: string | null;
  /** The execution chat on screen (`activeView.id` in the execution view), else null. */
  activeSessionId: string | null;
  // Execution that the active view's chat belongs to. The workspace tree
  // shows one row per execution (keyed to its primary chat), so when the
  // user is on a *sibling* chat, `activeView` (a chat id) won't match any
  // tree row. This lets the row stay highlighted for any chat of its
  // execution. Set by ExecutionView from the loaded session; null in the
  // command view / non-execution chats.
  activeExecutionId: string | null;
  panelATab: AnyPanelTab;
  panelBTab: AnyPanelTab;
  expandedPanel: PanelId | null;
  /** Which Home panels show the file opened from the other one's chat in front of their own tab. */
  filesInFront: Readonly<Record<PanelId, boolean>>;
  focusedPanel: PanelId;
  isFocusMode: boolean;
  focusTask: FocusTask | null;
  workMode: WorkMode;
  selectedProject: string;
  tasks: Task[];
  streamEvents: StreamEvent[];
  // Derived from slideout stack for convenience — consumers don't need to know about the stack
  openNoteId: string | null;
  openTaskId: string | null;
  openAreaId: string | null;
  areasListOpen: boolean;
  slideoutStack: SlideoutEntry[];
  slideoutCloseBehavior: SlideoutCloseBehavior;
  // Voice chat hotkey trigger — set to a panel ID to tell that panel's ChatContent to start voice
  voiceChatPanelTarget: PanelId | null;
  // Deck navigation — set by chat [[deck:ID]] cards to show a specific deck
  activeDeckId: string | null;
  // Mobile navigation
  mobileTab: MobileTab;
  mobileCreateOpen: boolean;
  // Quick capture modal
  quickCaptureOpen: boolean;
  // Sessions where an agent is running a turn right now. Drives every
  // "working" surface (green pulse, the Working bucket and counts).
  streamingSessionIds: ReadonlySet<string>;
  // Sessions with background work still running after the turn ended (a dev
  // server, a long test). Not working: drawn with its own marker, and sorted
  // by the chat's real state. A session can be in both sets while a turn runs.
  backgroundSessionIds: ReadonlySet<string>;
  // Sessions with at least one pending input (permission prompt /
  // AskUserQuestion blocking the agent). Drives the rail's "Needs
  // Approval" bucket. Sourced from the global SSE stream — `notify()` in
  // pending-input.ts publishes a full snapshot on every change.
  pendingInputSessionIds: ReadonlySet<string>;
  // Left rail visual mode. `true` renders the rail as a skinny icon
  // strip; `false` keeps the full-width labeled view. Persisted across
  // reloads in localStorage.
  railCollapsed: boolean;
  // Execution-view-only override. When in an execution view the rail
  // defaults to skinny regardless of `railCollapsed`; this flag lets
  // the user temporarily open it via the ⌘\ hotkey. Persisted so a
  // page reload doesn't snap it closed mid-task.
  executionRailOpen: boolean;
  // Apps has its own temporary rail state. Every visit starts collapsed.
  appsRailOpen: boolean;
  // Most recently viewed execution session id. Updated every time
  // setActiveView is called with a session id; persisted to
  // localStorage so ⌘E from the dashboard can re-open the last
  // execution after a reload. Null until the user has opened one.
  lastExecutionId: string | null;
}

interface DashboardActions {
  setThemePreference: (preference: ThemePreference) => void;
  setActiveView: (view: ActiveView, opts?: { replace?: boolean }) => void;
  /** Open an execution chat (the execution view). */
  openExecution: (sessionId: string) => void;
  /** Open an agent's view, optionally on a tools tab. */
  openAgent: (workspaceId: string, tab?: AgentTab) => void;
  /** Open a skill's builder by ref. `replace` swaps the history entry (a rename or move). */
  openSkill: (ref: string, opts?: { replace?: boolean }) => void;
  /** Back to Home (the deck and chat panels). */
  goHome: () => void;
  /** Go to one of Home's tabs (the three-tab trial). */
  openHomeTab: (tab: HomeTab) => void;
  /** Show a chat over Home's Board, or put it away. */
  showBoardChat: (chatId: string | null) => void;
  /** Show My stuff as lists side by side, or as the editor. */
  openMyView: (view: MyView) => void;
  setBoardAgentId: (id: string | null) => void;
  setActiveExecutionId: (id: string | null) => void;
  setPanelTab: (panel: PanelId, tab: AnyPanelTab) => void;
  setExpandedPanel: (panel: PanelId | null) => void;
  /** Bring a home tab on screen without covering the chat. A tab already showing only comes forward over a file. */
  showPanelTab: (tab: AnyPanelTab) => void;
  /** Bring the file beside the chat forward in `panel`, or put it behind the panel's own tab. */
  setFileInFront: (panel: PanelId, inFront: boolean) => void;
  setFocusedPanel: (panel: PanelId) => void;
  resetLayout: () => void;
  // PanelLayout registers an imperative reset (e.g. setLayout([50, 50])) so
  // resetLayout can snap the divider back without owning panel-group state.
  registerPanelLayoutReset: (fn: (() => void) | null) => void;
  setIsFocusMode: (focus: boolean) => void;
  enterFocusMode: (task: FocusTask) => void;
  exitFocusMode: () => void;
  toggleFocusMode: () => void;
  setWorkMode: (mode: WorkMode) => void;
  setSelectedProject: (project: string) => void;
  // Open a note or task from where you are: a tab on the Notes & tasks page,
  // a slide-over everywhere else.
  openNote: (noteId: string) => void;
  openTask: (taskId: string) => void;
  /** Open it on the Notes & tasks page, as a tab. */
  openDocument: (doc: DocumentRef) => void;
  /** The Notes & tasks page, on the tab you left. */
  openDocuments: () => void;
  openArea: (areaId: string) => void;
  openAreasList: () => void;
  // Stack navigation
  pushSlideout: (entry: SlideoutEntry) => void;
  popSlideout: () => void;
  closeAllSlideouts: () => void;
  // Legacy close aliases — these call popSlideout or closeAll based on behavior setting
  closeNote: () => void;
  closeTask: () => void;
  closeArea: () => void;
  // Voice chat hotkey
  triggerVoiceChat: () => void;
  clearVoiceChatTrigger: () => void;
  // Deck navigation
  openDeck: (deckId: string) => void;
  clearActiveDeckId: () => void;
  // Mobile navigation
  setMobileTab: (tab: MobileTab) => void;
  setMobileCreateOpen: (open: boolean) => void;
  // Quick capture
  setQuickCaptureOpen: (open: boolean) => void;
  toggleQuickCapture: () => void;
  // Streaming session tracking — called by the executor pipe for the
  // viewed session as a fast-path; the rail GET snapshot (synced via
  // `useRailContextHydrate`) covers all other sessions.
  setSessionStreaming: (sessionId: string, isStreaming: boolean) => void;
  /** Replace the full streaming set in one call — used by the rail
   *  hydrate hook on each poll. */
  setStreamingSessions: (sessionIds: string[]) => void;
  /** Replace the full background-work set from the rail snapshot. */
  setBackgroundSessions: (sessionIds: string[]) => void;
  /** Replace the full pending-input set in one call — same usage. */
  setPendingInputSessions: (sessionIds: string[]) => void;
  /** Flip the rail between full and skinny renderings. */
  toggleRailCollapsed: () => void;
  setRailCollapsed: (collapsed: boolean) => void;
  toggleExecutionRailOpen: () => void;
  setExecutionRailOpen: (open: boolean) => void;
  toggleAppsRailOpen: () => void;
}

type DashboardContextType = DashboardState & DashboardActions;

const DashboardContext = createContext<DashboardContextType | null>(null);

const MOCK_TASKS: Task[] = [
  { id: 1, text: "Review Atlas onboarding component", project: "Atlas", due: "Today", status: "ready", color: "bg-orange-500" },
  { id: 2, text: "Review Beacon pricing analysis", project: "Beacon", due: "Today", status: "waiting", color: "bg-blue-400" },
  { id: 3, text: "Spark learning loop wireframes", project: "Spark", due: "Tomorrow", status: "todo", color: "bg-amber-500" },
  { id: 4, text: "Bloom: pediatric sleep data sources", project: "Bloom", due: "Friday", status: "todo", color: "bg-emerald-500" },
  { id: 5, text: "Personal: March investor update", project: "Personal", due: "Mar 22", status: "todo", color: "bg-zinc-500" },
  { id: 6, text: "Eon contact sync bug", project: "Eon", due: null, status: "todo", color: "bg-pink-500" },
  { id: 7, text: "Ri: plan v2 knowledge graph schema", project: "Ri", due: "Next Week", status: "todo", color: "bg-muted-foreground" },
];

const MOCK_STREAM_EVENTS: StreamEvent[] = [
  { text: "Decided: Weaviate for Ri vector layer", time: "9:04 am", color: "bg-muted-foreground" },
  { text: "Beacon agent: competitor price change flagged", time: "8:52 am", color: "bg-blue-400" },
  { text: "Rationale queued to Slack via Ri", time: "8:10 am", color: "bg-zinc-500" },
];

// Chat (the coordinator) on the left, the deck on the right.
const DEFAULT_PANEL_A_TAB: AnyPanelTab = DEFAULT_HOME_PANELS.a;
/** Where a Home tab opens: My stuff on the view, and the note, you left. */
const asLeft = (tab: HomeTab): ActiveView => (tab === 'mine' && lastMyView() === 'editor' ? documentsView(documentTabs().last ?? undefined) : homeView(tab));
const NO_FILES_IN_FRONT: Readonly<Record<PanelId, boolean>> = { a: false, b: false };
const DEFAULT_PANEL_B_TAB: AnyPanelTab = DEFAULT_HOME_PANELS.b;

export function DashboardProvider({ children }: { children: ReactNode }) {
  const team = useOptionalHomeContext()?.home.kind === 'team';
  const storageScope = useHomeStorageScope();
  const storageKey = (key: string) => homeStorageIdentity(key, storageScope);
  const lastExecutionKey = storageKey('ri.execution.lastId');
  const executionRailKey = storageKey('ri.rail.execution.open');
  const { on: homeTabsOn } = useHomeTabs();
  // A phone keeps the tabs it has, whatever this browser chose.
  const tier = useViewportTier();
  const homeTabs = homeTabsOn && !team && tier !== 'phone';
  const theme = useDocumentTheme();
  const { preference: themePreference, setPreference: setThemePreference } = useThemePreference();
  // ─── Active view (URL-canonical, local-mirror for snappy swaps) ──
  // Which primary surface fills the main area: Home (the deck and chat
  // panels), an agent's view, or an execution (see `ActiveView`).
  //
  // The URL (`?session=`, `?agent=&tab=`) stays the canonical owner: it drives SSR (the home
  // route is force-dynamic, so a `/?session=` link paints the right surface
  // on the first frame), deep links, and Back/Forward. But we *render* from a
  // local mirror seeded from the URL, because Next dispatches the
  // pushState→useSearchParams update as a concurrent (non-urgent) transition
  // — driving the view straight off `useSearchParams()` makes an in-app open
  // feel laggy. Updating local state in `setActiveView` is an urgent render,
  // so the surface swaps this frame; the URL write rides alongside.
  //
  // Not a second source of truth: the mirror only ever reconciles *to* the
  // URL (effect below) — Back/Forward, deep links, and external <Link>s flow
  // URL→mirror; in-app nav writes both together. They can't durably diverge.
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const urlView: ActiveView = team ? teamDashboardView(searchParams) : viewFromSearchParams(searchParams, pathname);
  const urlViewKey = viewKey(urlView);
  const [activeView, setActiveViewLocal] = useState<ActiveView>(urlView);
  useEffect(() => {
    // Reconcile when the URL changes from outside (Back/Forward, deep link,
    // a <Link> elsewhere). No-op right after our own setActiveView, since the
    // mirror already holds this value.
    const params = new URLSearchParams(window.location.search);
    const next = team ? teamDashboardView(params) : viewFromSearchParams(params, window.location.pathname);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reconcile URL or device-local storage after hydration without changing the server render.
    setActiveViewLocal((prev) => (sameView(prev, next) ? prev : next));
  }, [urlViewKey, team]);
  const activeSessionId = activeSessionIdOf(activeView);
  const homeTab = homeTabs ? homeTabOf(activeView) : null;
  const myLists = useMyLists();
  const { show: showMyList, reset: resetMyLists } = myLists;
  const [boardAgentId, setBoardAgentId] = useState<string | null>(null);
  const [activeExecutionId, setActiveExecutionId] = useState<string | null>(null);
  const [panelATab, setPanelATab] = useState<AnyPanelTab>(() => team ? teamHomePanels(searchParams).a : DEFAULT_PANEL_A_TAB);
  const [panelBTab, setPanelBTab] = useState<AnyPanelTab>(() => team ? teamHomePanels(searchParams).b : DEFAULT_PANEL_B_TAB);
  // Which panel fills the page, for the Home tab it was asked on. The others keep both of theirs.
  const [expanded, setExpanded] = useState<{ tab: HomeTab | null; panel: PanelId | null }>({ tab: null, panel: null });
  const expandedPanel = expanded.tab === homeTab ? expanded.panel : null;
  const setExpandedPanel = useCallback((panel: PanelId | null) => setExpanded({ tab: homeTab, panel }), [homeTab]);
  const [filesInFront, setFilesInFront] = useState<Readonly<Record<PanelId, boolean>>>(NO_FILES_IN_FRONT);
  const setFileInFront = useCallback((panel: PanelId, inFront: boolean) => {
    setFilesInFront(current => (current[panel] === inFront ? current : { ...current, [panel]: inFront }));
    if (inFront) setExpandedPanel(null);
  }, [setExpandedPanel]);
  const [focusedPanel, setFocusedPanel] = useState<PanelId>('a');
  const panelLayoutResetRef = useRef<(() => void) | null>(null);
  const registerPanelLayoutReset = useCallback((fn: (() => void) | null) => {
    panelLayoutResetRef.current = fn;
  }, []);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [focusTask, setFocusTask] = useState<FocusTask | null>(null);
  const [workMode, setWorkMode] = useState<WorkMode>(null);
  const [selectedProject, setSelectedProject] = useState('All Projects');
  // ─── Voice chat hotkey trigger ──────────────────────────────
  const [voiceChatPanelTarget, setVoiceChatPanelTarget] = useState<PanelId | null>(null);
  // ─── Deck navigation ──────────────────────────────────────
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  // ─── Mobile navigation ──────────────────────────────────────
  // On a phone an execution or an agent lives under the Agents tab, so the
  // tab follows the view: a deep link, Back/Forward, or a chip in the main
  // chat that opens one shows it, rather than leaving it behind another tab.
  // Synced during render (React's pattern for state that follows a value).
  const [mobileTab, setMobileTab] = useState<MobileTab>(() => mobileTabForView(urlView) ?? (team ? (searchParams.get('view') === 'notes' ? 'notes' : searchParams.get('view') === 'chat' ? 'chat' : 'tasks') : 'chat'));
  const activeViewKey = viewKey(activeView);
  const [tabFollowsView, setTabFollowsView] = useState(activeViewKey);
  if (tabFollowsView !== activeViewKey) {
    setTabFollowsView(activeViewKey);
    const tab = mobileTabForView(activeView);
    if (tab) setMobileTab(tab);
  }
  const teamDestination = team && activeView.kind === 'home' ? searchParams.get('view') ?? 'board' : null;
  useEffect(() => {
    if (teamDestination === null) return;
    const tab = teamDestination === 'notes' ? 'notes' : teamDestination === 'chat' ? 'chat' : teamDestination === 'agents' ? 'agents' : 'tasks';
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Legacy Team destinations and browser history restore the shared panel and phone tab.
    setPanelATab(teamDestination === 'notes' ? 'notes' : 'tasks');
    setPanelBTab('chat');
    setMobileTab(tab);
    setExpandedPanel(null);
  }, [teamDestination, setExpandedPanel]);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  // ─── Quick capture ────────────────────────────────────────
  const quickCaptureOpen = useQuickCaptureOpen();

  // ─── Foreground and background agent activity ─────────────
  const [directStreamingSessionIds, setDirectStreamingSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [railStreamingSessionIds, setRailStreamingSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [backgroundSessionIds, setBackgroundSessionIds] = useState<Set<string>>(() => new Set());
  // "Working" means an agent is running a turn right now, or will report back
  // by itself: a subagent it started is still running and it didn't say it
  // needs you (lib/sessions/continuing.ts). A chat whose turn is over but that
  // left a command running (a dev server, a long test) is in
  // `backgroundSessionIds` and is NOT working: those mean very different
  // things to the person reading the rail, so they are drawn differently (see
  // components/workspaces/activity-style.ts) and sorted by their real state
  // (unread, or waiting on you).
  const streamingSessionIds = useMemo(() => {
    if (directStreamingSessionIds.size === 0) return railStreamingSessionIds;
    return new Set([...railStreamingSessionIds, ...directStreamingSessionIds]);
  }, [directStreamingSessionIds, railStreamingSessionIds]);
  const setSessionStreaming = useCallback((sessionId: string, isStreaming: boolean) => {
    setDirectStreamingSessionIds((prev) => {
      const has = prev.has(sessionId);
      if (isStreaming === has) return prev;
      const next = new Set(prev);
      if (isStreaming) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);
  const setStreamingSessions = useCallback((sessionIds: string[]) => {
    hot('call setStreamingSessions');
    setRailStreamingSessionIds((prev) => {
      if (sessionIds.length === prev.size && sessionIds.every((id) => prev.has(id))) {
        return prev;
      }
      hot('change setStreamingSessions (set replaced)');
      return new Set(sessionIds);
    });
  }, []);
  const setBackgroundSessions = useCallback((sessionIds: string[]) => {
    setBackgroundSessionIds((prev) => {
      if (sessionIds.length === prev.size && sessionIds.every((id) => prev.has(id))) {
        return prev;
      }
      return new Set(sessionIds);
    });
  }, []);

  // ─── Pending-input sessions ─────────────────────────────
  const [pendingInputSessionIds, setPendingInputSessionIds] = useState<Set<string>>(() => new Set());
  const setPendingInputSessions = useCallback((sessionIds: string[]) => {
    hot('call setPendingInputSessions');
    setPendingInputSessionIds((prev) => {
      if (sessionIds.length === prev.size && sessionIds.every((id) => prev.has(id))) {
        return prev;
      }
      hot('change setPendingInputSessions (set replaced)');
      return new Set(sessionIds);
    });
  }, []);

  // ─── Rail collapsed mode ────────────────────────────────
  // SSR-safe: start expanded, then hydrate from localStorage so the
  // first client paint matches the persisted choice.
  const { collapsed: railCollapsed, set: setRailCollapsed, toggle: toggleRailCollapsed } = useRailCollapse();

  // A local override leaves the persisted Home and execution choices intact.
  // Reset during navigation, including Back/Forward, before the next paint.
  const appsActive = activeView.kind === 'apps';
  const [appsRail, setAppsRail] = useState({ active: appsActive, open: false });
  if (appsRail.active !== appsActive) setAppsRail({ active: appsActive, open: false });
  const appsRailOpen = appsActive && appsRail.active && appsRail.open;
  const toggleAppsRailOpen = useCallback(() => setAppsRail(previous => ({ ...previous, open: !previous.open })), []);

  // ─── Last viewed execution id ───────────────────────────
  // Recorded on every setActiveView(sessionId) so ⌘E from the
  // dashboard can re-open the most recently visited execution.
  // Persisted to survive reload.
  const [lastExecutionId, setLastExecutionIdState] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stored = window.localStorage.getItem(lastExecutionKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reconcile URL or device-local storage after hydration without changing the server render.
    setLastExecutionIdState(stored);
  }, [lastExecutionKey]);
  // Record the last-viewed execution whenever the URL points at one.
  // Purely downstream of `activeView` (the URL) — never read to decide the
  // current view, only consulted by ⌘E "reopen last" when no `?session=` is
  // present. Persisted so it survives reload. Runs after the hydrate effect
  // above, so on a `/?session=x` deep link this freshest value wins.
  useEffect(() => {
    if (!activeSessionId || typeof window === 'undefined') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reconcile URL or device-local storage after hydration without changing the server render.
    setLastExecutionIdState(activeSessionId);
    window.localStorage.setItem(lastExecutionKey, activeSessionId);
  }, [activeSessionId, lastExecutionKey]);

  // ─── Execution-view rail open ───────────────────────────
  // Per-execution-view override: when on an execution surface the rail
  // defaults to skinny, but this lets ⌘\ open it back up. Kept per
  // window, separately from `railCollapsed`, so that choice is untouched.
  const [executionRailOpen, setExecutionRailOpenState] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reconcile URL or device-local storage after hydration without changing the server render.
    setExecutionRailOpenState(readWindowChoice(executionRailKey) === '1');
  }, [executionRailKey]);
  const setExecutionRailOpen = useCallback((next: boolean) => {
    setExecutionRailOpenState(next);
    writeWindowChoice(executionRailKey, next ? '1' : '0');
  }, [executionRailKey]);
  const toggleExecutionRailOpen = useCallback(() => {
    setExecutionRailOpenState((prev) => {
      const next = !prev;
      writeWindowChoice(executionRailKey, next ? '1' : '0');
      return next;
    });
  }, [executionRailKey]);

  // ─── Slideout stack ──────────────────────────────────────────
  const [slideoutStack, setSlideoutStack] = useState<SlideoutEntry[]>(() => {
    if (!team) return [];
    const task = searchParams.get('task'); const note = searchParams.get('note');
    return task ? [{ type: 'task', id: task }] : note ? [{ type: 'note', id: note }] : [];
  });
  const teamDetail = team ? JSON.stringify([searchParams.get('task'), searchParams.get('note')]) : null;
  useEffect(() => {
    if (!teamDetail) return;
    const [task, note] = JSON.parse(teamDetail) as [string | null, string | null];
    // eslint-disable-next-line react-hooks/set-state-in-effect -- URL navigation owns Team deep links and Back/Forward.
    setSlideoutStack(previous => {
      const top = previous.at(-1);
      if (task && top?.type === 'task' && top.id === task || note && top?.type === 'note' && top.id === note) return previous;
      return task ? [{ type: 'task', id: task }] : note ? [{ type: 'note', id: note }] : [];
    });
  }, [teamDetail]);
  const writeTeamDetail = useCallback((entry?: SlideoutEntry) => {
    if (!team) return;
    const params = new URLSearchParams(window.location.search);
    params.delete('task'); params.delete('note'); params.delete('full');
    if (entry?.type === 'task' || entry?.type === 'note') params.set(entry.type, entry.id);
    window.history.replaceState(null, '', `${window.location.pathname}${params.size ? '?' + params : ''}`);
  }, [team]);

  const pushSlideout = useCallback((entry: SlideoutEntry) => {
    setSlideoutStack(prev => [...prev, entry]);
    writeTeamDetail(entry);
  }, [writeTeamDetail]);

  const popSlideout = useCallback(() => {
    setSlideoutStack(prev => prev.slice(0, -1));
    writeTeamDetail(slideoutStack.at(-2));
  }, [writeTeamDetail, slideoutStack]);

  const closeAllSlideouts = useCallback(() => {
    setSlideoutStack([]);
    writeTeamDetail();
  }, [writeTeamDetail]);

  // Default close = back or dismiss, based on config
  const defaultClose = SLIDEOUT_CLOSE_BEHAVIOR === 'back' ? popSlideout : closeAllSlideouts;

  const openArea = useCallback((areaId: string) => pushSlideout({ type: 'area', id: areaId }), [pushSlideout]);
  const openAreasList = useCallback(() => pushSlideout({ type: 'areas-list' }), [pushSlideout]);

  // Legacy close aliases
  const closeNote = defaultClose;
  const closeTask = defaultClose;
  const closeArea = defaultClose;

  // Derive individual IDs from top of stack for backward compat
  const topSlideout = slideoutStack[slideoutStack.length - 1] ?? null;
  const openNoteId = topSlideout?.type === 'note' ? topSlideout.id : null;
  const openTaskId = topSlideout?.type === 'task' ? topSlideout.id : null;
  const openAreaId = topSlideout?.type === 'area' ? topSlideout.id : null;
  const areasListOpen = topSlideout?.type === 'areas-list';

  const enterFocusMode = useCallback((task: FocusTask) => {
    setFocusTask(task);
    setIsFocusMode(true);
  }, []);

  const exitFocusMode = useCallback(() => {
    setIsFocusMode(false);
    setFocusTask(null);
  }, []);

  const toggleFocusMode = useCallback(() => {
    setIsFocusMode(prev => !prev);
  }, []);

  // Navigate: swap the surface this frame (urgent local update), then write
  // the URL. `window.history.pushState` integrates with Next's router and
  // creates a real history entry, so Back/Forward move between executions;
  // the urgent mirror update keeps the swap snappy instead of waiting on the
  // router transition. Other query params are preserved so future surfaces
  // (?task=, ?note=) can compose. Switching tabs within one agent replaces
  // the history entry rather than pushing one, so Back leaves the agent
  // instead of stepping through every tab visited. A chat over Home's Board is
  // one step (`boardStep`): opening it adds an entry, going from chat to
  // chat stays in it, and closing the chat goes back over it, so Back does what
  // Close does and no entry is left behind.
  // `activeExecutionId` is intentionally NOT touched here — ExecutionView
  // owns it (set from the loaded session, cleared on unmount), which keeps
  // click-nav and Back/Forward symmetric (the latter never calls this).
  const goingBack = useRef(false);
  const setActiveView = useCallback(function go(view: ActiveView, opts: { replace?: boolean } = {}) {
    setActiveViewLocal(view);
    if (typeof window === 'undefined') return;
    // The address is still the one being left. Written there, this would be gone a moment later.
    if (goingBack.current) { window.addEventListener('popstate', () => go(view, opts), { once: true }); return; }
    const params = new URLSearchParams(window.location.search);
    const current = team ? teamDashboardView(params) : viewFromSearchParams(params, window.location.pathname);
    if (team) { params.delete('view'); params.delete('agentTab'); params.delete('panel'); params.delete('settings'); }
    const onBoard = current.kind === 'home' && view.kind === 'home' && current.tab === 'board' && view.tab === 'board';
    const opensChat = onBoard && !current.chat && !!view.chat;
    const inStep = onBoard && onBoardStep();
    if (inStep && current.chat && !view.chat) {
      goingBack.current = true;
      window.addEventListener('popstate', () => { goingBack.current = false; }, { once: true });
      window.history.back();
      return;
    }
    const tabOnly = (current.kind === 'agent' && view.kind === 'agent' && current.id === view.id)
      || (current.kind === 'home' && view.kind === 'home' && !!view.tab && current.tab === view.tab && !opensChat);
    const qs = applyViewToSearchParams(params, view, current).toString();
    const space = currentSpaceId();
    const targetPath = space ? spacePath(space) : viewPath(view);
    const url = qs ? `${targetPath}?${qs}` : targetPath;
    const state = boardStep(opensChat || inStep);
    if (tabOnly || opts.replace) window.history.replaceState(state, '', url);
    else window.history.pushState(state, '', url);
  }, [team]);

  // ─── Home's tabs (docs/home-tabs.md) ─────────────────────
  // Ri opens on the tab you were last on, unless its address names a place, and
  // closing a chat goes back to it.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!tier || opened.current) return;
    opened.current = true;
    if (homeTabs && activeView.kind === 'home' && !activeView.tab) setActiveView(asLeft(lastHomeTab()), { replace: true });
  }, [tier, homeTabs, activeView, setActiveView]);
  const onEditor = activeView.kind === 'documents';
  useEffect(() => {
    if (!homeTab) return;
    rememberHomeTab(homeTab);
    if (homeTab === 'mine') rememberMyView(onEditor ? 'editor' : 'lists');
  }, [homeTab, onEditor]);
  // Set until the click that went Home is over: what it shows there takes that history entry, not one more.
  const arriving = useRef(false);
  const goHome = useCallback(() => {
    if (!homeTabs) { setActiveView(HOME_VIEW); return; }
    setActiveView(asLeft(lastHomeTab()));
    arriving.current = true;
    queueMicrotask(() => { arriving.current = false; });
  }, [homeTabs, setActiveView]);
  /** The tab's own panels or board, where something asked for is about to show. For My stuff, its lists. */
  const showHomeTab = useCallback((tab: HomeTab) => {
    const here = viewFromSearchParams(new URLSearchParams(window.location.search), window.location.pathname);
    if (here.kind === 'home' && homeTabOf(here) === tab) return;
    setActiveView(homeView(tab), { replace: arriving.current });
  }, [setActiveView]);
  const openHomeTab = useCallback((tab: HomeTab) => setActiveView(asLeft(tab)), [setActiveView]);
  const showBoardChat = useCallback((chatId: string | null) => setActiveView(homeView('board', chatId)), [setActiveView]);

  // Picking a tab in a panel brings that tab forward, over a file it showed.
  const setPanelTab = useCallback((panel: PanelId, tab: AnyPanelTab) => {
    if (panel === 'a') setPanelATab(tab);
    else setPanelBTab(tab);
    setFileInFront(panel, false);
  }, [setFileInFront]);

  // Bring a tab on screen without covering the chat (see panelForTab). A
  // tab already showing under a file comes forward.
  const showPanelTab = useCallback((tab: AnyPanelTab) => {
    setExpandedPanel(null);
    if (homeTabs) {
      showHomeTab(homeTabFor(tab));
      if (isMyList(tab)) { showMyList(tab); return; }
      // A tablet has the one panel, so that's where it shows.
      if (tier === 'tablet') { setPanelTab('a', tab); return; }
    }
    const panel = panelForTab({ a: panelATab, b: panelBTab }, tab) ?? (panelATab === tab ? 'a' : 'b');
    if (panel === 'a') setPanelATab(tab);
    else setPanelBTab(tab);
    setFileInFront(panel, false);
    if (team && (tab === 'chat' || tab === 'tasks' || tab === 'notes')) {
      setActiveViewLocal(HOME_VIEW);
      setMobileTab(tab);
      const params = applyViewToSearchParams(new URLSearchParams(window.location.search), HOME_VIEW);
      params.delete('agentTab');
      params.set('view', tab === 'tasks' ? 'board' : tab);
      window.history.pushState(null, '', `${window.location.pathname}?${params}`);
    }
  }, [panelATab, panelBTab, setExpandedPanel, setFileInFront, setPanelTab, team, tier, homeTabs, showHomeTab, showMyList]);

  // The two panels on screen: My stuff's, or the chat and the deck.
  const resetLayout = useCallback(() => {
    if (homeTab === 'mine') resetMyLists();
    else {
      setPanelATab(team ? 'tasks' : DEFAULT_PANEL_A_TAB);
      setPanelBTab(team ? 'chat' : DEFAULT_PANEL_B_TAB);
      setFilesInFront(NO_FILES_IN_FRONT);
    }
    setExpandedPanel(null);
    panelLayoutResetRef.current?.();
    setFocusedPanel('a');
  }, [team, homeTab, resetMyLists, setExpandedPanel]);

  const triggerVoiceChat = useCallback(() => {
    if (homeTab) showHomeTab('coordinator');
    const aHasChat = panelATab === 'chat';
    const bHasChat = panelBTab === 'chat';

    let target: PanelId;
    if (aHasChat && !bHasChat) {
      target = 'a';
    } else if (bHasChat && !aHasChat) {
      target = 'b';
    } else if (aHasChat && bHasChat) {
      target = focusedPanel;
    } else {
      // Neither has chat: bring it back on the left, where it lives.
      target = 'a';
      setPanelATab('chat');
      setFileInFront('a', false);
    }

    setVoiceChatPanelTarget(target);
  }, [panelATab, panelBTab, focusedPanel, setFileInFront, homeTab, showHomeTab]);

  const clearVoiceChatTrigger = useCallback(() => {
    setVoiceChatPanelTarget(null);
  }, []);

  const openDeck = useCallback((deckId: string) => {
    setActiveDeckId(deckId);
    setMobileTab('deck');
    // A panel already showing the deck keeps it. Otherwise the deck takes a
    // panel that isn't the chat.
    showPanelTab('deck');
  }, [showPanelTab]);

  const clearActiveDeckId = useCallback(() => {
    setActiveDeckId(null);
  }, []);

  // A chat opened from a note or task, or from a toast over one, takes its place on screen.
  const openExecution = useCallback((sessionId: string) => {
    closeAllSlideouts();
    setActiveView(executionView(sessionId));
  }, [closeAllSlideouts, setActiveView]);
  const openAgent = useCallback(
    (workspaceId: string, tab?: AgentTab) => setActiveView(agentView(workspaceId, tab)),
    [setActiveView],
  );
  const openSkill = useCallback(
    (ref: string, opts?: { replace?: boolean }) => setActiveView(skillView(ref), opts),
    [setActiveView],
  );
  // Going to the page leaves whatever was open over the view behind it.
  const showDocuments = useCallback((doc?: DocumentRef) => {
    closeAllSlideouts();
    closeTaskBoard();
    closeCalendarModal();
    setActiveView(documentsView(doc));
  }, [closeAllSlideouts, setActiveView]);
  const openDocument = useCallback((doc: DocumentRef) => showDocuments(doc), [showDocuments]);
  const openDocuments = useCallback(() => showDocuments(documentTabs().last ?? undefined), [showDocuments]);
  const openMyView = useCallback((view: MyView) => {
    if (view === 'editor') openDocuments();
    else setActiveView(homeView('mine'));
  }, [openDocuments, setActiveView]);
  // On the page a link, a search result or a deck item opens as a tab like
  // everything else there. Over it (the Board, the calendar, another
  // slide-over) it slides over that, as it does anywhere.
  const onDocuments = activeView.kind === 'documents' && slideoutStack.length === 0;
  const openFromHere = useCallback((doc: DocumentRef) => {
    if (onDocuments && !isTaskBoardOpen() && !getCalendarModalState().open) setActiveView(documentsView(doc));
    else pushSlideout(doc);
  }, [onDocuments, pushSlideout, setActiveView]);
  const openNote = useCallback((id: string) => openFromHere({ type: 'note', id }), [openFromHere]);
  const openTask = useCallback((id: string) => openFromHere({ type: 'task', id }), [openFromHere]);
  const workNavigation = useMemo(() => ({
    openExecution,
    openLinkedChat: (id: string, eventId?: string) => {
      closeAllSlideouts();
      setActiveView(executionView(id, eventId, true));
    },
    openAgent, openTask, openNote, goHome,
    openCurrentChat: (id: string | null) => {
      closeAllSlideouts();
      if (id) openAgent(id);
      else {
        goHome();
        showPanelTab('chat');
        setMobileTab('chat');
      }
    },
  }), [openExecution, closeAllSlideouts, setActiveView, openAgent, openTask, openNote, goHome, showPanelTab]);
  const workActivity = useMemo(() => ({ activeSessionId, activeExecutionId, streamingSessionIds, backgroundSessionIds, pendingInputSessionIds, setActiveExecutionId, setSessionStreaming }), [activeSessionId, activeExecutionId, streamingSessionIds, backgroundSessionIds, pendingInputSessionIds, setActiveExecutionId, setSessionStreaming]);

  return (
    <DashboardContext.Provider value={{
      theme,
      themePreference,
      activeView,
      homeTabs,
      homeTab,
      myLists,
      boardAgentId,
      activeSessionId,
      activeExecutionId,
      panelATab,
      panelBTab,
      expandedPanel,
      setExpandedPanel,
      filesInFront,
      focusedPanel,
      isFocusMode,
      focusTask,
      workMode,
      selectedProject,
      tasks: MOCK_TASKS,
      streamEvents: MOCK_STREAM_EVENTS,
      setThemePreference,
      setActiveView,
      openExecution,
      openAgent,
      openSkill,
      goHome,
      openHomeTab,
      showBoardChat,
      openMyView,
      setBoardAgentId,
      setActiveExecutionId,
      setPanelTab,
      showPanelTab,
      setFileInFront,
      setFocusedPanel,
      resetLayout,
      registerPanelLayoutReset,
      setIsFocusMode,
      enterFocusMode,
      exitFocusMode,
      toggleFocusMode,
      setWorkMode,
      setSelectedProject,
      openNoteId,
      openNote,
      closeNote,
      openTaskId,
      openTask,
      closeTask,
      openDocument,
      openDocuments,
      openAreaId,
      openArea,
      closeArea,
      areasListOpen,
      openAreasList,
      slideoutStack,
      slideoutCloseBehavior: SLIDEOUT_CLOSE_BEHAVIOR,
      pushSlideout,
      popSlideout,
      closeAllSlideouts,
      voiceChatPanelTarget,
      triggerVoiceChat,
      clearVoiceChatTrigger,
      activeDeckId,
      openDeck,
      clearActiveDeckId,
      mobileTab,
      setMobileTab,
      mobileCreateOpen,
      setMobileCreateOpen,
      quickCaptureOpen,
      setQuickCaptureOpen,
      toggleQuickCapture,
      streamingSessionIds,
      backgroundSessionIds,
      setSessionStreaming,
      setStreamingSessions,
      setBackgroundSessions,
      pendingInputSessionIds,
      setPendingInputSessions,
      railCollapsed,
      toggleRailCollapsed,
      setRailCollapsed,
      executionRailOpen,
      toggleExecutionRailOpen,
      setExecutionRailOpen,
      appsRailOpen,
      toggleAppsRailOpen,
      lastExecutionId,
    }}>
      <WorkContext navigation={workNavigation} activity={workActivity}>{children}</WorkContext>
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboard must be used within a DashboardProvider');
  }
  return context;
}

/**
 * Non-throwing variant for components that render both inside the dashboard
 * and on standalone routes (e.g. entity chips in the `/task/[id]` and
 * `/note/[id]` slideout chats, which are NOT wrapped in DashboardProvider).
 * Returns `null` when there's no provider so callers can degrade gracefully
 * (typically by navigating via the router instead of opening a slideout).
 */
export function useOptionalDashboard() {
  return useContext(DashboardContext);
}
