import type { ThemePreference } from '@/types/dashboard';

// ── Global hotkeys ───────────────────────────────────────────
// Each hotkey defines the modifier + key combo and a human-readable label.
// Components reference these instead of hardcoding key checks.

export interface Hotkey {
  key: string;
  /** \u2318 on a Mac, Ctrl elsewhere. A Mac asks for the real \u2318, since
   *  Control keeps its text meanings there (\u2303E end of line, \u2303K delete
   *  to the end, \u2303B back a letter). */
  meta?: boolean;
  /** Literal Ctrl on every platform. Use instead of `meta`. */
  ctrl?: boolean;
  shift?: boolean;
  /** Matches with or without Shift: a character some keyboards type with
   *  it and others without (+ is Shift+= on a US keyboard, its own key on
   *  a German one and on the number pad). */
  anyShift?: boolean;
  /** Option (Mac) / Alt. Matched by the physical key, since Option turns
   *  `e.key` into another character on a Mac (⌥B types "∫"). */
  alt?: boolean;
  label: string;     // Display string, e.g. "⌘K"
}

export const HOTKEYS = {
  search: { key: 'k', meta: true, label: '\u2318K' },
  voiceChat: { key: 'j', meta: true, label: '\u2318J' },
  quickCapture: { key: 'k', meta: true, shift: true, label: '\u2318\u21E7K' },
  // The scratchpad beside every screen (docs/scratchpad.md): J for jot, next
  // to voice's ⌘J. Opens it, or puts the caret in it, or closes it from inside.
  scratchpad: { key: 'j', meta: true, shift: true, label: '\u2318\u21E7J' },
  // Closes the scratchpad beside the page while focus is in it.
  scratchpadClose: { key: 'Escape', label: 'Esc' },
  // Places in the rail, \u2318\u21E7 and a letter like VS Code's views and
  // Slack's places, so plain \u2318 and a letter stays with editing (bold,
  // italic, underline). They show beside their rail rows while \u2318 is
  // held (`useShortcutHintsShown`). They stay out of other
  // windows and the terminal's Ctrl (`placeKeyBlocked`).
  // New chat is ChatGPT's key for it.
  newChat: { key: 'o', meta: true, shift: true, label: '\u2318\u21E7O' },
  searchChats: { key: 'f', meta: true, shift: true, label: '\u2318\u21E7F' },
  // The Board on one view or the other: open it there, switch to it, or
  // close it when that view already shows (`toggleBoard`). A for agents,
  // B for the Board's original view, Tasks. Quote gave up \u2318\u21E7B in the
  // editors for it (`RiStarterKit`).
  agentBoard: { key: 'a', meta: true, shift: true, label: '\u2318\u21E7A' },
  taskBoard: { key: 'b', meta: true, shift: true, label: '\u2318\u21E7B' },
  calendar: { key: 'c', meta: true, shift: true, label: '\u2318\u21E7C' },
  // The Notes & tasks page: D for documents. N is the browser's own there.
  documents: { key: 'd', meta: true, shift: true, label: '\u2318\u21E7D' },
  // Its tabs, the keys of every app with tabs. The desktop app has them. A
  // browser keeps them for its own tabs.
  closeTab: { key: 'w', meta: true, label: '\u2318W' },
  nextTab: { key: 'Tab', ctrl: true, label: '\u2303\u21E5' },
  previousTab: { key: 'Tab', ctrl: true, shift: true, label: '\u2303\u21E7\u21E5' },
  submitCapture: { key: 'Enter', label: 'Enter' },
  submitCaptureModified: { key: 'Enter', meta: true, label: '\u2318\u21A9' },
  // Sending from a chat composer or any box that takes more than one line.
  // On a computer Enter sends and Shift+Enter adds a line. On a touch-first
  // device (`useTouchFirst`) Enter adds a line, as the on-screen keyboard's
  // return key does, and the send button sends. \u2318\u21A9 sends on both, for a
  // tablet with a keyboard. `matchesSendKey` reads them.
  sendMessage: { key: 'Enter', label: 'Enter' },
  sendMessageAnywhere: { key: 'Enter', meta: true, label: '\u2318\u21A9' },
  // While a chat works, the send key queues the message for when its turn
  // finishes, and \u2318\u21A9 sends it now, into the turn under way
  // (docs/message-queue.md). Same keys as the two above, named for the menu
  // on the send button.
  queueMessage: { key: 'Enter', label: '\u21A9' },
  sendMessageNow: { key: 'Enter', meta: true, label: '\u2318\u21A9' },
  slideoutBack: { key: 'Escape', label: 'Esc' },
  slideoutCloseAll: { key: 'Escape', shift: true, label: '\u21E7Esc' },
  openFullPage: { key: 'Enter', meta: true, label: '\u2318\u21A9' },
  toggleRail: { key: '\\', meta: true, label: '\u2318\\' },
  focusChatInput: { key: 'i', meta: true, label: '\u2318I' },
  // Closes the agent view or the execution view (back to Home). From Home it
  // reopens the latest execution.
  closeView: { key: 'e', meta: true, label: '\u2318E' },
  // Deliberately the same combo as `search`. A focused terminal claims it
  // for Terminal.app parity (clear the viewport) and search stays reachable
  // from everywhere else. Declared here rather than hardcoded in the
  // terminal so the collision is visible in one place.
  terminalClear: { key: 'k', meta: true, label: '\u2318K' },
  // Execution workbench: both layout toggles use literal Ctrl on every
  // platform. ⌘` belongs to macOS window cycling.
  toggleTerminal: { key: '`', ctrl: true, label: '\u2303`' },
  // The tools panel on the right, reopened as you left it. Shared with
  // the agent view and paired with the terminal's Ctrl shortcut.
  toggleTools: { key: '.', ctrl: true, label: '\u2303.' },
  // Open Files and focus the tree's search, like an editor's Go to File.
  goToFile: { key: 'p', meta: true, label: '\u2318P' },
  // Back and Forward in the desktop app, which has no browser chrome to do
  // it (a browser handles these itself). Safari's and Finder's keys. Never
  // taken from the terminal or a code editor, where ⌃[ is Escape and ⌘[
  // outdents (`navigationKeyBlocked`).
  navigateBack: { key: '[', meta: true, label: '\u2318[' },
  navigateForward: { key: ']', meta: true, label: '\u2318]' },
  // A chat's files, large or beside the chat: the previous or next one in
  // the same chat. Keys pressed inside an HTML artifact stay the artifact's.
  // Beside the chat they work while focus is in the file's view.
  previewPrevious: { key: 'ArrowLeft', label: '\u2190' },
  previewNext: { key: 'ArrowRight', label: '\u2192' },
  // Closes the file beside the chat while focus is in it.
  previewClose: { key: 'Escape', label: 'Esc' },
  // An image in the same preview: zoom in, out and back to fit, while focus
  // is in the preview. = zooms in too, as + without reaching for Shift.
  previewZoomIn: { key: '+', anyShift: true, label: '+' },
  previewZoomInEquals: { key: '=', anyShift: true, label: '+' },
  previewZoomOut: { key: '-', label: '-' },
  previewZoomFit: { key: '0', label: '0' },
  // While they pick or draw on the page for the chat.
  browserPickCancel: { key: 'Escape', label: 'Esc' },
  browserUndoStroke: { key: 'z', meta: true, label: '\u2318Z' },
  // While the page in the Browser view has the keyboard, as in any browser.
  // Every other key there is the page's own.
  browserAddress: { key: 'l', meta: true, label: '\u2318L' },
  browserReload: { key: 'r', meta: true, label: '\u2318R' },
  browserFind: { key: 'f', meta: true, label: '\u2318F' },
  // Going through a Board column in the chat open over it. Option, so they
  // work while the caret is in the message box, where a plain letter types.
  boardNextChat: { key: 'j', alt: true, label: '\u2325J' },
  boardPreviousChat: { key: 'k', alt: true, label: '\u2325K' },
  // The Archive chats window, while focus isn't in its search box.
  archiveSelected: { key: 'Enter', meta: true, label: '\u2318\u21A9' },
  archiveSelectAll: { key: 'a', meta: true, label: '\u2318A' },
  archiveSearch: { key: '/', label: '/' },
  // The `@` menu's kind chips (All, Tasks, Notes...), while nothing is
  // searched yet. Once a search is typed they move the caret again, so a
  // typo in it can still be fixed.
  mentionKindPrevious: { key: 'ArrowLeft', label: '\u2190' },
  mentionKindNext: { key: 'ArrowRight', label: '\u2192' },
} as const satisfies Record<string, Hotkey>;

