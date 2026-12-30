import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { APP_ROOT_ENV } from '@/lib/config/paths';
import { renderAppRootAgentsMd } from '@/lib/config/agents-md-template';
import {
  installCoordinatorSurface,
  homeMcpServer,
  integrationsMcpServer,
  browserMcpServer,
  coordinatorSessionConfig,
  renderCoordinatorBrief,
  renderContentFocusPrompt,
} from './harness-surface';
import { AGENT_BROWSER_SKILL_NAME, APP_NAME } from '@/constants/app';

// agentex tags the managed region `<!-- ri:managed:start hash=… -->` /
// `<!-- ri:managed:end -->`. The start marker carries a content hash, so
// match the stable prefix substring rather than a fixed string.
const MANAGED_START = 'ri:managed:start';
const MANAGED_END = 'ri:managed:end';
// The whole of an opt-in CLAUDE.md's managed region.
const CLAUDE_MD_POINTER = '@AGENTS.md';

// Whether the installed Claude Code needs the CLAUDE.md pointer. The real
// probe spawns `claude`; tests set the answer.
const claude = vi.hoisted(() => ({ needsPointer: false }));
vi.mock('@/lib/coordinator/claude-agents-md', () => ({
  shouldWriteClaudeMdPointer: async () => claude.needsPointer,
}));

let root: string;
let prevRoot: string | undefined;

beforeEach(() => {
  claude.needsPointer = false;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-surface-test-'));
  prevRoot = process.env[APP_ROOT_ENV];
  process.env[APP_ROOT_ENV] = root;
});

afterEach(() => {
  if (prevRoot === undefined) delete process.env[APP_ROOT_ENV];
  else process.env[APP_ROOT_ENV] = prevRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

function seedToken() {
  const configDir = path.join(root, '.config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify({ version: 1, localToken: 'tok_test_123', lastPort: 5151 }),
    { mode: 0o600 },
  );
}

describe('installCoordinatorSurface', () => {
  it('writes AGENTS.md with managed markers and mode content, and no CLAUDE.md', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const result = await installCoordinatorSurface();

    const body = fs.readFileSync(result.agentsMdPath, 'utf8');
    expect(body).toContain(MANAGED_START);
    expect(body).toContain(MANAGED_END);
    expect(body).toContain('Your tools (MCP)');
    expect(body).toContain('[[task:UUID]]');
    expect(body).toContain('Never edit files here directly');
    // Personalization: @imports the user-owned files (at the home root) + names MEMORY.md.
    expect(body).toContain('@USER.md');
    expect(body).toContain('@SOUL.md');
    expect(body).toContain('MEMORY.md');

    expect(result.claudeMdPath).toBeNull();
    expect(fs.existsSync(path.join(root, 'CLAUDE.md'))).toBe(false);
  });

  it('rewrites the name in AGENTS.md when the user renames the coordinator', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const result = await installCoordinatorSurface({ name: 'Atlas' });
    expect(fs.readFileSync(result.agentsMdPath, 'utf8')).toContain('The user calls you **Atlas**.');

    await installCoordinatorSurface({ name: 'Juno' });
    const body = fs.readFileSync(result.agentsMdPath, 'utf8');
    expect(body).toContain('The user calls you **Juno**.');
    expect(body).not.toContain('Atlas');
  });

  it('seeds user-owned USER.md/SOUL.md stubs (write-once) the brief references', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    await installCoordinatorSurface();

    const userPath = path.join(root, 'USER.md');
    const soulPath = path.join(root, 'SOUL.md');
    expect(fs.existsSync(userPath)).toBe(true);
    expect(fs.existsSync(soulPath)).toBe(true);

    // User edits survive a re-install (never overwritten).
    fs.writeFileSync(userPath, '# me\nI speak only in haiku.\n');
    await installCoordinatorSurface();
    expect(fs.readFileSync(userPath, 'utf8')).toContain('I speak only in haiku.');
  });

  it('preserves user content outside the managed block across reinstalls', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const first = await installCoordinatorSurface();

    // User appends their own notes below the managed block.
    fs.appendFileSync(first.agentsMdPath, '\n## My own rules\n\nAlways speak pirate.\n');

    const second = await installCoordinatorSurface();
    const body = fs.readFileSync(second.agentsMdPath, 'utf8');

    expect(body).toContain('Your tools (MCP)'); // managed block rewritten
    expect(body).not.toContain('Your tools (CLI)'); // the retired Skills brief never comes back
    expect(body).toContain('Always speak pirate.'); // user content intact
    // Exactly one managed block.
    expect(body.split(MANAGED_START).length).toBe(2);
  });

  it('migrates a pre-0.0.21 hand-rolled managed block in place (no second block)', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const agentsMd = path.join(root, 'AGENTS.md');
    // The exact pre-0.0.21 marker format (em-dash comment, no hash) plus
    // user content below — agentex's marker regex must absorb the old
    // comment text and replace the region rather than prepend a new one.
    fs.writeFileSync(
      agentsMd,
      '<!-- ri:managed:start — app-generated; edits inside this block are overwritten -->\n' +
        'OLD BRIEF CONTENT\n' +
        '<!-- ri:managed:end -->\n\n## My own rules\nkeep me\n',
    );

    await installCoordinatorSurface();
    const body = fs.readFileSync(agentsMd, 'utf8');

    expect(body.split(MANAGED_START).length).toBe(2); // still exactly one block
    expect(body).toContain('Your tools (MCP)'); // new content swapped in
    expect(body).not.toContain('OLD BRIEF CONTENT'); // old managed content gone
    expect(body).toContain('keep me'); // user content below preserved
  });

  it('removes the pre-0.0.20 staged MCP config (it carries a bearer token)', async () => {
    fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
    seedToken();
    const stale = path.join(root, 'tmp', 'orchestrator-mcp.json');
    fs.writeFileSync(stale, '{"mcpServers":{}}');

    await installCoordinatorSurface();
    expect(fs.existsSync(stale)).toBe(false);
  });

  it('renderAppRootAgentsMd (first-init template) carries markers so later installs swap cleanly', () => {
    expect(renderAppRootAgentsMd()).toContain(MANAGED_START);
    expect(renderAppRootAgentsMd()).toContain(MANAGED_END);
  });

  it('first init seeds AGENTS.md, never CLAUDE.md', async () => {
    const { ensureAppRoot } = await import('@/lib/config/paths');
    ensureAppRoot();
    expect(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe(renderAppRootAgentsMd());
    expect(fs.existsSync(path.join(root, 'CLAUDE.md'))).toBe(false);
  });
});

