import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Exercise the authenticated server-owned write endpoint while keeping the test
// self-contained. Preserve real serverFetch non-2xx error semantics.
vi.mock('./server-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('./server-client')>();
  return { ...original, serverFetch: async (target: string, init: RequestInit = {}) => {
    const handler = target === '/results/reports'
      ? (await import('@/app/api/results/reports/route')).POST
      : target === '/results/review-reports'
        ? (await import('@/app/api/results/review-reports/route')).POST : null;
    if (!handler) throw new Error(`Unexpected result test server path: ${target}`);
    const response = await handler(new Request(`http://localhost/api${target}`, init));
    if (!response.ok) throw new original.ServerResponseError(response.status, await response.text(), `Result endpoint returned ${response.status}`);
    return response.json();
  } };
});

describe('signed handoff action surface', () => {
  let root: string;
  const saved = new Map<string, string | undefined>();
  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-result-actions-'));
    for (const key of ['RI_ROOT', 'RI_DB_PATH', 'RI_MIRROR_DISABLED']) saved.set(key, process.env[key]);
    process.env.RI_ROOT = root;
    process.env.RI_DB_PATH = path.join(root, 'data.db');
    process.env.RI_MIRROR_DISABLED = '1';
    vi.resetModules();
    const { writeAuthConfig } = await import('@/lib/auth/config-file');
    writeAuthConfig({ localToken: 'result-actions-test-token' });
  });
  afterEach(async () => {
    const { resetDb } = await import('@/lib/db');
    resetDb();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('makes handoff links available to the originating chat picker even without a saved diff', async () => {
    const q = await import('@/lib/db/queries');
    const { runAction } = await import('./dispatch');
    const session = q.createChatSession({ harness: 'codex', type: 'coordinator', userId: 'local' });
    const ctx = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const report = await runAction('report_result', {
      request_id: 'pull-links', body: 'Review both changes.',
      links: ['Calendar', 'Web'].map(label => ({ kind: 'url', label, url: 'https://github.com/example/' + label + '/pull/7' })),
    }, ctx);
    expect(report.error).toBeUndefined();
    expect(q.chatChanges(session.id).map(row => row.repo).sort()).toEqual(['example/calendar', 'example/web']);
    expect(q.chatChanges('unrelated')).toEqual([]);
  });

  it('reviews the delivered commits independently of the chat folder, retries, and later pushes', async () => {
    const { execFileSync } = await import('node:child_process');
    const q = await import('@/lib/db/queries');
    const { runAction } = await import('./dispatch');
    const { captureWorkResultReviewScope, buildWorkResultReviewBrief } = await import('@/lib/work-results/runtime');
    const repo = path.join(root, 'project');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('commit', '--allow-empty', '-qm', 'Base');
    const base_sha = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'feature');
    fs.writeFileSync(path.join(repo, 'change.txt'), 'delivered');
    git('add', 'change.txt');
    git('commit', '-qm', 'Feature');
    const head_sha = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'unrelated'), 'another chat');
    const ws = q.createWorkspace({ name: 'Project', cwd: repo, isGit: true });
    const session = q.createChatSession({ harness: 'codex', type: 'coordinator', userId: 'local', workspaceId: ws.id });
    const ctx = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const change = { repo: 'project', branch: 'feature', head_sha, base_sha };
    const input = { request_id: 'pin', body: 'Delivered', details: 'Check the feature', changes: [change] };
    const first = await runAction('report_result', input, ctx);
    expect(first.error).toBeUndefined();
    const id = (first.result as { result_id: string }).result_id;
    const detail = q.getWorkResult(id)!;
    expect(detail.result.codeRevision).toBeNull();
    expect(detail.result.walkthrough?.changes).toMatchObject([{ headSha: head_sha, baseSha: base_sha }]);
    const name = path.join(root, 'attachments', detail.result.attachments![0].fileName);
    expect(fs.readFileSync(name, 'utf8')).toContain('+delivered');
    git('branch', '-f', 'feature', base_sha);
    expect((await runAction('report_result', input, ctx)).result).toMatchObject({ idempotent_replay: true });
    expect((await runAction('report_result', { ...input, request_id: 'stale' }, ctx)).error?.code).toBe('conflict');
    const scope = await captureWorkResultReviewScope(detail);
    expect(scope.requested.repository).toBeNull();
    expect(scope.observed?.drift).toBe(false);
    const brief = buildWorkResultReviewBrief(detail, scope);
    expect(brief).toContain(head_sha);
    expect(brief).toContain('Check the feature');
    fs.writeFileSync(name, Buffer.alloc(fs.statSync(name).size));
    expect((await captureWorkResultReviewScope(detail)).observed?.drift).toBe(true);
  }, 30000);

  it('gates discovery and rejects stale calls, but keeps reads and committed retries available', async () => {
    const { discoverableResultActions } = await import('./result-actions');
    const { runAction } = await import('./dispatch');
    const gates = await import('@/lib/work-results/capabilities');
    const q = await import('@/lib/db/queries');
    // On until turned off: a fresh Home offers every action.
    expect(discoverableResultActions().map((action) => action.name)).toEqual(['get_handoff_context', 'report_result', 'get_result', 'list_results', 'request_result_review', 'report_result_review']);
    gates.setWorkResultCapabilities({ handoffsEnabled: false });
    expect(discoverableResultActions()).toEqual([]);
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator', userId: 'local' });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const input = { request_id: 'one', body: 'Useful research findings.' };
    expect((await runAction('report_result', input, context)).error?.code).toBe('unsupported');
    gates.setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: false });
    expect(discoverableResultActions().map((action) => action.name)).toEqual(['get_handoff_context', 'report_result', 'get_result', 'list_results']);
    const created = await runAction('report_result', input, context);
    expect(created.ok).toBe(true);
    const id = (created.result as { result_id: string }).result_id;
    expect(q.listChatEvents(session.id).filter((event) => event.source === 'work_result')).toHaveLength(1);
    gates.setWorkResultCapabilities({ handoffsEnabled: false });
    expect(discoverableResultActions()).toEqual([]);
    expect((await runAction('report_result', input, context)).ok).toBe(true);
    expect((await runAction('get_result', { id }, context)).ok).toBe(true);
    expect((await runAction('report_result', { ...input, request_id: 'two' }, context)).error?.code).toBe('unsupported');
    expect((await runAction('report_result', { ...input, body: 'Changed content.' }, context)).error?.code).toBe('conflict');
    expect((await runAction('report_result', input, { remote: false })).error?.code).toBe('unsupported');
  });

  it('opens a saved Try it target after the chat finishes and again after idle eviction', async () => {
    const { runAction } = await import('./dispatch');
    const q = await import('@/lib/db/queries');
    const api = await import('@/lib/server/operations/results');
    const { getSupervisor } = await import('@/lib/preview/supervisor');
    const { idleEvictSweep } = await import('@/lib/preview/service');
    const startCommand = `node -e "require('http').createServer((req,res)=>res.end('demo ' + req.url)).listen(process.env.PORT)"`;
    const workspace = q.createWorkspace({ name: 'Handoff App', cwd: root, isGit: false, startCommand });
    const execution = q.createExecution({ workspaceId: workspace.id });
    const session = q.createChatSession({ type: 'execution', harness: 'claude', executionId: execution.id });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const guidance = await runAction('get_handoff_context', {}, context);
    const { preview } = guidance.result as { preview: Record<string, string> };
    expect(preview).toEqual({ kind: 'preview', label: 'Open preview', preview_target_id: 'current' });
    expect(q.getPreviewTarget(execution.id)).toBeUndefined();
    const page = '/tasks?view=day';
    const input = { request_id: 'app', body: 'Try the new calendar.', try_it: [{ ...preview, path: page }] };
    for (const path of ['//example.org', '/\\example.org', 'https://example.org', '/\n/example.org']) {
      expect((await runAction('report_result', { ...input, try_it: [{ ...preview, path }] }, context)).error?.code).toBe('invalid_params');
    }
    const created = await runAction('report_result', input, context);
    expect(created.ok, JSON.stringify(created.error)).toBe(true);
    const id = (created.result as { result_id: string }).result_id;
    const target = q.getPreviewTarget(execution.id)!;
    expect(target.port).toBeNull();
    expect(q.getWorkResult(id)?.result.walkthrough?.tryIt).toEqual([{ kind: 'preview', previewTargetId: target.id, label: 'Open preview', path: page }]);
    expect((await runAction('report_result', input, context)).result).toMatchObject({ result_id: id });
    const params = { id, targetId: target.id };
    const url = 'http://localhost/api/results/' + id + '/previews/' + target.id;
    const request = { headers: new Headers(), url, nextUrl: new URL(url), signal: new AbortController().signal };
    expect(await api.openPreview({ ...params, targetId: 'unlisted' }, request)).toMatchObject({ status: 404 });
    const manual = api.saveInput.parse({ requestId: 'page', body: 'Open a specific page', links: [{ kind: 'preview', label: 'Open', previewTargetId: target.id, path: page }] });
    expect(await api.save(manual, request)).toMatchObject({ ok: true });
    expect(await api.save({ ...manual, requestId: 'bad-page', links: [{ kind: 'preview', label: 'Open', previewTargetId: target.id, path: '//other.test' }] }, request)).toMatchObject({ status: 422 });
    expect(await api.preview(params, request)).toMatchObject({ ok: true, data: { serverStatus: 'idle' } });
    expect(getSupervisor().liveKeys()).toEqual([]);
    const beamd = await import('@/lib/preview/beamd/cli');
    const list = vi.spyOn(beamd, 'beamdList').mockResolvedValue([]);
    const close = vi.spyOn(beamd, 'beamdClose').mockResolvedValue({ name: 'handoff-app', removed: true });
    const openTunnel = vi.spyOn(beamd, 'beamdOpen').mockRejectedValue(new Error('Unexpected public tunnel'));
    try {
      const open = async () => {
        const answer = await api.openPreview(params, request);
        if (!answer.ok) throw new Error(JSON.stringify(answer.body));
        expect(answer.data.serverStatus).toBe('running');
        expect(await (await fetch(answer.data.localUrl + page)).text()).toBe('demo ' + page);
        return answer.data.localUrl;
      };
      const [first, second] = await Promise.all([open(), open()]);
      expect(first).toBe(second);
      expect(first).toBe('http://localhost:' + q.getPreviewTarget(execution.id)!.port);
      expect(await idleEvictSweep(-1)).toBe(1);
      expect(await api.preview(params, request)).toMatchObject({ data: { localUrl: null } });
      expect(await open()).toBe(first);
      expect(close).not.toHaveBeenCalled();
      expect(openTunnel).not.toHaveBeenCalled();

      // A reported healthy tunnel can exist with its backend gone. The first
      // remote viewer must bring up a real listener before reusing the URL.
      await getSupervisor().stop(target.id);
      const { writePreviewSettings } = await import('@/lib/preview/settings');
      writePreviewSettings({ activeProvider: 'beamd' });
      const remoteUrl = 'https://handoff-app.example.test';
      const port = q.getPreviewTarget(execution.id)!.port!;
      list.mockImplementation(async () => {
        expect(await (await fetch(first + page)).text()).toBe('demo ' + page);
        return [{ name: target.previewName, url: remoteUrl, port, healthy: true }];
      });
      expect(await api.openPreview({ ...params, remote: true }, request)).toMatchObject({ ok: true, data: { remoteUrl, serverStatus: 'running' } });
      expect(openTunnel).not.toHaveBeenCalled();
      list.mockResolvedValue([{ name: target.previewName, url: remoteUrl, port: port + 1, healthy: true }]);
      expect(await idleEvictSweep(-1)).toBe(1);
      expect(close).not.toHaveBeenCalled();
    } finally {
      await getSupervisor().stopAll();
      list.mockRestore();
      openTunnel.mockRestore();
      close.mockRestore();
    }
  }, 30_000);

  it('does not offer an unconfigured app or bind a target from a different chat', async () => {
    const { runAction } = await import('./dispatch');
    const q = await import('@/lib/db/queries');
    const workspace = q.createWorkspace({ name: 'No command', cwd: root, isGit: false });
    const execution = q.createExecution({ workspaceId: workspace.id });
    const session = q.createChatSession({ type: 'execution', harness: 'claude', executionId: execution.id });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    expect((await runAction('get_handoff_context', {}, context)).result).toMatchObject({ preview: null });
    const other = q.createExecution({ workspaceId: workspace.id });
    const target = q.createPreviewTarget({ executionId: other.id, previewName: 'other' });
    for (const preview_target_id of ['current', target.id]) {
      const input = { request_id: 'unavailable', body: 'Test', try_it: [{ kind: 'preview', label: 'Open', preview_target_id }] };
      expect((await runAction('report_result', input, context)).ok).toBe(false);
    }
    expect(q.getPreviewTarget(execution.id)).toBeUndefined();
  });

  it('saves the parts that make checking quick, and folds a replaced handoff from its event alone', async () => {
    const { runAction } = await import('./dispatch');
    const q = await import('@/lib/db/queries');
    const session = q.createChatSession({ harness: 'codex', type: 'coordinator', userId: 'local' });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const walkthrough = {
      try_it: [{ kind: 'url', label: 'Open locally', url: 'http://localhost:3000/tasks' }],
      steps: [{ step: 'Set Repeat to Weekly', expect: 'Next: Mon Dec 7 appears' }],
      checked: ['Clicked through at phone width'], not_checked: ['The Windows app'],
      next_step: { label: 'Merge PR #81', message: 'Looks good. Merge PR #81.' },
      details: 'Branch `repeat-weekly`.',
    };
    const first = await runAction('report_result', { request_id: 'repeat', title: 'Tasks repeat weekly', body: 'Set Repeat to Weekly.', ...walkthrough }, context);
    expect(first.ok).toBe(true);
    const id = (first.result as { result_id: string }).result_id;
    expect(q.getWorkResult(id)!.result.walkthrough).toEqual({
      tryIt: [{ kind: 'url', label: 'Open locally', url: 'http://localhost:3000/tasks' }],
      steps: [{ step: 'Set Repeat to Weekly', expect: 'Next: Mon Dec 7 appears' }],
      checked: ['Clicked through at phone width'], notChecked: ['The Windows app'],
      nextStep: { label: 'Merge PR #81', message: 'Looks good. Merge PR #81.' }, details: 'Branch `repeat-weekly`.',
    });
    // The same content again is no update, a changed step is.
    expect((await runAction('report_result', { request_id: 'repeat-again', body: 'Set Repeat to Weekly.', title: 'Tasks repeat weekly', supersedes_id: id, ...walkthrough }, context)).error?.code).toBe('conflict');
    const next = await runAction('report_result', { request_id: 'repeat-2', title: 'Tasks repeat weekly', body: 'Set Repeat to Weekly.', supersedes_id: id, ...walkthrough, steps: [{ step: 'Mark it done' }] }, context);
    expect(next.ok).toBe(true);
    const events = q.listChatEvents(session.id).filter((event) => event.source === 'work_result');
    expect(events.map((event) => event.raw)).toEqual([{ resultId: id }, { resultId: (next.result as { result_id: string }).result_id, supersedesId: id }]);
    // The shape `/api/live` takes back from a reconnecting page. Any other makes it scan the whole chat.
    for (const event of events) expect(event.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // A link with credentials is refused wherever it appears.
    expect((await runAction('report_result', { request_id: 'bad', body: 'x', try_it: [{ kind: 'url', label: 'Open', url: 'https://user:pass@example.com' }] }, context)).error?.code).toBe('invalid_params');
    // A handoff with none of the parts stores none.
    const plain = await runAction('report_result', { request_id: 'plain', body: 'Findings.' }, context);
    expect(q.getWorkResult((plain.result as { result_id: string }).result_id)!.result.walkthrough).toBeNull();
  });

  it('saves the calls the agent made and a decision, and refuses a decision that can\'t be answered cleanly', async () => {
    const { runAction } = await import('./dispatch');
    const q = await import('@/lib/db/queries');
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator', userId: 'local' });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const calls = [{ call: 'A dropped plan step leaves its subagent unclaimed', why: 'Instead of guessing its step.' }];
    const decision = {
      question: 'Merge now, or run it live first?',
      options: [
        { label: 'Merge now', detail: 'Tests cover every fix.', message: 'Merge now.', recommended: true },
        { label: 'Run it live first', message: 'Run it live first.' },
      ],
    };
    const saved = await runAction('report_result', { request_id: 'plan-box', title: 'Plan box fixes', body: 'Fixed.', calls, decision }, context);
    expect(saved.ok).toBe(true);
    expect(q.getWorkResult((saved.result as { result_id: string }).result_id)!.result.walkthrough).toEqual({ calls, decision });
    const refused = async (bad: unknown) => (await runAction('report_result', { request_id: `bad-${JSON.stringify(bad).length}`, body: 'x', decision: bad }, context)).error?.code;
    // One option is a next step, two picks aren't a recommendation, and two options with one label can't be told apart.
    expect(await refused({ question: 'Go?', options: [{ label: 'Go', message: 'Go.' }] })).toBe('invalid_params');
    expect(await refused({ ...decision, options: decision.options.map((option) => ({ ...option, recommended: true })) })).toBe('invalid_params');
    expect(await refused({ ...decision, options: decision.options.map((option) => ({ ...option, label: 'Same' })) })).toBe('invalid_params');
  });

  it('confines a background reviewer to its assigned result and completion action', async () => {
    const { runAction } = await import('./dispatch');
    const gates = await import('@/lib/work-results/capabilities');
    const q = await import('@/lib/db/queries');
    gates.setWorkResultCapabilities({ handoffsEnabled: true });
    const target = q.createWorkResult({ userId: 'local', source: 'human' }, { requestId: 'target', body: 'An artifact.' }).result;
    const reviewer = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local', surfaceKind: 'result_review', surfaceRef: 'assigned-review' });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: reviewer.id } };
    expect((await runAction('create_task', { title: 'Forbidden edit' }, context)).error?.code).toBe('unsupported');
    expect((await runAction('get_handoff_context', {}, context)).error?.code).toBe('unsupported');
    expect((await runAction('list_results', {}, context)).error?.code).toBe('unsupported');
    expect((await runAction('get_result', { id: target.id }, context)).error?.code).toBe('unsupported');
  });

  it('replays a committed signed report after source pruning and disable without admitting new work', async () => {
    const { runAction } = await import('./dispatch');
    const gates = await import('@/lib/work-results/capabilities');
    const { writeAuthConfig } = await import('@/lib/auth/config-file');
    const { actorFromSessionCredential, sessionCredential } = await import('./session-credential');
    const { getDb } = await import('@/lib/db');
    const { chatSessions } = await import('@/lib/db/schema');
    const { eq } = await import('drizzle-orm');
    const q = await import('@/lib/db/queries');
    writeAuthConfig({ localToken: 'result-retry-test-token' });
    gates.setWorkResultCapabilities({ handoffsEnabled: true });
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator', userId: 'local' });
    const credential = sessionCredential(session.id)!;
    const input = { request_id: 'durable-retry', body: 'Research findings that survive the conversation.' };
    const created = await runAction('report_result', input, { remote: true, actor: actorFromSessionCredential(credential) });
    expect(created.ok).toBe(true);
    getDb().delete(chatSessions).where(eq(chatSessions.id, session.id)).run();
    gates.setWorkResultCapabilities({ handoffsEnabled: false });
    expect(actorFromSessionCredential(credential)).toBeUndefined();
    expect(actorFromSessionCredential(`${session.id}.forged`, { allowMissing: true })).toBeUndefined();
    const actor = actorFromSessionCredential(credential, { allowMissing: true });
    const replay = await runAction('report_result', input, { remote: true, actor });
    expect(replay.ok).toBe(true);
    expect((replay.result as { result_id: string }).result_id).toBe((created.result as { result_id: string }).result_id);
    expect((replay.result as { idempotent_replay: boolean }).idempotent_replay).toBe(true);
    expect((await runAction('report_result', { ...input, request_id: 'new-after-prune' }, { remote: true, actor })).ok).toBe(false);
    expect(q.listWorkResults()).toHaveLength(1);
  });

  it('enforces assigned reviewer authority across HTTP reads and mutations', async () => {
    const gates = await import('@/lib/work-results/capabilities');
    const { writeAuthConfig } = await import('@/lib/auth/config-file');
    const { sessionCredential, SESSION_CREDENTIAL_HEADER } = await import('./session-credential');
    const q = await import('@/lib/db/queries');
    gates.setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: true });
    writeAuthConfig({ localToken: 'reviewer-http-test-token' });
    const human = { userId: 'local', source: 'human' as const };
    const target = q.createWorkResult(human, { requestId: 'target', body: 'Assigned work.' }).result;
    const privateOther = q.createWorkResult(human, { requestId: 'other', body: 'Other work.' }).result;
    const review = q.createWorkResultAiReview(human, { requestId: 'review', resultId: target.id, brief: 'Inspect this exact work.',
      selection: { harness: 'claude', model: 'opus', variant: null, effort: null },
      scope: { requested: { resultId: target.id, capturedAt: '2026-10-07T00:00:00Z', attachments: [] } },
      provenance: { method: 'fresh_session', independence: 'observed' } }).review;
    const reviewer = q.createChatSession({ harness: 'claude', type: 'coordinator', surfaceKind: 'result_review', surfaceRef: review.id });
    const run = q.createRun({ harness: 'claude', triggerKind: 'manual', chatSessionId: reviewer.id });
    q.linkWorkResultAiReviewRuntime(review.id, { reviewerSessionId: reviewer.id, runId: run.id });
    const headers = { [SESSION_CREDENTIAL_HEADER]: sessionCredential(reviewer.id)! };
    const { GET: getExactResult } = await import('@/app/api/results/[id]/route');
    const { GET: list } = await import('@/app/api/results/route');
    const { POST: decision } = await import('@/app/api/results/[id]/decisions/route');
    const allowed = await getExactResult(new Request(`http://localhost/api/results/${target.id}`, { headers }), { params: Promise.resolve({ id: target.id }) });
    expect(allowed.status).toBe(200);
    const forbidden = await getExactResult(new Request(`http://localhost/api/results/${privateOther.id}`, { headers }), { params: Promise.resolve({ id: privateOther.id }) });
    expect(forbidden.status).toBe(403);
    expect((await list(new Request('http://localhost/api/results', { headers }))).status).toBe(403);
    const acceptance = await decision(new Request(`http://localhost/api/results/${target.id}/decisions`, { method: 'POST', headers,
      body: JSON.stringify({ requestId: 'forbidden-accept', disposition: 'accepted' }) }), { params: Promise.resolve({ id: target.id }) });
    expect(acceptance.status).toBe(403);
    expect(q.getWorkResult(target.id)!.reviews).toEqual([]);
  });

  it('returns clear disabled stale-MCP errors while preserving an exact committed HTTP report replay', async () => {
    const { runAction } = await import('./dispatch');
    const gates = await import('@/lib/work-results/capabilities');
    const { sessionCredential, SESSION_CREDENTIAL_HEADER } = await import('./session-credential');
    const { subscribe, sessionChannel } = await import('@/lib/realtime/bus');
    const q = await import('@/lib/db/queries');
    gates.setWorkResultCapabilities({ handoffsEnabled: true });
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator' });
    const events: unknown[] = [];
    const unsubscribe = subscribe(sessionChannel(session.id), (event) => events.push(event));
    const input = { request_id: 'http-saved', body: 'Saved through the running server.' };
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const created = await runAction('report_result', input, context);
    expect(created.ok).toBe(true);
    expect(events).toHaveLength(1);
    gates.setWorkResultCapabilities({ handoffsEnabled: false });
    const { POST } = await import('@/app/api/home/results/[transport]/route');
    const call = async (arguments_: unknown) => {
      const response = await POST(new Request('http://localhost/api/home/results/mcp', {
        method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_CREDENTIAL_HEADER]: sessionCredential(session.id)! },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'report_result', arguments: arguments_ } }),
      }));
      const message = await response.json() as { result: { content: Array<{ text: string }>; isError: boolean } };
      return { message, envelope: JSON.parse(message.result.content[0].text) as { ok: boolean; result?: { idempotent_replay: boolean }; error?: { code: string; message: string } } };
    };
    try {
      const replay = await call(input);
      expect(replay.envelope.ok).toBe(true);
      expect(replay.envelope.result?.idempotent_replay).toBe(true);
      expect(replay.message.result.isError).toBe(false);
      const { handleUndiscoveredResultCall } = await import('./result-actions');
      const retainedRead = await handleUndiscoveredResultCall(new Request('http://localhost/api/home/mcp', {
        method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_CREDENTIAL_HEADER]: sessionCredential(session.id)! },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_result', arguments: { id: (created.result as { result_id: string }).result_id } } }),
      }));
      const retainedEnvelope = await retainedRead!.json();
      expect(JSON.parse(retainedEnvelope.result.content[0].text).ok).toBe(true);
      const disabled = await call({ ...input, request_id: 'stale-new-call' });
      expect(disabled.envelope.error?.code).toBe('unsupported');
      expect(disabled.envelope.error?.message).toContain('disabled');
      expect(disabled.message.result.isError).toBe(true);
      expect((await call({ ...input, body: 'Changed meaning' })).envelope.error?.code).toBe('conflict');
      expect(events).toHaveLength(1);
      expect(q.listWorkResults()).toHaveLength(1);
    } finally { unsubscribe(); }
  });

  it('rejects contradictory claimed source or actor metadata instead of stripping it', async () => {
    const { runAction } = await import('./dispatch');
    const gates = await import('@/lib/work-results/capabilities');
    const q = await import('@/lib/db/queries');
    gates.setWorkResultCapabilities({ handoffsEnabled: true });
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator' });
    const context = { remote: true, actor: { source: 'ai' as const, sessionId: session.id } };
    const response = await runAction('report_result', { request_id: 'source-claim', body: 'Useful work', source_chat_session_id: 'another-session', actor_source: 'human' }, context);
    expect(response.error?.code).toBe('invalid_params');
    expect(q.listWorkResults()).toEqual([]);
  });

  it('retains selected human Save Markdown verbatim through the HTTP creator and source-pruned retry', async () => {
    const gates = await import('@/lib/work-results/capabilities');
    const q = await import('@/lib/db/queries');
    const { getDb } = await import('@/lib/db');
    const { chatEvents, chatSessions } = await import('@/lib/db/schema');
    const { eq } = await import('drizzle-orm');
    const { POST } = await import('@/app/api/results/route');
    gates.setWorkResultCapabilities({ handoffsEnabled: true });
    const session = q.createChatSession({ harness: 'claude', type: 'coordinator' });
    const body = '    code with significant indentation\n\nA useful explanation.\n\n';
    getDb().insert(chatEvents).values({ id: 'selected-verbatim-output', sessionId: session.id, role: 'assistant', source: 'agent', content: body }).run();
    const input = { requestId: 'verbatim-save', sourceChatSessionId: session.id, sourceEventId: 'selected-verbatim-output', body };
    const save = (value: typeof input) => POST(new Request('http://localhost/api/results', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    }));
    const response = await save(input);
    expect(response.status).toBe(200);
    const created = await response.json() as { resultId: string; replayed: boolean };
    expect(q.getWorkResult(created.resultId)!.result.body).toBe(body);
    const changed = await save({ ...input, requestId: 'trimmed-save', body: body.trim() });
    expect(changed.status).toBe(422);
    expect((await changed.json()).code).toBe('invalid_params');
    getDb().delete(chatSessions).where(eq(chatSessions.id, session.id)).run();
    gates.setWorkResultCapabilities({ handoffsEnabled: false });
    const replay = await save(input);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ resultId: created.resultId, replayed: true });
    expect(q.getWorkResult(created.resultId)!.result.body).toBe(body);
    expect(q.listWorkResults()).toHaveLength(1);
  });
});