/** What `matchesHotkey` reads, so a DOM or React event both fit. */
export type HotkeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** Whether this is a Mac (or an iPad), where \u2318 is its own key. */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  // `userAgentData.platform` is the current read. Safari and Firefox only have `platform`.
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  return /mac/i.test(platform || navigator.platform || '');
}

/** ⌘1 to ⌘9 in the model menu: pick that row and close. */
export const MODEL_PICK_HOTKEYS: readonly Hotkey[] = Array.from({ length: 9 }, (_, index) => ({
  key: String(index + 1), meta: true, label: `⌘${index + 1}`,
}));

/** Check if a KeyboardEvent matches a Hotkey (strict modifier match) */
export function matchesHotkey(e: HotkeyEvent, hotkey: Hotkey): boolean {
  const shiftRequired = !!hotkey.shift;
  if (hotkey.ctrl) {
    if (!e.ctrlKey || e.metaKey) return false;
  } else if (hotkey.meta) {
    if (isMacPlatform() ? !e.metaKey || e.ctrlKey : !e.metaKey && !e.ctrlKey) return false;
  } else if (e.metaKey || e.ctrlKey) {
    return false;
  }
  if (!hotkey.anyShift && e.shiftKey !== shiftRequired) return false;
  if (e.altKey !== !!hotkey.alt) return false;
  if (hotkey.alt) return e.code === `Key${hotkey.key.toUpperCase()}`;
  return e.key.toLowerCase() === hotkey.key.toLowerCase();
}