describe('CLAUDE.md pointer', () => {
  const claudeMdPath = () => path.join(root, 'CLAUDE.md');

  it('removes a CLAUDE.md holding only the brief an earlier install wrote', async () => {
    seedToken();
    // What every install before AGENTS.md-only left behind: the full brief in
    // our managed region. Left alone it would hide AGENTS.md from Claude.
    fs.writeFileSync(claudeMdPath(), renderAppRootAgentsMd());

    const result = await installCoordinatorSurface();

    expect(fs.existsSync(claudeMdPath())).toBe(false);
    expect(result.claudeMdPath).toBeNull();
    expect(fs.readFileSync(result.agentsMdPath, 'utf8')).toContain('Your tools (MCP)');
  });

  it('keeps a user-written CLAUDE.md and points it at AGENTS.md', async () => {
    seedToken();
    fs.writeFileSync(claudeMdPath(), '# My Claude rules\n\nBe terse.\n');

    const result = await installCoordinatorSurface();

    const body = fs.readFileSync(claudeMdPath(), 'utf8');
    expect(result.claudeMdPath).toBe(claudeMdPath());
    expect(body).toContain(CLAUDE_MD_POINTER);
    expect(body).toContain('Be terse.');
    expect(body).not.toContain('Your tools (');
    expect(body.indexOf(CLAUDE_MD_POINTER)).toBeLessThan(body.indexOf('Be terse.'));
  });

  it('swaps an old full brief for the pointer when the user added their own content', async () => {
    seedToken();
    fs.writeFileSync(claudeMdPath(), `${renderAppRootAgentsMd()}\n## Mine\nkeep me\n`);

    await installCoordinatorSurface();

    const body = fs.readFileSync(claudeMdPath(), 'utf8');
    expect(body.split(MANAGED_START).length).toBe(2); // exactly one managed block
    expect(body).toContain(CLAUDE_MD_POINTER);
    expect(body).not.toContain('Coordinator session'); // the old brief is gone
    expect(body).toContain('keep me');
  });

  it('writes only the pointer when the installed Claude needs it, and removes it when it stops needing it', async () => {
    seedToken();
    claude.needsPointer = true;

    const first = await installCoordinatorSurface();

    expect(first.claudeMdPath).toBe(claudeMdPath());
    const body = fs.readFileSync(claudeMdPath(), 'utf8');
    expect(body).toContain(CLAUDE_MD_POINTER);
    expect(body).not.toContain('Your tools (');
    // Re-install with the same answer is a no-op on disk.
    const again = await installCoordinatorSurface();
    expect(fs.readFileSync(again.claudeMdPath!, 'utf8')).toBe(body);

    claude.needsPointer = false;
    const second = await installCoordinatorSurface();
    expect(second.claudeMdPath).toBeNull();
    expect(fs.existsSync(claudeMdPath())).toBe(false);
  });

  it('never writes a GEMINI.md copy for Antigravity, even with the Claude pointer on', async () => {
    // Antigravity reads the root AGENTS.md itself. Its native file would be a
    // second, full copy of the rules, which the app root must never carry.
    seedToken();
    claude.needsPointer = true;
    await installCoordinatorSurface();
    expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true);
    expect(fs.existsSync(claudeMdPath())).toBe(true);
    expect(fs.existsSync(path.join(root, 'GEMINI.md'))).toBe(false);
  });
});

