import { AGENT_TABS, type ActiveView, type AgentTab, type DocumentRef, type HomeTab } from '@/types/dashboard';

/**
 * Building, comparing and URL-encoding the dashboard's active view
 * (`ActiveView` in `src/types/dashboard.ts`). The URL is the canonical
 * owner: `?session=` for an execution, `?agent=` (plus `&tab=`, and
 * `&chat=` for a chat open beside its main chat) for an agent's view,
 * `?skill=` for a skill's builder, none of them for Home. Home's other tabs
 * are `?home=` (docs/home-tabs.md), with `&chat=` for a chat open over Board.
 * `session` wins if a URL somehow carries more than one, then `agent`. Apps
 * and the Notes & tasks page are paths of their own.
 */

export const HOME_VIEW: ActiveView = { kind: 'home' };

/** One of Home's tabs, with `chat` open over Board. */
export function homeView(tab: HomeTab, chat?: string | null): ActiveView {
  if (tab === 'coordinator') return HOME_VIEW;
  return { kind: 'home', tab, ...(tab === 'board' && chat ? { chat } : {}) };
}

/** The Home tab on screen, or null outside Home. The Notes & tasks page is one of My stuff's two views. */
export function homeTabOf(view: ActiveView): HomeTab | null {
  return view.kind === 'home' ? view.tab ?? 'coordinator' : view.kind === 'documents' ? 'mine' : null;
}

/**
 * Query names Ri keeps for itself on every page, an app's included, so an
 * app's query never holds them: the view's own, the slideouts, and the
 * overlays that open over any view and keep themselves in the URL, the Board
 * (`board`, `boardFocus`, `boardOlder`), the Calendar (`calendar`), Code review
 * (`codeReview`) and Settings (`settings`, `plugin`). Opening one of those over an app is not the app
 * going somewhere else. Read as the app's own, `board` and `calendar` changed
 * the view as they opened, which closed them at once and reloaded the app.
 */
const NATIVE_QUERY_KEYS = new Set([
  'session', 'message', 'history', 'agent', 'tab', 'chat', 'skill', 'home',
  'task', 'note', 'area',
  'board', 'boardFocus', 'boardOlder', 'calendar', 'codeReview', 'settings', 'plugin',
]);

export const executionView = (id: string, eventId?: string, history = false): ActiveView => ({ kind: 'execution', id, ...(eventId ? { eventId } : {}), ...(history ? { history: true } : {}) });

/**
 * An agent's view, optionally on a tools tab, with `chat` open beside its
 * main chat (docs/agents-view-spec.md, "Chats beside the agent"). `message`
 * names one message in that chat, as a link to it does.
 */
export const agentView = (id: string, tab?: AgentTab, chat?: string, message?: string): ActiveView => ({
  kind: 'agent',
  id,
  ...(tab ? { tab } : {}),
  ...(chat ? { chat, ...(message ? { message } : {}) } : {}),
});

export const skillView = (ref: string): ActiveView => ({ kind: 'skill', ref });

/** The Notes & tasks page, on one note or task, or with none open. */
export const documentsView = (doc?: DocumentRef): ActiveView => ({ kind: 'documents', ...(doc ? { doc } : {}) });

/** The Notes & tasks page with nothing open. With one, the path is the note's or task's own. */
const DOCUMENTS_PATH = '/notes';

/** The note or task a path names, null for the page alone, undefined for any other path. */
function documentFromPath(pathname: string): DocumentRef | null | undefined {
  if (pathname === DOCUMENTS_PATH) return null;
  const [, type, id] = /^\/(note|task)\/([^/]+)\/?$/.exec(pathname) ?? [];
  if (!type) return undefined;
  try { return { type: type as DocumentRef['type'], id: decodeURIComponent(id) }; } catch { return undefined; }
}

export function isAgentTab(value: unknown): value is AgentTab {
  return typeof value === 'string' && (AGENT_TABS as readonly string[]).includes(value);
}