/**
 * Whether a key press in a box that takes more than one line sends it:
 * `sendMessageAnywhere` always, `sendMessage` only off a touch-first device.
 * The Enter that confirms an input method's candidate never sends. Pass the
 * native event (`e.nativeEvent` in React), which carries `isComposing`.
 */
export function matchesSendKey(e: HotkeyEvent & { isComposing?: boolean }, touchFirst: boolean): boolean {
  if (e.isComposing) return false;
  return matchesHotkey(e, HOTKEYS.sendMessageAnywhere) || (!touchFirst && matchesHotkey(e, HOTKEYS.sendMessage));
}

// ── Command palette actions ──────────────────────────────────
// Centralized command definitions for the > command mode.
// The `id` is stable (used for keying), `keywords` aids fuzzy matching.

export interface PaletteCommand {
  id: string;
  label: string;
  keywords: string;
  icon: string;       // Lucide icon name
  shortcut?: string;  // Hint shown in the palette
  group: 'create' | 'navigate' | 'settings';
  href?: string;
  /** Shown only where it applies: saved results, or private planning (a personal Home). */
  capability?: 'handoffs' | 'privatePlanning';
}

export const SAVED_RESULTS_COMMAND: PaletteCommand & { href: string } = {
  id: 'go-results', label: 'Saved results', keywords: 'navigate results handoffs artifacts saved history',
  icon: 'FileCheck2', group: 'navigate', href: '/results', capability: 'handoffs',
};

/** One command per theme choice. The palette offers the two this browser isn't on. */
export const THEME_COMMANDS = [
  { id: 'theme-system', theme: 'system', label: 'Use automatic theme', keywords: 'theme appearance automatic auto system device match light dark mode', icon: 'SunMoon', group: 'settings' },
  { id: 'theme-light', theme: 'light', label: 'Use light theme', keywords: 'theme appearance light mode', icon: 'Sun', group: 'settings' },
  { id: 'theme-dark', theme: 'dark', label: 'Use dark theme', keywords: 'theme appearance dark mode night', icon: 'Moon', group: 'settings' },
] as const satisfies ReadonlyArray<PaletteCommand & { theme: ThemePreference }>;