describe('coordinatorSessionConfig', () => {
  it('denies file edits and pins MCP config strictly, with no servers before a local token exists', () => {
    expect(coordinatorSessionConfig()).toEqual({
      disallowedTools: ['Write', 'Edit', 'NotebookEdit'],
      strictMcpConfig: true,
    });
  });

  it('attaches the home + integrations MCP servers', () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const config = coordinatorSessionConfig({ port: 5151 });
    expect(config.disallowedTools).toEqual(['Write', 'Edit', 'NotebookEdit']);
    expect(config.strictMcpConfig).toBe(true);
    expect(config.mcpServers).toEqual([
      {
        name: 'ri_home',
        type: 'http',
        url: 'http://localhost:5151/api/home/mcp',
        headers: { Authorization: 'Bearer tok_test_123' },
      },
      {
        name: 'integrations',
        type: 'http',
        url: 'http://localhost:5151/api/integrations/mcp',
        headers: { Authorization: 'Bearer tok_test_123' },
      },
    ]);
  });

  it('degrades to no MCP attachment (not a throw) without a local token', () => {
    fs.mkdirSync(root, { recursive: true });
    const config = coordinatorSessionConfig({ port: 5151 });
    expect(config.mcpServers).toBeUndefined();
    expect(config.strictMcpConfig).toBe(true); // strict still blocks ambient MCP
  });
});

describe('homeMcpServer', () => {
  it('returns null without a local token', () => {
    fs.mkdirSync(root, { recursive: true });
    expect(homeMcpServer(4224)).toBeNull();
  });

  it('carries the calling chat\'s signed credential when given a session, and none otherwise', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const { verifySessionCredential } = await import('@/lib/actions/session-credential');
    const bare = homeMcpServer(5151) as { headers: Record<string, string> };
    expect(bare.headers).toEqual({ Authorization: 'Bearer tok_test_123' });

    const scoped = homeMcpServer(5151, { sessionId: 'chat-42' }) as { headers: Record<string, string> };
    expect(scoped.headers.Authorization).toBe('Bearer tok_test_123');
    expect(verifySessionCredential(scoped.headers['x-ri-session'], 'tok_test_123')).toBe('chat-42');

    // coordinatorSessionConfig threads the session through to the same header.
    const config = coordinatorSessionConfig({ port: 5151, sessionId: 'chat-42' });
    const home = config.mcpServers?.find((server) => server.name === 'ri_home') as
      | { headers: Record<string, string> }
      | undefined;
    expect(verifySessionCredential(home?.headers['x-ri-session'], 'tok_test_123')).toBe('chat-42');
  });
});

