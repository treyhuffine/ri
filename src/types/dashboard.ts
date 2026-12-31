import type { SharedTaskSource } from '@/db/types';

export type Theme = 'dark' | 'light';
/** A browser's theme choice. `system` (Automatic) follows the device's light or dark setting. */
export type ThemePreference = 'system' | Theme;
export type WorkMode = 'light' | 'deep' | null;
/** Tabs in the agent view's tools panel (docs/agents-view-spec.md Phase 7). The terminal is a drawer, not a tab (§10). */
export type AgentTab = 'overview' | 'started' | 'files' | 'preview' | 'browser' | 'review' | 'setup';
export const AGENT_TABS: readonly AgentTab[] = ['overview', 'started', 'files', 'preview', 'browser', 'review', 'setup'];

/** Home's tabs, with the three-tab trial on (docs/home-tabs.md). */
export type HomeTab = 'coordinator' | 'board' | 'mine';

/**
 * What fills the main area: Home (the deck and chat panels, or one of its
 * three tabs, where Board can have a chat open over it), an agent's
 * view (a workspace, with an optional tools tab and a chat open beside its
 * main chat), an execution, a skill's builder (docs/skills.md), or the Notes &
 * tasks page with its tabs (docs/multi-window.md). The URL carries it:
 * nothing for Home, `?home=<tab>&chat=<chatId>` for its other tabs,
 * `?agent=<workspaceId>&tab=<tab>&chat=<chatId>`, `?session=<chatSessionId>`,
 * `?skill=<ref>`, and for the page the path of the note or task showing,
 * `/note/<id>` or `/task/<id>`, or `/notes` with none. A `message` names one
 * message in the chat on screen. Helpers live in `src/lib/client/active-view.ts`.
 */
export type ActiveView =
  | { kind: 'apps'; route: string; query?: Record<string, string> }
  | { kind: 'home'; tab?: Exclude<HomeTab, 'coordinator'>; chat?: string }
  | { kind: 'agent'; id: string; tab?: AgentTab; chat?: string; message?: string }
  | { kind: 'execution'; id: string; eventId?: string; history?: boolean }
  | { kind: 'skill'; ref: string }
  | { kind: 'documents'; doc?: DocumentRef };

/** A note or task that opens as a document, in the slide-over or as a tab on the Notes & tasks page. */
export interface DocumentRef { type: 'note' | 'task'; id: string }

export type PanelTab = 'deck' | 'chat' | 'tasks' | 'stream' | 'notes';
export type MorePanelTab = 'areas' | 'people' | 'terminal' | 'browser' | 'review';
export type AnyPanelTab = PanelTab | MorePanelTab;
export type PanelId = 'a' | 'b';

/** Mobile bottom tab bar navigation */
export type MobileTab = 'chat' | 'agents' | 'create' | 'deck' | 'more' | 'review' | 'tasks' | 'notes';

export interface Task {
  id: number;
  text: string;
  project: string;
  due: string | null;
  status: 'ready' | 'waiting' | 'todo' | 'done';
  color: string;
}

export interface StreamEvent {
  text: string;
  time: string;
  color: string;
}

// ─── Deck & Check-in Types ────────────────────────────────────

export type CheckInStatus = 'needs_check_in' | 'checked_in' | 'needs_refresh';
export type CheckInBeat = 'intake' | 'triage' | 'deck';

export interface ContextChip {
  id: string;
  label: string;
  selected: boolean;
}

/** AI recommendation for an unsorted stream item during triage */
export type TriageAction = 'promoteTask' | 'promoteNote' | 'appendNote' | 'boomerang' | 'dismiss';
export type PlacementZone = 'top' | 'mid' | 'low' | 'backlog';

export interface TriageRecommendation {
  action: TriageAction;
  summary: string;          // e.g. "Task, mid-priority" or "Append to 'Onboarding UX' note"
  area?: string;
  energy?: 'deep' | 'light';
  effort?: string;
  placement?: PlacementZone; // Where in the working set (for promoteTask)
  rationale?: string;
}