export const PALETTE_COMMANDS: PaletteCommand[] = [
  // Create
  { id: 'create-task', label: 'Create task', keywords: 'new add task', icon: 'Plus', shortcut: 'T', group: 'create' },
  { id: 'create-note', label: 'Create note', keywords: 'new add note', icon: 'StickyNote', shortcut: 'N', group: 'create' },
  { id: 'new-chat', label: 'New chat', keywords: 'new start chat conversation agent launch', icon: 'Plus', shortcut: HOTKEYS.newChat.label, group: 'create' },
  { id: 'create-skill', label: 'New skill', keywords: 'create build teach instructions plugin', icon: 'Plus', group: 'create' },
  { id: 'connect-mcp', label: 'Add MCP server', keywords: 'custom connect tools plugin', icon: 'Plus', group: 'create' },
  { id: 'connect-service', label: 'Connect an app', keywords: 'connect account service app apps connector connectors integration integrations plugin plugins gmail slack', icon: 'Plus', group: 'create' },

  // Working memory beside every screen (docs/scratchpad.md)
  { id: 'open-scratchpad', label: 'Scratchpad', keywords: 'scratchpad jot notepad scratch pad working memory write down', icon: 'NotebookPen', shortcut: '\u2318\u21E7J', group: 'navigate', capability: 'privatePlanning' },
  // The deck in that same column, so it stays in view from a chat or an agent
  { id: 'deck-beside', label: 'Show deck beside', keywords: 'deck beside side column keep in view today next', icon: 'Layers3', group: 'navigate', capability: 'privatePlanning' },

  // Voice
  { id: 'voice-chat', label: 'Voice chat', keywords: 'voice mic record dictate speak', icon: 'Mic', shortcut: '\u2318J', group: 'navigate' },

  // Navigate
  // Opens the chat search modal. Transcript hits stay out of the palette's
  // own results (docs/chat-sessions.md), so this hands off instead.
  { id: 'search-chats', label: 'Search chats', keywords: 'search find chat chats execution transcript history conversation', icon: 'TextSearch', shortcut: HOTKEYS.searchChats.label, group: 'navigate' },
  { id: 'archive-chats', label: 'Archive chats', keywords: 'archive clear clean up tidy old finished inactive chats bulk select many', icon: 'Archive', group: 'navigate' },
  { id: 'go-deck', label: 'Go to Deck', keywords: 'navigate deck dashboard', icon: 'LayoutDashboard', group: 'navigate' },
  { id: 'go-tasks', label: 'Go to Tasks', keywords: 'navigate tasks list', icon: 'ListTodo', group: 'navigate' },
  { id: 'open-documents', label: 'Open Notes & tasks', keywords: 'notes tasks page tabs documents write read list editor full', icon: 'NotebookText', shortcut: HOTKEYS.documents.label, group: 'navigate', capability: 'privatePlanning' },
  { id: 'open-board', label: 'Open Board: Agent Activity', keywords: 'board agent agents activity chats kanban lanes columns progress working waiting', icon: 'SquareKanban', shortcut: HOTKEYS.agentBoard.label, group: 'navigate' },
  { id: 'open-task-board', label: 'Open Board: Tasks', keywords: 'board tasks kanban lanes columns lifecycle progress', icon: 'SquareKanban', shortcut: HOTKEYS.taskBoard.label, group: 'navigate' },
  { id: 'go-notes', label: 'Go to Notes', keywords: 'navigate notes', icon: 'FileText', group: 'navigate' },
  { id: 'go-stream', label: 'Go to Stream', keywords: 'navigate stream capture', icon: 'Radio', group: 'navigate' },
  { id: 'go-chat', label: 'Go to Chat', keywords: 'navigate chat ai', icon: 'MessagesSquare', group: 'navigate' },
  { id: 'open-code-review', label: 'Open code review', keywords: 'github pull requests pr changes diff approvals', icon: 'GitPullRequest', group: 'navigate' },
  { id: 'open-calendar', label: 'Open calendar', keywords: 'calendar day week schedule meetings agenda events', icon: 'Calendar', shortcut: HOTKEYS.calendar.label, group: 'navigate' },
  { id: 'open-schedules', label: 'Schedules and Triggers', keywords: 'schedules triggers recurring cron automation heartbeat runs', icon: 'Clock', group: 'navigate' },
  SAVED_RESULTS_COMMAND,
  { id: 'open-apps', label: 'Open apps', keywords: 'apps app library connected tools connectors integrations plugins skills mcp', icon: 'LayoutGrid', group: 'navigate' },

  // Settings
  { id: 'open-settings', label: 'Settings', keywords: 'settings preferences config profile account voice notifications billing devices', icon: 'Settings', group: 'settings' },
  { id: 'send-feedback', label: 'Feedback & bugs', keywords: 'feedback bug report issue suggestion question', icon: 'MessageSquarePlus', group: 'settings' },
  ...THEME_COMMANDS,
  // The page that picks between the standard interface and the Vite one (docs/vite-interface.md).
  // Search is its only door while it's a trial: the two draw the same screens.
  { id: 'choose-interface', label: 'Choose interface (trial)', keywords: 'interface vite next standard trial switch build', icon: 'AppWindow', group: 'settings' },
];

