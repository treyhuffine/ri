import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_ID = '11111111-1111-4111-8111-111111111111';
// Provider-owned ids can collide. The ledger must qualify identity by source.
const CODEX_ID = CLAUDE_ID;

describe('external agent imports', () => {
  let root: string;
  let claudeHome: string;
  let codexHome: string;
  let projectOne: string;
  let projectTwo: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-agent-import-'));
    claudeHome = path.join(root, 'claude');
    codexHome = path.join(root, 'codex');
    projectOne = path.join(root, 'project-one');
    projectTwo = path.join(root, 'project-two');
    fs.mkdirSync(projectOne, { recursive: true });
    fs.mkdirSync(projectTwo, { recursive: true });
    fs.mkdirSync(path.join(claudeHome, 'projects', '-project-one'), { recursive: true });
    fs.mkdirSync(path.join(codexHome, 'sessions', '2026', '01', '02'), { recursive: true });

    const env = {
      CLAUDE_CONFIG_DIR: claudeHome,
      CODEX_HOME: codexHome,
      RI_ROOT: path.join(root, 'ri-root'),
      RI_DB_PATH: path.join(root, 'ri.db'),
      RI_MIRROR_DISABLED: '1',
    };
    for (const [key, value] of Object.entries(env)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }

    writeJsonl(path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`), [
      {
        type: 'user',
        uuid: 'claude-user-1',
        sessionId: CLAUDE_ID,
        cwd: projectOne,
        gitBranch: 'feature/claude',
        timestamp: '2026-01-01T10:00:00.000Z',
        isSidechain: false,
        message: { role: 'user', content: 'Build the import screen' },
      },
      { type: 'ai-title', sessionId: CLAUDE_ID, aiTitle: 'Import screen work' },
      {
        type: 'assistant',
        uuid: 'claude-assistant-1',
        sessionId: CLAUDE_ID,
        cwd: projectOne,
        timestamp: '2026-01-01T10:00:01.000Z',
        message: {
          id: 'msg_claude_1',
          role: 'assistant',
          content: [
            { type: 'text', text: 'I will inspect the app.' },
            { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'package.json' } },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'claude-tool-result-1',
        sessionId: CLAUDE_ID,
        cwd: projectOne,
        timestamp: '2026-01-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '{}' }],
        },
      },
      {
        type: 'assistant',
        uuid: 'claude-assistant-2',
        sessionId: CLAUDE_ID,
        cwd: projectOne,
        timestamp: '2026-01-01T10:00:03.000Z',
        message: {
          id: 'msg_claude_2',
          role: 'assistant',
          content: [{ type: 'text', text: 'The screen is ready.' }],
        },
      },
    ]);

    writeJsonl(
      path.join(codexHome, 'sessions', '2026', '01', '02', `rollout-2026-01-02T11-00-00-${CODEX_ID}.jsonl`),
      [
        {
          timestamp: '2026-01-02T11:00:00.000Z',
          type: 'session_meta',
          payload: {
            id: CODEX_ID,
            cwd: projectTwo,
            timestamp: '2026-01-02T11:00:00.000Z',
            git: { branch: 'feature/codex' },
          },
        },
        {
          timestamp: '2026-01-02T11:00:00.500Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<environment_context><cwd>ignored</cwd></environment_context>' }],
          },
        },
        {
          timestamp: '2026-01-02T11:00:01.000Z',
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Add Codex import support' },
        },
        {
          timestamp: '2026-01-02T11:00:02.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Codex import is ready.' }],
          },
        },
      ],
    );
    writeJsonl(path.join(codexHome, 'session_index.jsonl'), [
      { id: CODEX_ID, thread_name: 'Codex import work', updated_at: '2026-01-02T11:00:02.000Z' },
    ]);
    vi.resetModules();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const dbModule = await import('@/lib/db');
    dbModule.resetDb();
    for (const key of Object.keys(savedEnv)) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
    vi.resetModules();
  });

  it('discovers both stores and imports each transcript exactly once', async () => {
    const importer = await import('./external-agents');
    const firstScan = await importer.discoverExternalAgentSessions();

    expect(firstScan.sources.claude).toMatchObject({ available: true, found: 1, imported: 0 });
    expect(firstScan.sources.codex).toMatchObject({ available: true, found: 1, imported: 0 });
    expect(firstScan.projects).toHaveLength(2);
    const candidates = firstScan.projects.flatMap((project) => project.sessions);
    expect(candidates.find((candidate) => candidate.source === 'claude')?.label).toBe('Import screen work');
    expect(candidates.find((candidate) => candidate.source === 'codex')?.label).toBe('Codex import work');

    const result = await importer.importExternalAgentSessions(candidates.map((candidate) => candidate.key));
    expect(result).toMatchObject({
      importedSessions: 2,
      importedEvents: 7,
      createdWorkspaces: 2,
      skippedSessions: 0,
      failures: [],
    });

    const { importProgress } = await import('./progress');
    expect(importProgress()).toEqual({ running: null, last: { imported: 2, missed: 0 } });

    const q = await import('@/lib/db/queries');
    // Drawn with its initials: a dot per tool made every agent look the same.
    expect(q.listWorkspaces({ status: 'active' }).map((agent) => agent.emoji)).toEqual([null, null]);
    const sessions = q.listChatSessions({ type: 'execution' });
    expect(sessions).toHaveLength(2);
    // Active, not archived. An import you can't see in the workspace tree is
    // an import you can only reach by guessing a search term.
    expect(sessions.every((session) => session.status === 'active')).toBe(true);
    expect(sessions.every((session) => session.archivedAt === null)).toBe(true);
    expect(sessions.every((session) => session.surfaceKind === 'imported_agent')).toBe(true);
    // And the execution the chat hangs off has to agree — the workspace tree
    // reads the execution's status, the chat lists read the session's, so a
    // half-archived pair is invisible in exactly one of the two places.
    const executionRows = sessions.map((session) => q.getExecution(session.executionId!));
    expect(executionRows.every((row) => row?.status === 'active')).toBe(true);
    expect(executionRows.every((row) => row?.archivedAt === null)).toBe(true);

    const claudeSession = sessions.find((session) => session.surfaceRef === 'claude')!;
    expect(claudeSession.externalSessionId).toBeNull();
    expect(claudeSession.externalProviderType).toBeNull();
    const claudeEvents = q.listChatEvents(claudeSession.id, { limit: 50 });
    expect(claudeEvents.map((event) => event.source)).toEqual([
      'user',
      'agent',
      'tool_call',
      'tool_result',
      'agent',
    ]);
    expect(claudeEvents[0]?.content).toBe('Build the import screen');

    const codexSession = sessions.find((session) => session.surfaceRef === 'codex')!;
    expect(q.listChatEvents(codexSession.id, { limit: 50 }).map((event) => event.source)).toEqual(['user', 'agent']);

    const second = await importer.importExternalAgentSessions(candidates.map((candidate) => candidate.key));
    expect(second).toMatchObject({
      importedSessions: 0,
      syncedSessions: 2,
      syncedEvents: 0,
      skippedSessions: 0,
      failures: [],
    });
    expect(q.listChatSessions({ type: 'execution' })).toHaveLength(2);

    fs.appendFileSync(path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`), `${JSON.stringify({
      type: 'assistant',
      uuid: 'claude-assistant-3',
      sessionId: CLAUDE_ID,
      cwd: projectOne,
      timestamp: '2026-01-01T10:00:04.000Z',
      message: {
        id: 'msg_claude_3',
        role: 'assistant',
        content: [{ type: 'text', text: 'Synced after the initial import.' }],
      },
    })}\n`);
    const sync = await importer.importExternalAgentSessions([
      candidates.find((candidate) => candidate.source === 'claude')!.key,
    ]);
    expect(sync).toMatchObject({ syncedSessions: 1, syncedEvents: 1, failures: [] });
    expect(q.listChatEvents(claudeSession.id, { limit: 50 }).at(-1)?.content)
      .toBe('Synced after the initial import.');

    const claudeTranscriptPath = path.join(
      claudeHome,
      'projects',
      '-project-one',
      `${CLAUDE_ID}.jsonl`,
    );
    fs.appendFileSync(claudeTranscriptPath, `${JSON.stringify({
      type: 'ai-title',
      sessionId: CLAUDE_ID,
      aiTitle: 'Filtered bookkeeping tail',
    })}\n`);
    const filteredTailSync = await importer.importExternalAgentSessions([
      candidates.find((candidate) => candidate.source === 'claude')!.key,
    ]);
    expect(filteredTailSync).toMatchObject({ syncedSessions: 1, syncedEvents: 0, failures: [] });
    expect(q.getExternalSessionImportBySource('claude', CLAUDE_ID)?.syncOffset)
      .toBe(fs.statSync(claudeTranscriptPath).size);

    const secondScan = await importer.discoverExternalAgentSessions();
    expect(secondScan.sources.claude.imported).toBe(1);
    expect(secondScan.sources.codex.imported).toBe(1);
    expect(secondScan.sources.opencode).toMatchObject({ available: false, found: 0, imported: 0 });
  }, 15_000);

  it("leaves out chats that ran in the home's own folder, which are Ri's background work", async () => {
    const homeRoot = process.env.RI_ROOT!;
    fs.mkdirSync(homeRoot, { recursive: true });
    const homeId = '22222222-2222-4222-8222-222222222222';
    const dir = path.join(claudeHome, 'projects', '-ri-root');
    fs.mkdirSync(dir, { recursive: true });
    writeJsonl(path.join(dir, `${homeId}.jsonl`), [
      {
        type: 'user',
        uuid: 'home-user-1',
        sessionId: homeId,
        cwd: homeRoot,
        timestamp: '2026-01-03T10:00:00.000Z',
        isSidechain: false,
        message: { role: 'user', content: 'You are the context-gathering step in a task-prioritization pipeline' },
      },
    ]);
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    expect(scan.projects.map((p) => p.cwd)).not.toContain(homeRoot);
    expect(scan.projects.flatMap((p) => p.sessions).some((s) => s.externalSessionId === homeId)).toBe(false);
    expect(scan.sources.claude.found).toBe(1);
  });

  it('keeps an import read-only until it is taken over: dispatch refuses it, whoever sends', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions).find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);
    const q = await import('@/lib/db/queries');
    const { isImportMirror } = await import('@/lib/import/mirror');
    const chat = q.listChatSessions({ type: 'execution' }).find((session) => session.surfaceRef === 'claude')!;
    expect(isImportMirror(chat)).toBe(true);

    // The path the coordinator found: a send into the import would start a
    // blank provider session under a transcript it never saw.
    const { dispatch } = await import('@/lib/executor/adapter');
    await expect(dispatch(chat.id, 'Hello')).rejects.toThrow(/can only be read here/);
    expect(q.listRuns({}).filter((run) => run.chatSessionId === chat.id)).toHaveLength(0);

    importer.takeOverImportedSession(chat.id);
    expect(isImportMirror(q.getChatSession(chat.id)!)).toBe(false);
  });

  it('treats an app-spawned live session as already present, never re-importing it', async () => {
    const q = await import('@/lib/db/queries');
    const importer = await import('./external-agents');

    // A chat the app spawned itself binds the provider session id straight onto
    // chat_sessions and writes NO external_session_imports ledger row. The
    // ledger-only dedup used to miss these, so the same transcript scanned back
    // off disk as foreign and reappeared in the launcher's Import tab.
    const workspace = q.createWorkspace({
      name: 'project-one',
      cwd: projectOne,
      emoji: '🟠',
      attachments: [],
      isGit: false,
      baseBranch: null,
      remoteName: null,
      worktreeRoot: null,
      areaId: null,
      status: 'active',
      archivedAt: null,
    });
    const liveChat = q.createChatSession({
      harness: 'claude',
      type: 'execution',
      surfaceKind: 'live',
      surfaceRef: 'claude',
      label: 'Live claude chat',
      workspaceId: workspace.id,
      externalSessionId: CLAUDE_ID,
    });
    expect(liveChat.externalProviderType).toBe('claude');
    expect(q.listExternalSessionImports()).toHaveLength(0);

    // Discovery dedups it against the live binding, not just the import ledger.
    // imported=true is exactly the flag the launcher filters on, so it never
    // reaches the Import tab. The unrelated codex transcript stays importable.
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    expect(claude).toMatchObject({
      imported: true,
      importStatus: 'current',
      chatSessionId: liveChat.id,
    });
    expect(scan.sources.claude).toMatchObject({ found: 1, imported: 1 });
    expect(scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'codex'))
      .toMatchObject({ imported: false });

    // Even if that key is submitted anyway (the Settings sync button posts it
    // straight to import), it resolves to the owning chat instead of forking a
    // duplicate immutable import.
    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result).toMatchObject({
      importedSessions: 0,
      syncedSessions: 0,
      skippedSessions: 1,
      failures: [],
    });
    expect(result.sessions).toEqual([{ key: claude.key, chatSessionId: liveChat.id }]);
    // No immutable-import chat was minted: the single live session is all there is.
    expect(q.listChatSessions({ type: 'execution' })).toHaveLength(1);
    expect(q.listExternalSessionImports()).toHaveLength(0);
  });

  it('replays a same-or-larger rewrite when the imported prefix changed', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);

    const q = await import('@/lib/db/queries');
    const session = q.listChatSessions({ type: 'execution' })
      .find((candidate) => candidate.surfaceRef === 'claude')!;
    q.insertChatEvent({
      sessionId: session.id,
      role: 'user',
      source: 'user',
      content: 'Ri-only note',
    });

    const transcriptPath = path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`);
    const records = fs.readFileSync(transcriptPath, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const first = records[0] as { message: { content: string } };
    first.message.content = 'Rewritten source prompt';
    records.push({
      type: 'assistant',
      uuid: 'claude-rewrite-assistant',
      sessionId: CLAUDE_ID,
      cwd: projectOne,
      timestamp: '2026-01-01T10:00:05.000Z',
      message: {
        id: 'msg_claude_rewrite',
        role: 'assistant',
        content: [{ type: 'text', text: 'Replacement transcript complete.' }],
      },
    });
    writeJsonl(transcriptPath, records);

    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result).toMatchObject({ syncedSessions: 1, syncedEvents: 6, failures: [] });
    const contents = q.listChatEvents(session.id, { limit: 50 }).map((event) => event.content);
    expect(contents).toContain('Rewritten source prompt');
    expect(contents).not.toContain('Build the import screen');
    expect(contents).toContain('Replacement transcript complete.');
    expect(contents).toContain('Ri-only note');
  });

  it('does not commit staged file events when the source changes during the read', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);

    const q = await import('@/lib/db/queries');
    const session = q.listChatSessions({ type: 'execution' })
      .find((candidate) => candidate.surfaceRef === 'claude')!;
    const beforeContents = q.listChatEvents(session.id, { limit: 50 }).map((event) => event.content);
    fs.appendFileSync(path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`), `${JSON.stringify({
      type: 'assistant',
      uuid: 'claude-unstable-assistant',
      sessionId: CLAUDE_ID,
      cwd: projectOne,
      timestamp: '2026-01-01T10:00:06.000Z',
      message: {
        id: 'msg_claude_unstable',
        role: 'assistant',
        content: [{ type: 'text', text: 'Must not commit yet.' }],
      },
    })}\n`);

    // The transcript is written to while the sync reads it: after the parse
    // has passed the appended line, another lands.
    const agentex = await import('@agentex/agent');
    const history = agentex.getProvider('claude').localHistory!;
    const read = history.read.bind(history);
    vi.spyOn(history, 'read').mockImplementation(async function* (...args) {
      for await (const item of read(...args)) {
        yield item;
        fs.appendFileSync(path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`), '\n');
      }
    });

    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result.syncedSessions).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(q.listChatEvents(session.id, { limit: 50 }).map((event) => event.content))
      .toEqual(beforeContents);
    expect(q.getExternalSessionImportBySource('claude', CLAUDE_ID)?.status).toBe('error');
  });

  it('fully verifies a legacy file checkpoint that has no prefix hash', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);

    const q = await import('@/lib/db/queries');
    const ledger = q.getExternalSessionImportBySource('claude', CLAUDE_ID)!;
    q.updateExternalSessionImport(ledger.id, { sourceContentSha256: null });

    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result).toMatchObject({ syncedSessions: 1, syncedEvents: 5, failures: [] });
    expect(q.getExternalSessionImportBySource('claude', CLAUDE_ID)?.sourceContentSha256)
      .toMatch(/^[0-9a-f]{64}$/);
  });

  it('imports a transcript far larger than one commit window', async () => {
    const transcriptPath = path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`);
    appendBulkRecords(transcriptPath, projectOne, 0, BULK_RECORDS);

    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    const result = await importer.importExternalAgentSessions([claude.key]);

    // Two events per bulk line (a text block plus a tool call) on top of the
    // five baseline events. A window that closed mid-line would drop the
    // line's remaining events and come up short here.
    expect(result).toMatchObject({
      importedSessions: 1,
      importedEvents: 5 + BULK_RECORDS * 2,
      failures: [],
    });

    const q = await import('@/lib/db/queries');
    const session = q.listChatSessions({ type: 'execution' })
      .find((candidate) => candidate.surfaceRef === 'claude')!;
    const events = q.listChatEvents(session.id, { limit: 5_000 });
    expect(events).toHaveLength(5 + BULK_RECORDS * 2);
    expect(events.at(-1)?.toolName).toBe('Read');
    expect(events.at(-2)?.content).toContain(`bulk ${BULK_RECORDS - 1} `);

    const ledger = q.getExternalSessionImportBySource('claude', CLAUDE_ID)!;
    expect(ledger.status).toBe('current');
    expect(ledger.syncOffset).toBe(fs.statSync(transcriptPath).size);
    expect(ledger.sourceSize).toBe(fs.statSync(transcriptPath).size);

    // Re-syncing a fully imported transcript is a no-op, not a re-insert.
    const again = await importer.importExternalAgentSessions([claude.key]);
    expect(again).toMatchObject({ syncedSessions: 1, syncedEvents: 0, failures: [] });
    expect(q.listChatEvents(session.id, { limit: 5_000 })).toHaveLength(5 + BULK_RECORDS * 2);
  }, 60_000);

  it('resumes from the last committed window when a long read fails partway', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);

    const q = await import('@/lib/db/queries');
    const session = q.listChatSessions({ type: 'execution' })
      .find((candidate) => candidate.surfaceRef === 'claude')!;
    const transcriptPath = path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`);
    const syncedOffset = q.getExternalSessionImportBySource('claude', CLAUDE_ID)!.syncOffset;
    appendBulkRecords(transcriptPath, projectOne, 0, BULK_RECORDS);

    const agentex = await import('@agentex/agent');
    const history = agentex.getProvider('claude').localHistory!;
    const read = history.read.bind(history);
    const cutoff = syncedOffset + 4 * 1024 * 1024;
    vi.spyOn(history, 'read').mockImplementation(async function* (...args) {
      for await (const yielded of read(...args)) {
        if (yielded.nextOffset > cutoff) throw new Error('transcript read interrupted');
        yield yielded;
      }
    });

    const failed = await importer.importExternalAgentSessions([claude.key]);
    expect(failed.syncedSessions).toBe(0);
    expect(failed.failures).toHaveLength(1);

    const partial = q.getExternalSessionImportBySource('claude', CLAUDE_ID)!;
    expect(partial.status).toBe('error');
    // The work already read is durable, and the ledger describes exactly the
    // prefix it committed rather than the whole file.
    expect(partial.syncOffset).toBeGreaterThan(syncedOffset);
    expect(partial.syncOffset).toBeLessThan(fs.statSync(transcriptPath).size);
    expect(partial.sourceSize).toBe(partial.syncOffset);
    const partialEvents = q.listChatEvents(session.id, { limit: 5_000 }).length;
    expect(partialEvents).toBeGreaterThan(5);
    expect(partialEvents).toBeLessThan(5 + BULK_RECORDS * 2);

    // A failed sync surfaces as an error. Were the process to die instead of
    // throwing, the ledger would keep the last window's 'current' — and the
    // short prefix still has to read as an available update, never as synced.
    q.updateExternalSessionImport(partial.id, { status: 'current', lastError: null });
    const partialScan = await importer.discoverExternalAgentSessions();
    expect(partialScan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')?.importStatus).toBe('changed');

    vi.restoreAllMocks();
    const resumed = await importer.importExternalAgentSessions([claude.key]);
    expect(resumed).toMatchObject({ syncedSessions: 1, failures: [] });
    expect(resumed.syncedEvents).toBe(5 + BULK_RECORDS * 2 - partialEvents);
    // Resumed, not replayed: the prefix hash proved the committed bytes still
    // matched, so nothing was re-read and nothing was duplicated.
    expect(q.listChatEvents(session.id, { limit: 5_000 })).toHaveLength(5 + BULK_RECORDS * 2);
    expect(q.getExternalSessionImportBySource('claude', CLAUDE_ID)?.syncOffset)
      .toBe(fs.statSync(transcriptPath).size);
  }, 60_000);

  it('never commits a window of a transcript replaced partway through a long read', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    await importer.importExternalAgentSessions([claude.key]);

    const q = await import('@/lib/db/queries');
    const session = q.listChatSessions({ type: 'execution' })
      .find((candidate) => candidate.surfaceRef === 'claude')!;
    const transcriptPath = path.join(claudeHome, 'projects', '-project-one', `${CLAUDE_ID}.jsonl`);
    const syncedOffset = q.getExternalSessionImportBySource('claude', CLAUDE_ID)!.syncOffset;
    appendBulkRecords(transcriptPath, projectOne, 0, BULK_RECORDS);
    // The harness rewrites it atomically, same size, before the first window
    // commits: the parser holds the old file, a reopened path is the new one.
    const rewritten = fs.readFileSync(transcriptPath, 'utf8').replace(/bulk /g, 'next ');

    const agentex = await import('@agentex/agent');
    const history = agentex.getProvider('claude').localHistory!;
    const read = history.read.bind(history);
    let replaced = false;
    vi.spyOn(history, 'read').mockImplementation(async function* (...args) {
      for await (const yielded of read(...args)) {
        yield yielded;
        if (!replaced && yielded.nextOffset > syncedOffset + 256 * 1024) {
          replaced = true;
          fs.writeFileSync(`${transcriptPath}.new`, rewritten);
          fs.renameSync(`${transcriptPath}.new`, transcriptPath);
        }
      }
    });

    const failed = await importer.importExternalAgentSessions([claude.key]);
    expect(replaced).toBe(true);
    expect(failed.failures).toHaveLength(1);

    vi.restoreAllMocks();
    const resumed = await importer.importExternalAgentSessions([claude.key]);
    expect(resumed.failures).toEqual([]);
    const contents = q.listChatEvents(session.id, { limit: 5_000 }).map((event) => event.content ?? '');
    expect(contents.filter((c) => c.includes('bulk '))).toEqual([]);
    expect(contents.filter((c) => c.includes('next '))).toHaveLength(BULK_RECORDS);
  }, 60_000);

  it('never imports a file through a project folder relinked after discovery', async () => {
    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;

    // Another folder holds a file under the same name that nobody chose.
    const projectDir = path.join(claudeHome, 'projects', '-project-one');
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    writeJsonl(path.join(elsewhere, `${CLAUDE_ID}.jsonl`), [{
      type: 'user',
      uuid: 'private-user-1',
      sessionId: CLAUDE_ID,
      cwd: projectOne,
      timestamp: '2026-01-01T10:00:00.000Z',
      isSidechain: false,
      message: { role: 'user', content: 'private body never selected' },
    }]);
    // Discovery finds the real transcript, then the project folder is swapped
    // for a link to that other folder before the import reads it.
    const agentex = await import('@agentex/agent');
    const history = agentex.getProvider('claude').localHistory!;
    const discover = history.discover.bind(history);
    vi.spyOn(history, 'discover').mockImplementation(async function* (...args) {
      yield* discover(...args);
      if (!fs.lstatSync(projectDir).isSymbolicLink()) {
        fs.renameSync(projectDir, `${projectDir}-original`);
        fs.symlinkSync(elsewhere, projectDir);
      }
    });

    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result.importedSessions).toBe(0);
    const q = await import('@/lib/db/queries');
    const contents = q.listChatSessions({ type: 'execution' })
      .flatMap((session) => q.listChatEvents(session.id, { limit: 50 }).map((event) => event.content));
    expect(contents).not.toContain('private body never selected');
  });

  it('cleans up a new workspace and skeleton when the first read fails', async () => {
    const agentex = await import('@agentex/agent');
    const history = agentex.getProvider('claude').localHistory!;
    vi.spyOn(history, 'read').mockImplementation(async function* () {
      throw new Error('broken transcript');
    });

    const importer = await import('./external-agents');
    const scan = await importer.discoverExternalAgentSessions();
    const claude = scan.projects.flatMap((project) => project.sessions)
      .find((candidate) => candidate.source === 'claude')!;
    const result = await importer.importExternalAgentSessions([claude.key]);
    expect(result).toMatchObject({ importedSessions: 0, createdWorkspaces: 0 });
    expect(result.failures).toHaveLength(1);

    const q = await import('@/lib/db/queries');
    expect(q.listChatSessions({ type: 'execution' })).toHaveLength(0);
    expect(q.listExternalSessionImports()).toHaveLength(0);
    expect(q.listWorkspaces({ status: 'active' })).toHaveLength(0);
    expect(q.listWorkspaces({ status: 'archived' })).toHaveLength(0);
  });
});

function writeJsonl(filePath: string, records: Record<string, unknown>[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
}

// Enough transcript to span several commit windows once normalized: each
// record carries ~24KB of text and normalizes into two events that both keep a
// copy of the raw record.
const BULK_RECORDS = 300;
const BULK_TEXT_BYTES = 24_000;

function appendBulkRecords(
  filePath: string,
  cwd: string,
  startIndex: number,
  count: number,
): void {
  const lines: string[] = [];
  for (let offset = 0; offset < count; offset++) {
    const index = startIndex + offset;
    lines.push(JSON.stringify({
      type: 'assistant',
      uuid: `claude-bulk-${index}`,
      sessionId: CLAUDE_ID,
      cwd,
      timestamp: new Date(Date.UTC(2026, 0, 2, 0, 0, index)).toISOString(),
      message: {
        id: `msg_bulk_${index}`,
        role: 'assistant',
        content: [
          { type: 'text', text: `bulk ${index} ${'x'.repeat(BULK_TEXT_BYTES)}` },
          { type: 'tool_use', id: `bulk-tool-${index}`, name: 'Read', input: { file_path: `file-${index}.ts` } },
        ],
      },
    }));
  }
  fs.appendFileSync(filePath, `${lines.join('\n')}\n`);
}