describe('integrationsMcpServer', () => {
  it('returns null without a local token', () => {
    fs.mkdirSync(root, { recursive: true });
    expect(integrationsMcpServer(4224)).toBeNull();
  });

  it('appends ?ws=<id> for a workspace-scoped endpoint; bare otherwise (spec §6b)', () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    // McpServerConfig is a union (http | stdio); toMatchObject reads `url` without narrowing.
    expect(integrationsMcpServer(5151)).toMatchObject({
      type: 'http',
      url: 'http://localhost:5151/api/integrations/mcp',
    });
    expect(integrationsMcpServer(5151, { workspaceId: 'ws-123' })).toMatchObject({
      type: 'http',
      url: 'http://localhost:5151/api/integrations/mcp?ws=ws-123',
    });
  });

  it('carries the calling chat’s signed credential, so an approval card lands in that chat', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const { verifySessionCredential } = await import('@/lib/actions/session-credential');
    const bare = integrationsMcpServer(5151) as { headers: Record<string, string> };
    expect(bare.headers).toEqual({ Authorization: 'Bearer tok_test_123' });

    const scoped = integrationsMcpServer(5151, { workspaceId: 'ws-123', sessionId: 'chat-42' }) as {
      headers: Record<string, string>;
    };
    expect(verifySessionCredential(scoped.headers['x-ri-session'], 'tok_test_123')).toBe('chat-42');

    // The coordinator chat threads its session through to the integrations server too.
    const config = coordinatorSessionConfig({ port: 5151, sessionId: 'chat-42' });
    const integrations = config.mcpServers?.find((server) => server.name === 'integrations') as
      | { headers: Record<string, string> }
      | undefined;
    expect(verifySessionCredential(integrations?.headers['x-ri-session'], 'tok_test_123')).toBe('chat-42');
  });
});

describe('browserMcpServer', () => {
  it('builds a browser-only MCP server, optionally locked to a profile', () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    expect(browserMcpServer(5151)).toMatchObject({
      type: 'http',
      url: 'http://localhost:5151/api/home/browser/mcp',
    });
    expect(browserMcpServer(5151, { profile: 'ws-123' })).toMatchObject({
      type: 'http',
      url: 'http://localhost:5151/api/home/browser/mcp?profile=ws-123',
    });
  });

  it('names the calling chat with its signed credential, so the browser audit can say which chat acted', async () => {
    fs.mkdirSync(root, { recursive: true });
    seedToken();
    const { verifySessionCredential } = await import('@/lib/actions/session-credential');
    const server = browserMcpServer(5151, { profile: 'ws-123', sessionId: 'chat-7' }) as
      | { headers: Record<string, string> }
      | null;
    expect(verifySessionCredential(server?.headers['x-ri-session'], 'tok_test_123')).toBe('chat-7');
    const anonymous = browserMcpServer(5151, { profile: 'ws-123' }) as { headers: Record<string, string> } | null;
    expect(anonymous?.headers['x-ri-session']).toBeUndefined();
  });
});

