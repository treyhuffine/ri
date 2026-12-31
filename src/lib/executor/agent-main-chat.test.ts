import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * An agent's main chat at spawn (docs/agents-view-spec.md Phase 6): its
 * brief, what it can reach, the git write guard, and the promise that
 * nothing is written into the user's folder. Real database, real folders,
 * real local token. Nothing spawns.
 */

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-agent-main-chat-')));
const FOLDER = path.join(ROOT, 'code', 'ri');
const REFERENCE = path.join(ROOT, 'code', 'api');
const saved = {
  root: process.env.RI_ROOT,
  db: process.env.RI_DB_PATH,
  config: process.env.RI_CONFIG_DIR,
  work: process.env.RI_WORK_DIR,
};
process.env.RI_ROOT = ROOT;
process.env.RI_CONFIG_DIR = path.join(ROOT, '.config');
process.env.RI_WORK_DIR = path.join(ROOT, '.work');
fs.mkdirSync(process.env.RI_CONFIG_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.RI_CONFIG_DIR, 'config.json'), JSON.stringify({ version: 1, localToken: 'tok_main_chat' }));
fs.mkdirSync(FOLDER, { recursive: true });
fs.mkdirSync(REFERENCE, { recursive: true });
fs.writeFileSync(path.join(FOLDER, 'README.md'), '# ri\n');

const TEST_DB = path.join(ROOT, 'data.db');

afterAll(() => {
  for (const [key, value] of [
    ['RI_ROOT', saved.root], ['RI_DB_PATH', saved.db], ['RI_CONFIG_DIR', saved.config], ['RI_WORK_DIR', saved.work],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  process.env.RI_DB_PATH = TEST_DB;
  const { getDb, resetDb } = await import('@/lib/db');
  resetDb();
  getDb();
});

async function seed(overrides: Partial<{ isGit: boolean; purpose: string | null; instructions: string | null; browserEnabled: boolean }> = {}) {
  const q = await import('@/lib/db/queries');
  const ws = q.createWorkspace({
    name: 'ri',
    cwd: FOLDER,
    isGit: overrides.isGit ?? true,
    filesToCopy: [],
    status: 'active',
    browserEnabled: overrides.browserEnabled ?? true,
    purpose: overrides.purpose === undefined ? 'Ship Ri' : overrides.purpose,
    instructions: overrides.instructions === undefined ? 'Run pnpm ts before every commit.' : overrides.instructions,
  });
  const chat = q.createChatSession({ type: 'coordinator', workspaceId: ws.id, harness: 'claude', status: 'active' });
  return { q, ws, chat };
}

async function prepare(
  seeded: Awaited<ReturnType<typeof seed>>,
  opts: Partial<{ providerType: string; strictMcpIsolation: boolean; appBrowserEnabled: boolean; freshSession: boolean }> = {},
) {
  const { prepareAgentMainChatSpawn } = await import('./agent-main-chat');
  return prepareAgentMainChatSpawn({
    chatSessionId: seeded.chat.id,
    workspace: seeded.q.getWorkspace(seeded.ws.id)!,
    providerType: opts.providerType ?? 'claude',
    strictMcpIsolation: opts.strictMcpIsolation ?? true,
    appBrowserEnabled: opts.appBrowserEnabled ?? true,
    freshSession: opts.freshSession ?? true,
    port: 42241,
  });
}

function listTree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: false }).map(String).sort();
}