/** The view a URL's search params describe. */
export function viewFromSearchParams(params: Pick<URLSearchParams, 'get' | 'toString'>, pathname = '/'): ActiveView {
  if (pathname === '/apps' || pathname.startsWith('/apps/')) {
    const query = new URLSearchParams(params.toString());
    for (const key of NATIVE_QUERY_KEYS) query.delete(key);
    return { kind: 'apps', route: pathname.slice(6), ...(query.size ? {query:Object.fromEntries(query)} : {}) };
  }
  const doc = documentFromPath(pathname);
  if (doc !== undefined) return documentsView(doc ?? undefined);
  const session = params.get('session');
  if (session) return executionView(session, params.get('message') ?? undefined, params.get('history') === '1');
  const agent = params.get('agent');
  if (agent) {
    const tab = params.get('tab');
    return agentView(agent, isAgentTab(tab) ? tab : undefined, params.get('chat') ?? undefined, params.get('message') ?? undefined);
  }
  const skill = params.get('skill');
  if (skill) return skillView(skill);
  const home = params.get('home');
  return home === 'board' || home === 'mine' ? homeView(home, params.get('chat')) : HOME_VIEW;
}

/** The path a view lives at. Most share the root and say which they are in the query. */
export function viewPath(view: ActiveView): string {
  if (view.kind === 'apps') return `/apps${view.route ? '/' + view.route : ''}`;
  if (view.kind === 'documents') return view.doc ? `/${view.doc.type}/${encodeURIComponent(view.doc.id)}` : DOCUMENTS_PATH;
  return '/';
}

/**
 * The URL of a view on its own, for opening it in another window, or from a
 * page outside the dashboard that has no view state to change.
 */
export function viewHref(view: ActiveView): string {
  const qs = applyViewToSearchParams(new URLSearchParams(), view).toString();
  const path = viewPath(view);
  return qs ? `${path}?${qs}` : path;
}

/** Write the view into search params, leaving unrelated params alone. */
export function applyViewToSearchParams(params: URLSearchParams, view: ActiveView, previous?:ActiveView): URLSearchParams {
  if(previous?.kind==='apps')for(const key of Object.keys(previous.query??{}))params.delete(key);
  params.delete('session');
  params.delete('message');
  params.delete('history');
  params.delete('agent');
  params.delete('tab');
  params.delete('chat');
  params.delete('skill');
  params.delete('home');
  if (view.kind === 'apps') {
    for(const [key,value] of Object.entries(view.query??{}))if(!NATIVE_QUERY_KEYS.has(key))params.set(key,value);
    return params;
  }
  if (view.kind === 'execution') { params.set('session', view.id); if (view.eventId) params.set('message', view.eventId); if (view.history) params.set('history', '1'); }
  if (view.kind === 'skill') params.set('skill', view.ref);
  if (view.kind === 'home' && view.tab) {
    params.set('home', view.tab);
    if (view.chat) params.set('chat', view.chat);
  }
  if (view.kind === 'agent') {
    params.set('agent', view.id);
    if (view.tab) params.set('tab', view.tab);
    if (view.chat) {
      params.set('chat', view.chat);
      if (view.message) params.set('message', view.message);
    }
  }
  return params;
}

/** A stable string for a view, for effect deps and equality. */
export function viewKey(view: ActiveView): string {
  switch (view.kind) {
    case 'apps':
      return `apps:${view.route}:${JSON.stringify(view.query ?? {})}`;
    case 'home':
      return `home${view.tab ? `:${view.tab}` : ''}${view.chat ? `:chat:${view.chat}` : ''}`;
    case 'execution':
      return `execution:${view.id}${view.eventId ? `:${view.eventId}` : ''}${view.history ? ':history' : ''}`;
    case 'agent':
      return `agent:${view.id}:${view.tab ?? ''}${view.chat ? `:chat:${view.chat}${view.message ? `:${view.message}` : ''}` : ''}`;
    case 'skill':
      return `skill:${view.ref}`;
    case 'documents':
      return view.doc ? `documents:${view.doc.type}:${view.doc.id}` : 'documents';
  }
}

export function sameView(a: ActiveView, b: ActiveView): boolean {
  return viewKey(a) === viewKey(b);
}

/** The execution chat on screen, or null outside the execution view. */
export function activeSessionIdOf(view: ActiveView): string | null {
  return view.kind === 'execution' ? view.id : null;
}

/** The agent whose view is on screen, or null. */
export function activeAgentIdOf(view: ActiveView): string | null {
  return view.kind === 'agent' ? view.id : null;
}

/**
 * The phone tab a view lives under, or null to leave the tab alone: an
 * execution, an agent or a skill's builder is shown full screen under
 * Agents, so opening one from anywhere (a link, Back/Forward, a chip in the
 * main chat) moves the tab there. Home belongs to no tab in particular, and a
 * note or task covers whichever tab it was opened from.
 */
export function mobileTabForView(view: ActiveView): 'agents' | null {
  return view.kind === 'home' || view.kind === 'documents' ? null : 'agents';
}