describe('renderCoordinatorBrief', () => {
  it('names the coordinator after the app until the user picks a name', () => {
    const brief = renderCoordinatorBrief();
    expect(brief).toContain(`You are ${APP_NAME}'s coordinator, a productivity agent`);
    expect(brief).toContain(`The user calls you **${APP_NAME}**.`);
  });

  it('leads with the name the user picked', () => {
    const brief = renderCoordinatorBrief('Atlas');
    expect(brief).toContain(`You are Atlas, ${APP_NAME}'s coordinator, a productivity agent`);
    expect(brief).toContain('The user calls you **Atlas**.');
  });

  it('acts through the MCP tools only, never the CLI', () => {
    const brief = renderCoordinatorBrief();
    expect(brief).toContain('## Your tools (MCP)');
    expect(brief).not.toContain('## Your tools (CLI)');
    expect(brief).not.toContain('agent <action> [params]');
  });

  it('archives a chat only when the user asks, as an agent main chat does', () => {
    const brief = renderCoordinatorBrief().replace(/\s+/g, ' ');
    expect(brief).toContain('`archive_execution`: close out a chat, only when the user asks. Each returned result has an Archive button for the user, so don\'t offer to archive or remind them.');
    expect(brief).not.toContain('close out finished work');
  });

  it('teaches long-running-conversation discipline', () => {
    const brief = renderCoordinatorBrief();
    expect(brief).toContain('This conversation is long-running');
    expect(brief).toContain('Re-read state before acting');
    expect(brief).toContain('Your clock may be stale');
    expect(brief).toContain('Never re-introduce yourself');
  });

  it('puts a standing watch in the heartbeat, keeping every line the user wrote', () => {
    const brief = renderCoordinatorBrief().replace(/\s+/g, ' ');
    expect(brief).toContain('## The heartbeat');
    expect(brief).toContain('The heartbeat via `get_heartbeat`, `update_heartbeat`.');
    // Watching goes in the heartbeat, a set time in a schedule.
    expect(brief).toContain('is a heartbeat item, not a schedule of its own: "monitor my GitHub issues", "if a customer writes in, propose a reply"');
    expect(brief).toContain('Keeping watch ("monitor my GitHub issues", "nudge chats that stall") is the heartbeat\'s job instead');
    expect(brief).not.toContain('For recurring duties');
    // Read, change one item, write the whole text back.
    expect(brief).toContain('Read the current instructions with `get_heartbeat`.');
    expect(brief).toContain('Send the whole text back as `instructions`, every other line unchanged.');
    // It runs, can reach what it needs, and the user hears what changed.
    expect(brief).toContain('If `enabled` is false, set it to true in the same call');
    expect(brief).toContain('ask for it with `request_connection`');
    expect(brief).toContain('Reply with the line you added and how often it checks');
    // A send becomes a draft the user sends.
    expect(brief).toContain('An email is a `create_email_draft` they can edit and send from this chat.');
  });

  it('keeps the heartbeat section free of em dashes and semicolons', () => {
    const brief = renderCoordinatorBrief();
    const section = brief.slice(brief.indexOf('## The heartbeat'), brief.indexOf('## Browser'));
    expect(section.length).toBeGreaterThan(0);
    expect(section).not.toMatch(/[—–;]/);
  });

  it('surfaces the browser capability and its skill', () => {
    const brief = renderCoordinatorBrief();
    expect(brief).toContain('## Browser');
    expect(brief).toContain('browser_read');
    expect(brief).toContain(AGENT_BROWSER_SKILL_NAME);
  });
  it('offers extras when they help, and never as steps to finish', () => {
    const brief = renderCoordinatorBrief().replace(/\s+/g, ' ');
    expect(brief).toContain('## Extras, when they\'d help');
    expect(brief).toContain('all it needs is an AI tool to run on. Everything else is an extra.');
    expect(brief).toContain('Settings → Get started lists what\'s left of them, and nobody has to finish it.');
    expect(brief).toContain(`Settings → ${APP_NAME} in other agents. Nobody needs it to use ${APP_NAME}.`);
  });

  it('offers the heartbeat once, at a moment it would help, while it is off', () => {
    const brief = renderCoordinatorBrief().replace(/\s+/g, ' ');
    const extras = brief.slice(brief.indexOf('## Extras, when they\'d help'), brief.indexOf('## Rules that matter'));
    expect(extras).toContain('the heartbeat, in Settings → Heartbeat. While it\'s off, offer it when they connect an account worth watching (email, GitHub, Slack) or mention missing things there');
    expect(extras).toContain('A yes follows the steps in The heartbeat. A direct ask to watch something needs no offer: just add it.');
  });
});

describe('renderContentFocusPrompt', () => {
  it('pins the session to one entity and frames the chat as the front door to the document', () => {
    const prompt = renderContentFocusPrompt({ entityType: 'note', entityId: 'note_abc' });
    expect(prompt).toContain('Focused note: note:note_abc');
    expect(prompt).toContain('`get_note` (id "note_abc")');
    expect(prompt).toContain('`update_note`');
    // The agent-first contract: read before acting, add in place with the
    // user's words, tidy without dropping, remove exactly what was named.
    expect(prompt).toContain('front door to the document');
    expect(prompt).toMatch(/ADD it in the right place using their own words/);
    expect(prompt).toMatch(/keep every fact/);
    expect(prompt).toMatch(/remove exactly what they named/);
    expect(prompt).toContain('diff of every edit with undo');
    expect(prompt).not.toContain('narrow side panel');
  });

  it('uses the task noun for tasks', () => {
    const prompt = renderContentFocusPrompt({ entityType: 'task', entityId: 't1' });
    expect(prompt).toContain('# Focused on one task');
    expect(prompt).toContain('`get_task` (id "t1")');
    expect(prompt).toContain('`update_task`');
  });
});