describe('the brief', () => {
  it('covers the scope, role, reading tools, the git rule, the permission doctrine and provenance', async () => {
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const ws = { id: 'ws-1', name: 'ri', cwd: FOLDER, isGit: true, purpose: 'Ship Ri', instructions: 'Plain English.' };
    const brief = renderAgentMainChatBrief(ws);
    for (const expected of [
      '# The "ri" agent\'s main chat',
      `\`${FOLDER}\`, a git repository`,
      'Purpose: Ship Ri',
      'Plain English.',
      'you coordinate its work',
      'list_workspace_sessions',
      'get_session_messages',
      'search_sessions',
      '**Never edit files in this folder.**',
      'delegate_work',
      'request_id',
      'Permission prompts requiring human approval go to the user',
      'Answer its questions when the user\'s intent is clear',
      'labeled as\ncoming from the "ri" agent\'s main chat',
      '"ws-1"',
      '**If the work would fill this chat\'s context or take a while, it\'s an\nexecution\'s job.**',
      'Consult another agent\'s main chat with `message_agent`',
      'delegate_work',
    ]) {
      expect(brief).toContain(expected);
    }
    // Paths are absolute: the working directory is the agent's folder, not the app's home.
    expect(brief).toContain(path.join(ROOT, 'USER.md'));
    expect(brief).toContain(path.join(ROOT, 'attachments', '<name>'));
    expect(brief).not.toContain('@USER.md');
  });

  it('draws the line by how much work it takes, not whether it is code, so research goes to an execution too', async () => {
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const ws = { id: 'ws-1', name: 'ri', cwd: FOLDER, isGit: true, purpose: null, instructions: null };
    // Wrapping is cosmetic, so compare the words.
    const brief = renderAgentMainChatBrief(ws).replace(/\s+/g, ' ');
    for (const expected of [
      // What stays here.
      'Do it here: coordination (reading transcripts, writing briefs, answering about work in progress, steering, closing out)',
      'quick lookups of a handful of tool calls, including the reading a good brief needs',
      'answers that come from this conversation',
      // What goes to an execution, code or not.
      'Start an execution with `delegate_work`: building, fixing or changing files, research, investigation and debugging, writing a doc or report',
      'anything that reads more than a few files or web pages or runs more than a couple of minutes',
      'anything the user would want to watch, steer or come back to',
      // Why, and what a research brief asks for.
      'This chat runs for days',
      'A research brief asks for a short report of conclusions and evidence (paths, links), not raw dumps',
      'says to change no files unless asked',
      'says to install no dependencies unless the work needs them',
      'wait for it and relay what matters, without also doing the work here',
      // The git rule agrees: reading to answer a quick question or to brief is fine, wide reading is not.
      'Reading a few files to answer a quick question or write a good brief is fine. Wider reading, like research or debugging, is an execution\'s job.',
      'That work and every change go through `delegate_work` with `workspace_id` "ws-1"',
    ]) {
      expect(brief).toContain(expected);
    }
    expect(brief).not.toContain('Reading files to answer questions is fine');
    expect(brief).not.toContain('When the user asks you to build something');
  });

  it('gives a shared team main chat the same rule, naming the team launch tool', async () => {
    const { renderAgentWorkPolicy } = await import('@/lib/coordinator/harness-surface');
    const git = renderAgentWorkPolicy({ id: 'ws-1', isGit: true }, 'execution').replace(/\s+/g, ' ');
    expect(git).toContain('Wider reading, like research or debugging, is an execution\'s job.');
    expect(git).toContain('That work and every change go through `start_execution` with `workspaceId` "ws-1"');
    expect(git).toContain('Pass a fresh `requestId`');
    expect(git).not.toContain('delegate_work');
    const plain = renderAgentWorkPolicy({ id: 'ws-2', isGit: false }, 'execution').replace(/\s+/g, ' ');
    expect(plain).toContain('building and wider reading, like research or debugging, still happen in an execution: start one with `start_execution` and `workspaceId` "ws-2"');
    expect(plain).not.toContain('delegate_work');
  });

  it('sends a non-git agent\'s building and research to an execution too, editing directly only on request', async () => {
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const brief = renderAgentMainChatBrief({ id: 'ws-2', name: 'notes', cwd: FOLDER, isGit: false, purpose: null, instructions: null });
    expect(brief).toContain('not a git repository');
    expect(brief).toContain('building and wider reading, like research or debugging, still\nhappen in an execution');
    expect(brief).toContain('only\nwhen the user asks you to make that edit in this chat');
    expect(brief).not.toContain('you may make it here directly');
    expect(brief).not.toContain('Never edit files in this folder');
    expect(brief).toContain('Purpose: Not set yet');
    expect(brief).toContain('None yet.');
  });

  it('archives a chat only when the user asks, since every returned result has its own Archive button', async () => {
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const brief = renderAgentMainChatBrief({ id: 'ws-1', name: 'ri', cwd: FOLDER, isGit: true, purpose: null, instructions: null }).replace(/\s+/g, ' ');
    expect(brief).toContain('`archive_execution`: close out a chat, only when the user asks. Each returned result has an Archive button for the user, so don\'t offer to archive or remind them.');
    expect(brief).toContain('Only pass `force` when the user has said that work can go.');
    expect(brief).not.toContain('close out finished work');
  });

  it('mentions integrations and the browser only when they are attached', async () => {
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const ws = { id: 'ws-1', name: 'ri', cwd: FOLDER, isGit: true, purpose: null, instructions: null };
    const bare = renderAgentMainChatBrief(ws, { integrations: false, browser: false });
    expect(bare).not.toContain('`integrations` MCP');
    expect(bare).not.toContain('## Browser');
    const full = renderAgentMainChatBrief(ws, { integrations: true, browser: true });
    expect(full).toContain('`integrations` MCP server is attached with only the external');
    expect(full).toContain('## Browser');
  });
});