export interface TriageItem {
  id: string;
  rawText: string;
  createdAt: string;
  recommendation: TriageRecommendation;
  resolved: boolean;        // user accepted/dismissed
}

/** A subtask within a deep work item */
export interface SubtaskItem {
  id: string;
  title: string;
  effort?: string;
  completed: boolean;
}

/** A single item in the deck's priority stack */
export interface DeckItem {
  id: string;
  title: string;
  parentTitle?: string;       // Parent task / project name
  areaId?: string;            // Area UUID for filtering
  areaName?: string;
  rationale: string;          // Why this task, why this position
  energy?: 'deep' | 'light'; // Metadata, not structural
  effort?: string;            // XS/S/M/L/XL
  hardDeadline?: string;      // ISO date
  taskId: string;
  subtasks?: SubtaskItem[];
  continuityContext?: string; // "Last session: got OAuth working"
  manuallyAdded?: boolean;    // True when user added via quick-add
  sourceTeamId?: string | null; // A shared task's team (docs/homes-spec.md §3.2)
  sourceArea?: SharedTaskSource['area'];
}

/**
 * A chat waiting on the person, on the deck among their tasks
 * (docs/deck-chats.md). What it asks is drawn from the chat as it is now.
 */
export interface DeckChat {
  id: string;
  chatId: string;
  rationale: string;          // Why now
  askedAt: string;            // Which of its asks the rationale is about
  manuallyAdded?: boolean;
}

export type DeckCard = DeckItem | DeckChat;

/** An item the AI surfaced on radar */
export interface RadarItem {
  id: string;
  title: string;
  areaName?: string;
  reason: string;             // Why it's on radar ("Not touched in 2 weeks")
  taskId?: string;            // If it maps to an existing task
}

/** A recurring task due today */
export interface RoutineItem {
  id: string;
  title: string;
  completedCount: number;     // e.g. 3
  targetCount: number;        // e.g. 4
  period: string;             // e.g. "this week"
  streak?: number;
  taskId: string;
}

/** A task the AI considered but didn't include in the deck */
export interface AlternativeItem {
  id: string;
  title: string;
  parentTitle?: string;
  areaId?: string;            // Area UUID for filtering
  areaName?: string;
  energy?: 'deep' | 'light';
  effort?: string;
  reason: string;             // Why it wasn't included
  taskId: string;
  sourceArea?: { id: string; name: string } | null;
  sourceTeamId?: string | null; // A shared task's team (docs/homes-spec.md §3.2)
}

/**
 * A resolved entry from a deck version's change log — what happened to a task
 * when the deck was (re)dealt. Drives the "what changed" brief and the bumped
 * lane. `deferred`/`dropped` items show in the bumped lane (restorable);
 * `carried`/`added` summarize in the brief.
 */
export interface DeckChangeView {
  sourceTeamId?: string | null;
  sourceArea?: { id: string; name: string } | null;
  kind: 'carried' | 'deferred' | 'dropped' | 'added' | 'reordered' | 'bumped';
  taskId: string;
  title: string;
  areaName?: string;
  reason: string;
  /** How the change-router surfaced it: absent/digest = brief, interrupt = banner. */
  channel?: 'absorb' | 'digest' | 'interrupt';
  /** Where the change came from — 'calendar' changes are mid-day adaptations. */
  source?: 'reconcile' | 'calendar' | 'user';
}

/** The full deck output from the AI */
export interface DeckPlan {
  deckId?: string;              // Persisted deck ID (for PATCH updates)
  forDate?: string;             // Local day this deck is for (YYYY-MM-DD)
  framing?: string;             // One-line day framing. Absent if nothing notable.
  items: DeckCard[];            // Ranked priority stack — THE deck
  alternatives: AlternativeItem[]; // Tasks AI considered but ranked lower
  changes?: DeckChangeView[];   // What changed when this version was dealt
  radarItems?: RadarItem[];     // Radar items to surface in "more options"
  generatedAt: string;          // ISO timestamp
}