/**
 * What other AI tools call apps (docs/integrations-naming.md). In search's All, four or more letters
 * of one of these find Open apps and Connect an app, so someone looking for plugins or connectors
 * lands on Apps. Commands otherwise wait under Commands, so ordinary words stay out of All.
 */
const APPS_ALIASES = ['plugin', 'plugins', 'connector', 'connectors', 'integration', 'integrations'] as const;
export function appsAliasCommands(query: string): PaletteCommand[] {
  const typed = query.trim().toLowerCase();
  if (typed.length < 4 || !APPS_ALIASES.some((word) => word.startsWith(typed))) return [];
  return PALETTE_COMMANDS.filter((command) => command.id === 'open-apps' || command.id === 'connect-service');
}

// ── Search filters ───────────────────────────────────────────

/**
 * What the ⌘K palette can narrow to, shown as a row of choices under the
 * search box. `decision` is notes marked as decisions (docs/homes-spec.md
 * §9.7). Each Home offers the ones it can search. Typing a prefix ("task:",
 * ">") picks its filter too.
 */
export type SearchFilter = 'all' | 'task' | 'note' | 'decision' | 'stream' | 'chat' | 'app' | 'command';

export const SEARCH_FILTERS: Record<SearchFilter, { label: string; prefixes: readonly string[]; placeholder: string; hint: string }> = {
  all: { label: 'All', prefixes: [], placeholder: 'Search or type > for commands...', hint: 'Type to search across tasks, notes, and stream' },
  task: { label: 'Tasks', prefixes: ['task:', 'tasks:'], placeholder: 'Search tasks...', hint: 'Type to search tasks' },
  note: { label: 'Notes', prefixes: ['note:', 'notes:'], placeholder: 'Search notes...', hint: 'Type to search notes' },
  decision: { label: 'Decisions', prefixes: ['decision:', 'decisions:'], placeholder: 'Search decisions...', hint: 'Type to search decisions' },
  stream: { label: 'Stream', prefixes: ['stream:'], placeholder: 'Search the stream...', hint: 'Type to search the stream' },
  chat: { label: 'Chats', prefixes: ['chat:', 'chats:'], placeholder: 'Search chats...', hint: 'Type to search chats' },
  app: { label: 'Apps', prefixes: ['app:', 'apps:'], placeholder: 'Find an app...', hint: 'Type to find an app' },
  command: { label: 'Commands', prefixes: ['>'], placeholder: 'Type a command...', hint: 'Type a command' },
};