describe('prepareAgentMainChatSpawn', () => {
  it('writes nothing into the agent folder, and delivers the brief from the work dir', async () => {
    const seeded = await seed();
    const before = listTree(FOLDER);
    const spawn = await prepare(seeded);
    expect(listTree(FOLDER)).toEqual(before);
    // The runner writes the brief where the harness reads it: the work dir.
    const { writeSessionInstructions } = await import('./session-instructions');
    const file = writeSessionInstructions(seeded.chat.id, spawn.instructions!);
    expect(listTree(FOLDER)).toEqual(before);
    expect(file.startsWith(path.join(ROOT, '.work'))).toBe(true);
    expect(file.startsWith(FOLDER)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toContain('# The "ri" agent\'s main chat');
    expect(spawn.firstTurnPreamble).toBeNull();
  });

  it('attaches the home MCP with this chat\'s credential, isolated from ambient MCP config', async () => {
    const seeded = await seed();
    const spawn = await prepare(seeded);
    expect(spawn.config.strictMcpConfig).toBe(true);
    const home = spawn.config.mcpServers!.find((s) => s.name === 'ri_home')!;
    const headers = (home as { headers?: Record<string, string> }).headers ?? {};
    const { verifySessionCredential } = await import('@/lib/actions/session-credential');
    expect(verifySessionCredential(headers['x-ri-session'])).toBe(seeded.chat.id);
  });

  it('denies file-editing tools in a git agent and not in a plain folder', async () => {
    const git = await prepare(await seed({ isGit: true }));
    expect(git.config.disallowedTools).toEqual(expect.arrayContaining(['Write', 'Edit', 'NotebookEdit']));
    const plain = await prepare(await seed({ isGit: false }));
    expect(plain.config.disallowedTools ?? []).not.toContain('Write');
  });

  it('says the git guard is prompt-only where the harness ignores tool filtering', async () => {
    const spawn = await prepare(await seed({ isGit: true }), { providerType: 'codex' });
    expect(spawn.warnings.join('\n')).toContain('write guard is prompt-only');
    expect(spawn.instructions).toContain('Never edit files in this folder');
  });

  it("gets the agent's integration scopes, only where the harness isolates MCP, like its executions", async () => {
    const seeded = await seed();
    seeded.q.setWorkspaceIntegrationScopes(seeded.ws.id, [{ toolkitId: 'github' }]);
    const strict = await prepare(seeded);
    const integrations = strict.config.mcpServers!.find((s) => s.name === 'integrations');
    expect(integrations).toBeTruthy();
    expect(JSON.stringify(integrations)).toContain(seeded.ws.id);
    expect(strict.instructions).toContain('`integrations` MCP server is attached');

    const loose = await prepare(seeded, { strictMcpIsolation: false, providerType: 'codex' });
    expect(loose.config.mcpServers!.some((s) => s.name === 'integrations')).toBe(false);
    expect(loose.warnings.join('\n')).toContain('apps are unavailable');
  });

  it('with no scopes, still attaches integrations so the agent can ask for an account', async () => {
    // The endpoint serves just `request_connection` for this agent.
    const asking = await prepare(await seed());
    const integrations = asking.config.mcpServers!.find((s) => s.name === 'integrations') as { url?: string } | undefined;
    expect(integrations?.url).toContain('?ws=');
    expect(asking.instructions).toContain('request_connection');
  });

  it("browses with the agent's isolated profile, only when the app and the agent allow it", async () => {
    const on = await prepare(await seed({ browserEnabled: true }));
    const browser = on.config.mcpServers!.find((s) => s.name === 'browser');
    expect(browser).toBeTruthy();
    const off = await prepare(await seed({ browserEnabled: false }));
    expect(off.config.mcpServers!.some((s) => s.name === 'browser')).toBe(false);
    const appOff = await prepare(await seed({ browserEnabled: true }), { appBrowserEnabled: false });
    expect(appOff.config.mcpServers!.some((s) => s.name === 'browser')).toBe(false);
  });

  it("carries the agent's linked folders, editable unless marked read only", async () => {
    const seeded = await seed();
    const ref = seeded.q.createReferenceFolder({ workspaceId: seeded.ws.id, alias: 'api', path: REFERENCE });
    const editable = await prepare(seeded);
    expect(editable.instructions).toContain(REFERENCE);
    expect(editable.instructions).toContain('You may change these');
    expect(editable.extraArgs).toEqual(expect.arrayContaining(['--add-dir', REFERENCE]));
    expect((editable.config.disallowedTools ?? []).some((rule) => rule.includes(REFERENCE))).toBe(false);

    seeded.q.updateReferenceFolder(ref.id, { readOnly: true });
    const readOnly = await prepare(seeded);
    expect(readOnly.instructions).toContain('# Linked folders (read only)');
    expect(readOnly.extraArgs).toEqual(expect.arrayContaining(['--add-dir', REFERENCE]));
    expect(readOnly.config.disallowedTools!.some((rule) => rule.includes(REFERENCE))).toBe(true);
  });

  it('sends the brief with the first message where the harness drops session instructions', async () => {
    const seeded = await seed();
    const fresh = await prepare(seeded, { providerType: 'opencode', strictMcpIsolation: false });
    expect(fresh.instructions).toBeNull();
    expect(fresh.firstTurnPreamble).toContain('# The "ri" agent\'s main chat');
    const { withFirstTurnPreamble } = await import('./agent-main-chat');
    const sent = withFirstTurnPreamble('What is running?', fresh.firstTurnPreamble);
    expect(sent.indexOf('# The "ri" agent')).toBeLessThan(sent.indexOf('What is running?'));
    expect(sent.endsWith('What is running?')).toBe(true);

    const resumed = await prepare(seeded, { providerType: 'opencode', strictMcpIsolation: false, freshSession: false });
    expect(resumed.firstTurnPreamble).toContain('# The "ri" agent');
    expect(withFirstTurnPreamble('hi', null)).toBe('hi');
  });

  it('hands Antigravity the brief and references as session instructions, unfenced', async () => {
    const seeded = await seed();
    seeded.q.createReferenceFolder({ workspaceId: seeded.ws.id, alias: 'api', path: REFERENCE, readOnly: true });
    const spawn = await prepare(seeded, { providerType: 'antigravity', strictMcpIsolation: false });
    // agentex sends the file ahead of the first message, so no preamble of our own.
    expect(spawn.instructions).toContain('# The "ri" agent\'s main chat');
    expect(spawn.instructions).toContain(REFERENCE);
    expect(spawn.firstTurnPreamble).toBeNull();
    // `agy` takes no tool filters or --add-dir: the guards hold by the brief alone, and say so.
    expect(spawn.extraArgs).toEqual([]);
    expect(spawn.warnings).toEqual(expect.arrayContaining([
      'the git write guard is prompt-only (this harness ignores tool filtering)',
      '1 read-only linked folder(s) announced in the prompt, but not fenced off',
    ]));
    // No MCP on Antigravity, so no integrations or browser either.
    expect(spawn.config.mcpServers?.some((server) => server.name === 'integrations' || server.name === 'browser') ?? false)
      .toBe(false);
  });
});

describe('on a connected device (P2.7)', () => {
  it("carries the persona as text and memory as actions, and names none of the home's files", async () => {
    fs.writeFileSync(path.join(ROOT, 'USER.md'), 'Trey. Prefers terse answers.\n');
    fs.writeFileSync(path.join(ROOT, 'SOUL.md'), 'Dry, direct.\n');
    const { renderAgentMainChatBrief } = await import('@/lib/coordinator/harness-surface');
    const ws = { id: 'ws-1', name: 'ri', cwd: FOLDER, isGit: true, purpose: null, instructions: null };
    const elsewhere = renderAgentMainChatBrief(ws, { integrations: false, browser: false, elsewhere: { folder: '/Users/trey/code/ri' } });
    expect(elsewhere).toContain('### USER.md\n\nTrey. Prefers terse answers.');
    expect(elsewhere).toContain('### SOUL.md\n\nDry, direct.');
    expect(elsewhere).toContain('`read_memory`');
    expect(elsewhere).toContain('`message_agent`');
    expect(elsewhere).toContain('"coordinator", `response` "none"');
    expect(elsewhere).toContain('- Folder: `/Users/trey/code/ri`');
    expect(elsewhere).not.toContain(ROOT);
    const atHome = renderAgentMainChatBrief(ws, { integrations: false, browser: false });
    expect(atHome).toContain(path.join(ROOT, 'USER.md'));
    expect(atHome).not.toContain('Trey. Prefers terse answers.');
  });

  it("reaches the home's servers with its own token, at the address its worker gives", async () => {
    fs.writeFileSync(path.join(ROOT, 'USER.md'), 'Trey.\n');
    const seeded = await seed();
    // A token is issued to the device's enrolled worker, so there is one.
    (await import('@/lib/home/identity')).ensureHomeIdentity();
    const q = await import('@/lib/db/queries');
    const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: null, deviceName: 'Laptop', createdByApiKeyId: null });
    const laptop = q.redeemEnrollGrant({ secret: grant.secret, name: 'Laptop' }).device.id;
    const { buildSessionSpec } = await import('./session-spec');
    const spec = await buildSessionSpec(
      {
        chatSessionId: seeded.chat.id,
        harness: 'claude',
        cwd: '/Users/trey/code/ri',
        sessionType: 'coordinator',
        workspaceId: seeded.ws.id,
        surfaceKind: null,
        surfaceRef: null,
        existingExternalSessionId: null,
        permissionMode: 'ask',
        prePlanMode: null,
        model: null,
        modelVariant: null,
        effort: null,
      },
      { deviceId: laptop, isHome: false, generation: null },
    );
    const home = spec.mcpServers.find((s) => s.name === 'ri_home') as { url: string; headers: Record<string, string> };
    expect(home.url).toBe('ri-home:/api/home/mcp');
    expect(home.headers.Authorization).toMatch(new RegExp(`^Bearer ri_session_${seeded.chat.id}\\.${laptop}\\.n\\.`));
    expect(home.headers['x-ri-session']).toBeUndefined();
    expect(spec.instructions).toContain('### USER.md\n\nTrey.');
    expect(spec.instructions).not.toContain(ROOT);
  });
});

describe('skillDirsWriteIntoCwd', () => {
  it('flags the harness that would write skills into the folder', async () => {
    const { skillDirsWriteIntoCwd } = await import('./agent-main-chat');
    expect(skillDirsWriteIntoCwd('codex')).toBe(true);
    expect(skillDirsWriteIntoCwd('claude')).toBe(false);
    // agentex stages Antigravity skillDirs in a temp dir added with --add-dir, never the cwd.
    expect(skillDirsWriteIntoCwd('antigravity')).toBe(false);
  });
});
