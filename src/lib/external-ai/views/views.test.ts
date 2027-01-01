/**
 * Ri's MCP views (docs/mcp-oauth.md, "Views"): the committed page is the
 * current build, Ri's own MCP Apps host accepts it, and an outside assistant
 * discovers and draws it with the same data as the deck and task list.
 */
import fs from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { prepareResource } from '@/lib/mcp-apps/resource';
import { todayLocalDate } from '@/lib/deck/date';
import { GENERATED_VIEW_FILE, renderGeneratedViews } from '../../../../scripts/build-mcp-views';
import { HOME_CONTENT_ACTIONS, HOME_MCP_PATH, contentToolAnnotations } from '../policy';
import { LEGACY_VIEW_URI, MCP_APP_MIME, TASKS_VIEW_URI } from './tools';
import { TASKS_VIEW_HTML } from './tasks-view.html';

vi.mock('@/lib/embeddings/embed', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/embeddings/embed')>()), scheduleEmbedding: vi.fn(), deleteEmbedding: vi.fn() }));
vi.mock('@/lib/sessions/workstream', () => ({ coordinateLifecycleChange: vi.fn(async () => {}) }));
vi.mock('@/lib/sessions/workstream-runtime', () => ({ inProcessWorkstreamRuntime: {} }));
vi.mock('@/lib/executor/status-snapshot', () => ({ listRunningSessions: () => [] }));
vi.setConfig({ testTimeout: 60_000 });

const BASE = 'https://home.test';

it('commits the page the client code builds today', async () => {
  // Stale means someone edited ./client without running `pnpm mcp-views:build`.
  expect(fs.readFileSync(GENERATED_VIEW_FILE, 'utf8')).toBe(await renderGeneratedViews());
});

it('is a standard MCP Apps page that reaches nothing on the network', () => {
  const resource = { contents: [{ uri: TASKS_VIEW_URI, mimeType: MCP_APP_MIME, text: TASKS_VIEW_HTML }] };
  expect(() => prepareResource(resource, TASKS_VIEW_URI, false)).not.toThrow();
  expect(TASKS_VIEW_HTML).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
  // The whole app with no SDK. A jump past this means something heavy was bundled in.
  expect(Buffer.byteLength(TASKS_VIEW_HTML)).toBeLessThan(80_000);
});

it('hints every content tool as reading or changing work, from its own action', async () => {
  const { actions } = await import('@/lib/actions/registry');
  const reads = HOME_CONTENT_ACTIONS.filter(name => contentToolAnnotations(actions.find(action => action.name === name)!).readOnlyHint);
  expect([...reads].sort()).toEqual(['get_area', 'get_deck', 'get_note', 'get_task', 'list_areas', 'list_backlinks', 'list_deadlines', 'list_notes', 'list_outgoing_links', 'list_tasks', 'read_docs', 'search']);
});

describe('over MCP', () => {
  let home: TestHome;
  const clients: Client[] = [];

  beforeAll(async () => { await Promise.all([import('@/proxy'), import('@/app/api/home/[transport]/route')]); }, 120_000);
  beforeEach(async () => {
    home = await createTestHome({ prefix: 'ri-mcp-views-' });
    const { setRemoteBaseUrl } = await import('@/lib/auth/bootstrap');
    setRemoteBaseUrl(BASE);
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
    await home.cleanup();
  });

  async function serve(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input instanceof Request ? input : String(input), { ...init, signal: init?.signal ?? undefined });
    const { proxy } = await import('@/proxy');
    const headers = proxy(request);
    if (headers instanceof Response) return headers;
    const route = await import('@/app/api/home/[transport]/route');
    return route[request.method as 'GET' | 'POST' | 'DELETE'](new Request(request, { headers }));
  }
  async function assistant(): Promise<Client> {
    const q = await import('@/lib/db/queries');
    const { token } = q.createPersonalAiClient('ChatGPT', 'chatgpt');
    const client = new Client({ name: 'chatgpt', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}${HOME_MCP_PATH}`), { fetch: serve as typeof fetch, requestInit: { headers: { authorization: `Bearer ${token.plaintext}` } } }));
    return client;
  }

  async function seed() {
    const q = await import('@/lib/db/queries');
    const area = q.createArea({ name: 'Ri' } as Parameters<typeof q.createArea>[0]);
    const day = (offset: number) => todayLocalDate(new Date(Date.now() + offset * 86_400_000));
    const ship = q.createTask({ title: 'Ship the OAuth sign-in', areaId: area.id, hardDeadline: day(0) });
    const docs = q.createTask({ title: 'Write the docs', areaId: area.id });
    const taxes = q.createTask({ title: 'File the taxes', hardDeadline: day(-2) });
    const later = q.createTask({ title: 'Plan the offsite' });
    q.transitionTask({ taskId: docs.id, command: 'start', idempotencyKey: 'seed-start', meta: { source: 'human' } });
    q.supersedeAndInsertDeck({ forDate: todayLocalDate(), origin: 'manual', framing: 'Finish the sign-in, then write it up.', items: [
      { taskId: ship.id, rationale: 'It unblocks ChatGPT.', continuityContext: null, source: 'ai' },
      { taskId: docs.id, rationale: 'People need the steps.', continuityContext: null, source: 'ai' },
    ], alternatives: [] } as Parameters<typeof q.supersedeAndInsertDeck>[0]);
    return { area, ship, docs, taxes, later };
  }

  it('lists the view and its render tools with MCP Apps and Apps SDK metadata, and serves the page', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    const client = await assistant();
    const tools = (await client.listTools()).tools;
    // Each outside-app request names itself in the service log: the app, its key, what it asked for.
    expect(logged.mock.calls.map(call => String(call[0]))).toContainEqual(expect.stringMatching(/^\[mcp\] ChatGPT \([0-9a-f-]{8}\): tools\/list$/));
    logged.mockRestore();
    const deck = tools.find(tool => tool.name === 'show_deck')!;
    expect(deck._meta).toMatchObject({ ui: { resourceUri: TASKS_VIEW_URI }, 'openai/outputTemplate': TASKS_VIEW_URI });
    expect(deck.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find(tool => tool.name === 'get_deck')!._meta?.ui).toBeUndefined();
    expect(tools.find(tool => tool.name === 'create_task')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(tools.find(tool => tool.name === 'complete_task')!._meta).toMatchObject({ 'openai/widgetAccessible': true });
    const listed = (await client.listResources()).resources;
    expect(listed).toEqual([expect.objectContaining({ uri: TASKS_VIEW_URI, mimeType: MCP_APP_MIME }), expect.objectContaining({ uri: LEGACY_VIEW_URI, mimeType: MCP_APP_MIME })]);
    // The address names the page, so a host that caches by address never draws an old copy.
    expect(TASKS_VIEW_URI).toMatch(/^ui:\/\/ri\/view-[0-9a-f]{12}\.html$/);
    // Cards drawn before that still find the view, and get the current page.
    expect((await client.readResource({ uri: LEGACY_VIEW_URI })).contents[0]).toMatchObject({ uri: LEGACY_VIEW_URI, text: TASKS_VIEW_HTML });
    const read = await client.readResource({ uri: TASKS_VIEW_URI });
    expect(read.contents[0]).toMatchObject({ uri: TASKS_VIEW_URI, mimeType: MCP_APP_MIME, text: TASKS_VIEW_HTML, _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } } });
  });

  it('offers a sidebar entry that a person opens full screen and that takes no arguments', async () => {
    await seed();
    const client = await assistant();
    const entry = (await client.listTools()).tools.find(tool => tool.name === 'open_ri')!;
    expect(entry.title).toBe('Ri');
    // Global is the sidebar, full screen. Thread is a tab beside a chat.
    expect(entry._meta).toMatchObject({ ui: { resourceUri: TASKS_VIEW_URI }, 'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] } });
    // Hidden from the model, ChatGPT refuses to draw it: "These private tools can't render their widgets".
    expect((entry._meta?.ui as { visibility?: string[] }).visibility).toBeUndefined();
    // Drawn as the app whatever display mode the host reports for its tab beside a chat.
    expect((await client.callTool({ name: 'open_ri', arguments: {} })).structuredContent).toMatchObject({ view: 'deck', isToday: true, app: true });
    expect((await client.callTool({ name: 'show_deck', arguments: {} })).structuredContent).not.toHaveProperty('app');
    // Cards in a chat stay cards. Only the entry fills the screen.
    const read = await client.readResource({ uri: TASKS_VIEW_URI });
    expect(read.contents[0]._meta).toMatchObject({ 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'inline' } });
    // The app's add field sends a title and nothing else.
    expect((await client.listTools()).tools.find(tool => tool.name === 'create_task')!._meta).toMatchObject({ 'openai/widgetAccessible': true });
    const added = await client.callTool({ name: 'create_task', arguments: { title: 'Added in the app' } });
    expect(JSON.parse((added.content as Array<{ text: string }>)[0].text)).toMatchObject({ ok: true, result: { title: 'Added in the app', status: 'todo' } });
  });

  it('offers its tasks and notes in the @ menu of the person’s message box, and reads each one it names', async () => {
    const { ship, docs } = await seed();
    const q = await import('@/lib/db/queries');
    const note = q.createNote({ title: 'OAuth launch notes', body: 'Sign-in works in ChatGPT.' } as Parameters<typeof q.createNote>[0]);
    const old = q.createTask({ title: 'Old sign-in idea' });
    q.transitionTask({ taskId: old.id, command: 'archive', idempotencyKey: 'seed-archive', meta: { source: 'human' } });
    const client = await assistant();
    expect(client.getServerCapabilities()?.extensions).toEqual({ 'openai/mentions': { searchTool: 'search_mentions' } });
    const tool = (await client.listTools()).tools.find(entry => entry.name === 'search_mentions')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool._meta).toMatchObject({ ui: { visibility: ['app'] } });

    const mention = async (query: string) => ((await client.callTool({ name: 'search_mentions', arguments: { query } })).structuredContent as { items: Array<{ type: string; uri: string; name: string; description: string }> }).items;
    // Nothing typed: today's deck first, then the notes touched last.
    const opening = await mention('');
    expect(opening.slice(0, 2).map(item => item.uri)).toEqual([`ri://task/${ship.id}`, `ri://task/${docs.id}`]);
    expect(opening.map(item => item.uri)).toContain(`ri://note/${note.id}`);
    // Typing narrows by keyword, never shows archived work, and says what each item is.
    const typed = await mention('sign');
    expect(typed.map(item => item.uri)).toEqual(expect.arrayContaining([`ri://task/${ship.id}`, `ri://note/${note.id}`]));
    expect(typed.map(item => item.uri)).not.toContain(`ri://task/${old.id}`);
    expect(typed.find(item => item.uri === `ri://task/${ship.id}`)).toMatchObject({ type: 'resource_link', name: 'Ship the OAuth sign-in', description: 'Task · to do · Ri' });

    // What the host reads when the message is sent, with the ID the model needs to act on it.
    const task = (await client.readResource({ uri: `ri://task/${ship.id}` })).contents[0] as { mimeType: string; text: string };
    expect(task.mimeType).toBe('text/markdown');
    expect(task.text).toContain('# Ship the OAuth sign-in');
    expect(task.text).toContain(`Ri task ${ship.id}. Status: to do. Area: Ri. Due:`);
    expect(((await client.readResource({ uri: `ri://note/${note.id}` })).contents[0] as { text: string }).text).toBe(`# OAuth launch notes\n\nRi note ${note.id}.\n\nSign-in works in ChatGPT.`);
    expect(((await client.readResource({ uri: 'ri://task/nope' })).contents[0] as { text: string }).text).toMatch(/isn’t in Ri any more/);
  });

  it('shows today’s deck as Ri does: deadlines pinned once, the ranked stack, what’s in progress', async () => {
    const { ship, docs, taxes } = await seed();
    const client = await assistant();
    const result = await client.callTool({ name: 'show_deck', arguments: {} });
    const view = result.structuredContent as unknown as import('./data').DeckView;
    expect(view).toMatchObject({ view: 'deck', isToday: true, framing: 'Finish the sign-in, then write it up.', inProgress: 1, url: `${BASE}/` });
    expect(view.items.map(item => [item.title, item.status, item.reason])).toEqual([
      ['Ship the OAuth sign-in', 'todo', 'It unblocks ChatGPT.'],
      ['Write the docs', 'in_progress', 'People need the steps.'],
    ]);
    expect(view.items[0]).toMatchObject({ area: 'Ri', daysUntil: 0, url: `${BASE}/task/${ship.id}` });
    // Overdue and not on the deck, so it's in the band. Ship is due today but already in the stack.
    expect(view.deadlines.map(task => [task.id, task.daysUntil])).toEqual([[taxes.id, -2]]);
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(text).toContain('Deadlines:\n- File the taxes (overdue 2d)');
    expect(text).toContain(`2. Write the docs (in progress, Ri) [${docs.id}]`);
  });

  it('shows named tasks in order, or a filtered list, and acts on them with the content tools', async () => {
    const { ship, later, docs } = await seed();
    const client = await assistant();
    const named = (await client.callTool({ name: 'show_tasks', arguments: { title: 'Added to Ri', ids: [later.id, ship.id] } })).structuredContent as unknown as import('./data').TasksView;
    expect(named).toMatchObject({ view: 'tasks', title: 'Added to Ri', more: false });
    expect(named.items.map(item => item.title)).toEqual(['Plan the offsite', 'Ship the OAuth sign-in']);
    const working = (await client.callTool({ name: 'show_tasks', arguments: { status: 'in_progress' } })).structuredContent as unknown as import('./data').TasksView;
    expect(working.items.map(item => item.id)).toEqual([docs.id]);

    // What the view sends when the person ticks a task off.
    const done = await client.callTool({ name: 'complete_task', arguments: { id: later.id, idempotency_key: 'view-1', expected_status_changed_count: named.items[0].statusChangedCount } });
    expect(JSON.parse((done.content as Array<{ text: string }>)[0].text)).toMatchObject({ ok: true });
    const stale = await client.callTool({ name: 'transition_task', arguments: { id: later.id, command: 'reopen', idempotency_key: 'view-2', expected_status_changed_count: named.items[0].statusChangedCount } });
    expect(JSON.parse((stale.content as Array<{ text: string }>)[0].text)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('shows a repeating task as done until its next date, from Ri’s own answer', async () => {
    const q = await import('@/lib/db/queries');
    const plants = q.createTask({ title: 'Water the plants', recurrence: 'weekly' });
    const client = await assistant();
    const show = async () => client.callTool({ name: 'show_tasks', arguments: { ids: [plants.id] } });
    const before = ((await show()).structuredContent as unknown as import('./data').TasksView).items[0];
    expect(before).toMatchObject({ recurring: true, nextOccurrence: null });
    const finished = await client.callTool({ name: 'complete_task', arguments: { id: plants.id, idempotency_key: 'view-plants', expected_status_changed_count: before.statusChangedCount } });
    const outcome = JSON.parse((finished.content as Array<{ text: string }>)[0].text).result;
    expect(outcome).toMatchObject({ toStatus: 'todo', statusChangedCount: before.statusChangedCount + 1, nextRecurrenceAt: expect.any(String) });
    const after = await show();
    expect((after.structuredContent as unknown as import('./data').TasksView).items[0]).toMatchObject({ status: 'todo', nextOccurrence: outcome.nextRecurrenceAt });
    expect((after.content as Array<{ text: string }>)[0].text).toMatch(/Water the plants \(done for now, next \d{4}-\d{2}-\d{2}\)/);
    // Once its date has passed, it's due again and looks it.
    const { tasksView } = await import('./data');
    const later = new Date(new Date(outcome.nextRecurrenceAt).getTime() + 86_400_000);
    expect(tasksView({ ids: [plants.id] }, later).items[0].nextOccurrence).toBeNull();
  });

  it('shows every named task, and says when a filter finds more than it shows', async () => {
    const q = await import('@/lib/db/queries');
    const made = Array.from({ length: 30 }, (_, index) => q.createTask({ title: `Task ${index + 1}` }));
    const client = await assistant();
    const named = (await client.callTool({ name: 'show_tasks', arguments: { ids: made.map(task => task.id) } })).structuredContent as unknown as import('./data').TasksView;
    expect(named.items).toHaveLength(30);
    expect(named.more).toBe(false);
    const filtered = (await client.callTool({ name: 'show_tasks', arguments: { limit: 5 } })).structuredContent as unknown as import('./data').TasksView;
    expect(filtered.items).toHaveLength(5);
    expect(filtered.more).toBe(true);
  });

  it('says there’s no deck without making one', async () => {
    const client = await assistant();
    const result = await client.callTool({ name: 'show_deck', arguments: {} });
    expect(result.structuredContent).toMatchObject({ view: 'deck', items: [], forDate: null, isToday: false });
    expect((result.content as Array<{ text: string }>)[0].text).toContain('There is no deck yet');
    const q = await import('@/lib/db/queries');
    expect(q.getLatestDeck()).toBeNull();
  });

  async function screen<T>(client: Client, args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name: 'load_view', arguments: args });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    // The model never reads what a screen holds.
    expect(result.content).toEqual([]);
    return result.structuredContent as T;
  }
  const envelope = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.parse((result.content as Array<{ text: string }>)[0].text);

  it('reads the app’s screens through a tool only the view calls', async () => {
    const client = await assistant();
    const tools = (await client.listTools()).tools;
    for (const name of ['load_view', 'save_scratchpad']) {
      const tool = tools.find(entry => entry.name === name)!;
      expect(tool._meta, name).toMatchObject({ ui: { visibility: ['app'] }, 'openai/widgetAccessible': true });
      expect(tool._meta?.ui, name).not.toHaveProperty('resourceUri');
    }
    expect(tools.find(entry => entry.name === 'load_view')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find(entry => entry.name === 'save_scratchpad')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    // Everything the view changes goes through the content tools, which ChatGPT lets a view call.
    for (const name of ['update_task', 'update_note', 'create_note', 'create_stream_item']) {
      expect(tools.find(entry => entry.name === name)!._meta, name).toMatchObject({ 'openai/widgetAccessible': true });
    }
  });

  it('draws the board as Ri’s columns, and moves a card with the lifecycle’s own commands', async () => {
    const { ship, docs, later } = await seed();
    const q = await import('@/lib/db/queries');
    const maybe = q.createTask({ title: 'Try a podcast', status: 'consider' });
    const client = await assistant();
    const board = await screen<import('./screens').BoardView>(client, { screen: 'board' });
    expect(board.columns.map(column => [column.status, column.items.map(item => item.title).sort()])).toEqual([
      ['consider', ['Try a podcast']],
      ['todo', ['File the taxes', 'Plan the offsite', 'Ship the OAuth sign-in']],
      ['in_progress', ['Write the docs']],
    ]);
    // Consider to Todo, as the view's drag sends it.
    const moved = await client.callTool({ name: 'transition_task', arguments: { id: maybe.id, command: 'move_to_todo', idempotency_key: 'board-1', expected_status_changed_count: board.columns[0].items[0].statusChangedCount } });
    expect(envelope(moved)).toMatchObject({ ok: true, result: { toStatus: 'todo' } });
    const after = await screen<import('./screens').BoardView>(client, { screen: 'board' });
    expect(after.columns[1].items.map(item => item.id)).toContain(maybe.id);
    expect(after.columns[0].items).toEqual([]);
    void ship; void docs; void later;
  });

  it('opens a task in full, with its outcome, body links, subtasks and notes, and edits it against its revision', async () => {
    const { ship } = await seed();
    const q = await import('@/lib/db/queries');
    const note = q.createNote({ title: 'Launch notes', body: 'Ask about the CIMD form.', taskId: ship.id } as Parameters<typeof q.createNote>[0]);
    q.updateTask(ship.id, { outcome: 'ChatGPT connects with one Allow', body: `Steps in [[note:${note.id}]].\n\n- [x] Discovery\n- [ ] Consent` }, { source: 'human' });
    const sub = q.createTask({ title: 'Test on the phone', parentId: ship.id });
    const client = await assistant();
    const view = await screen<Extract<import('./screens').ItemView, { task: unknown }>>(client, { screen: 'item', type: 'task', id: ship.id });
    expect(view.task).toMatchObject({ title: 'Ship the OAuth sign-in', outcome: 'ChatGPT connects with one Allow', area: 'Ri', team: false, parent: null, url: `${BASE}/task/${ship.id}` });
    expect(view.task.body).toContain('- [x] Discovery');
    expect(view.links).toEqual({ [note.id]: { type: 'note', title: 'Launch notes' } });
    expect(view.subtasks.map(task => task.id)).toEqual([sub.id]);
    expect(view.notes.map(entry => entry.title)).toEqual(['Launch notes']);
    const child = await screen<Extract<import('./screens').ItemView, { task: unknown }>>(client, { screen: 'item', type: 'task', id: sub.id });
    expect(child.task.parent).toEqual({ id: ship.id, title: 'Ship the OAuth sign-in' });

    // The editor's save: only what changed, with the revision it drew.
    const saved = await client.callTool({ name: 'update_task', arguments: { id: ship.id, title: 'Ship OAuth sign-in', body: 'Rewritten here', expected_body_revision: view.task.bodyRevision } });
    expect(envelope(saved)).toMatchObject({ ok: true });
    // A second save from the same drawing would replace newer text, so it's refused with Ri's current revision.
    const stale = await client.callTool({ name: 'update_task', arguments: { id: ship.id, body: 'Older words', expected_body_revision: view.task.bodyRevision } });
    expect(envelope(stale)).toMatchObject({ ok: false, error: { code: 'conflict', details: { current: { body: 'Rewritten here', bodyRevision: view.task.bodyRevision + 1 } } } });
    // A subtask from the viewer's field.
    expect(envelope(await client.callTool({ name: 'create_task', arguments: { title: 'Write the FAQ', parentId: ship.id } }))).toMatchObject({ ok: true, result: { parentId: ship.id } });
    expect((await screen<Extract<import('./screens').ItemView, { subtasks: unknown }>>(client, { screen: 'item', type: 'task', id: ship.id })).subtasks).toHaveLength(2);
    expect(await screen(client, { screen: 'item', type: 'task', id: 'gone' })).toEqual({ screen: 'item', type: 'task', missing: true, id: 'gone' });
  });

  it('lists notes newest first, makes one, and opens and edits one in full', async () => {
    const q = await import('@/lib/db/queries');
    q.createNote({ body: '## Groceries\n\nEggs, **milk** and bread' } as Parameters<typeof q.createNote>[0]);
    const client = await assistant();
    const made = envelope(await client.callTool({ name: 'create_note', arguments: { title: 'Trip ideas', body: 'Lisbon in **May**' } }));
    expect(made).toMatchObject({ ok: true });
    const notes = await screen<import('./screens').NotesView>(client, { screen: 'notes' });
    expect(notes.items.map(note => [note.title, note.untitled, note.excerpt])).toEqual([
      ['Trip ideas', false, 'Lisbon in May'],
      ['Groceries', true, 'Eggs, milk and bread'],
    ]);
    const open = await screen<Extract<import('./screens').ItemView, { note: unknown }>>(client, { screen: 'item', type: 'note', id: made.result.id });
    expect(open.note).toMatchObject({ title: 'Trip ideas', body: 'Lisbon in **May**', status: 'active', task: null, url: `${BASE}/note/${made.result.id}` });
    expect(envelope(await client.callTool({ name: 'update_note', arguments: { id: made.result.id, body: 'Lisbon in June', expected_body_revision: open.note.bodyRevision } }))).toMatchObject({ ok: true });
    expect(envelope(await client.callTool({ name: 'update_note', arguments: { id: made.result.id, status: 'archived' } }))).toMatchObject({ ok: true });
    expect((await screen<import('./screens').NotesView>(client, { screen: 'notes' })).items.map(note => note.title)).toEqual(['Groceries']);
  });

  it('searches tasks and notes together, and never the Stream', async () => {
    await seed();
    const q = await import('@/lib/db/queries');
    q.createNote({ title: 'Sign-in research', body: 'How Todoist does OAuth.' } as Parameters<typeof q.createNote>[0]);
    q.createStream({ rawText: 'sign-in thought nobody else should see', source: 'capture' });
    const client = await assistant();
    const found = await screen<import('./screens').SearchView>(client, { screen: 'search', query: 'sign-in' });
    expect(found.tasks.map(task => task.title)).toContain('Ship the OAuth sign-in');
    expect(found.notes.map(note => note.title)).toEqual(['Sign-in research']);
    expect(JSON.stringify(found)).not.toContain('nobody else should see');
    expect(await screen(client, { screen: 'search', query: '  ' })).toEqual({ screen: 'search', query: '', tasks: [], notes: [] });
  });

  it('draws a week of days with each day’s Todo and In progress deadlines, and says when no calendar is connected', async () => {
    await seed();
    const q = await import('@/lib/db/queries');
    const day = (offset: number) => todayLocalDate(new Date(Date.now() + offset * 86_400_000));
    const done = q.createTask({ title: 'Send the invoice', hardDeadline: day(1) });
    q.completeTask(done.id, { meta: { source: 'human' } });
    q.createTask({ title: 'Renew passport', hardDeadline: day(3) });
    const client = await assistant();
    const week = await screen<import('./screens').CalendarView>(client, { screen: 'calendar' });
    expect(week).toMatchObject({ start: day(0), today: day(0), status: 'no_providers' });
    expect(week.days.map(entry => entry.date)).toEqual([0, 1, 2, 3, 4, 5, 6].map(day));
    expect(week.days[0].deadlines.map(task => task.title)).toEqual(['Ship the OAuth sign-in']);
    // Finished work leaves the commitment calendar, as in Ri.
    expect(week.days[1].deadlines).toEqual([]);
    expect(week.days[3].deadlines.map(task => task.title)).toEqual(['Renew passport']);
    const earlier = await screen<import('./screens').CalendarView>(client, { screen: 'calendar', start: day(-7) });
    expect(earlier.days[5].deadlines.map(task => task.title)).toEqual(['File the taxes']);
  });

  it('lets an outside app add to the Stream for Rye, and shows the Stream only to the person in the view', async () => {
    const q = await import('@/lib/db/queries');
    q.createStream({ rawText: 'Call the bank about the card', source: 'capture' });
    const reviewed = q.createStream({ rawText: 'Already sorted', source: 'capture' });
    q.updateStream(reviewed.id, { status: 'reviewed' } as Parameters<typeof q.updateStream>[1]);
    const client = await assistant();
    const captured = envelope(await client.callTool({ name: 'create_stream_item', arguments: { rawText: 'Look into a standing desk' } }));
    expect(captured).toMatchObject({ ok: true, result: { rawText: 'Look into a standing desk', status: 'pending' } });
    const view = await screen<import('./screens').StreamView>(client, { screen: 'stream' });
    expect(view.items.map(item => item.text)).toEqual(['Look into a standing desk', 'Call the bank about the card']);
    expect(view.items[0]).toMatchObject({ media: 'text', proposed: false, cut: false });
    // The model's own tools still can't read it.
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const name of ['list_stream', 'get_stream_item', 'get_scratchpad']) {
      expect(names, name).not.toContain(name);
      await expect(client.callTool({ name, arguments: { id: captured.result.id } }), name).rejects.toThrow(/not found/);
    }
  });

  it('saves the scratchpad from the view, merging another device’s lines rather than losing them', async () => {
    const q = await import('@/lib/db/queries');
    q.saveScratchpad('milk\neggs', '');
    const client = await assistant();
    const pad = await screen<import('./screens').ScratchpadView>(client, { screen: 'scratchpad' });
    expect(pad).toMatchObject({ body: 'milk\neggs', updatedAt: expect.any(String) });
    // Another device adds a line while the view is open.
    q.saveScratchpad('milk\neggs\nbread', 'milk\neggs');
    const saved = (await client.callTool({ name: 'save_scratchpad', arguments: { body: 'call mom\nmilk\neggs', base: pad.body } })).structuredContent as import('./screens').ScratchpadSaved;
    expect(saved).toMatchObject({ merged: true });
    expect(saved.body.split('\n').sort()).toEqual(['bread', 'call mom', 'eggs', 'milk']);
    expect(q.getScratchpad()?.body).toBe(saved.body);
  });
});
