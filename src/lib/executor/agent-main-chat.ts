/**
 * Spawn preparation for an agent's main chat (docs/agents-view-spec.md
 * Phase 6): a coordinator chat with a workspace, running in the agent's
 * own folder.
 *
 * The folder belongs to the user, so nothing is written into it. The brief
 * goes through the session instructions file (in the work dir), and
 * Ri actions go through the session's MCP config. The chat gets
 * the same scope as the agent's executions: its integration scopes, the agent
 * browser when enabled, and its reference folders. In a git agent the file-editing tools are
 * denied, since the checkout is what every execution's worktree branches
 * from. That guard is argv tool filtering, which only Claude enforces, so
 * elsewhere it holds by the brief alone and the caller logs it.
 *
 * Kept out of `adapter.ts` so it can be tested without spawning a harness.
 */

import { agentBrowserProfile } from '@/lib/browser/agent-profile';
import { INTEGRATION_LABELS } from '@/constants/integrations';
import type { McpServerConfig, ProviderConfig } from '@agentex/agent';
import type { WorkspaceRecord } from '@/db/types';
import {
  browserMcpServer,
  integrationsMcpServer,
  COORDINATOR_DISALLOWED_TOOLS,
  homeMcpServer,
  renderAgentMainChatBrief,
} from '@/lib/coordinator/harness-surface';
import { listUsableReferenceFolders } from '@/lib/reference-folders/resolve';
import {
  buildReferenceFolderSessionConfig,
  referenceFolderProviderWiring,
} from '@/lib/reference-folders/session-config';
import { renderStandingAgentInstructionsPrompt } from './prompts/standing-instructions';
import { planSessionInstructions } from './session-instructions';

/** Providers that enforce argv tool filtering (`disallowedTools`). */
const TOOL_FILTER_PROVIDERS = new Set(['claude']);

export interface AgentMainChatSpawnArgs {
  chatSessionId: string;
  workspace: WorkspaceRecord;
  /** The agentex provider id (`claude`, `codex`, ...). */
  providerType: string;
  /** The harness can exclude ambient MCP config (gates integrations and browser, like executions). */
  strictMcpIsolation: boolean;
  /** The app-level agent browser switch (`isBrowserEnabled`). */
  appBrowserEnabled: boolean;
  /** No provider session to resume yet, so this spawn starts the conversation. */
  freshSession: boolean;
  /**
   * It runs on a connected device, where none of the home's files are
   * (P2.7): its folder there. Its reference folders are wired by the runner
   * there, from where they resolve when the session starts (`agentFolders`
   * on the spec), so none are wired here.
   */
  elsewhere?: { folder: string };
  port?: number;
}

export interface AgentMainChatSpawn {
  config: Partial<ProviderConfig>;
  extraArgs: string[];
  /**
   * The brief and reference-folder block as session instructions, for the
   * runner to write where the harness reads them. Null when there are none.
   */
  instructions: string | null;
  /**
   * The brief (and reference-folder block) when this harness drops session
   * instructions. The legacy field supplies the role ahead of every message,
   * including resumed chats. Null when the instructions file carries it.
   */
  firstTurnPreamble: string | null;
  /** Degradations worth a log line. */
  warnings: string[];
}

export async function prepareAgentMainChatSpawn(args: AgentMainChatSpawnArgs): Promise<AgentMainChatSpawn> {
  const { workspace: ws, providerType } = args;
  const warnings: string[] = [];
  const extraArgs: string[] = [];
  const disallowedTools: string[] = [];

  const servers: McpServerConfig[] = [];
  const coordinator = homeMcpServer(args.port, { sessionId: args.chatSessionId });
  if (coordinator) servers.push(coordinator);
  // The agent's accounts, or at least `request_connection` so it can ask for one it needs.
  const hasScopes = ws.integrationScopes.length > 0;
  const integrations = args.strictMcpIsolation
    ? integrationsMcpServer(args.port, { workspaceId: ws.id, sessionId: args.chatSessionId })
    : null;
  if (integrations) servers.push(integrations);
  if (hasScopes && !args.strictMcpIsolation) {
    warnings.push(`${INTEGRATION_LABELS.plural.toLowerCase()} are unavailable (this harness does not enforce strict MCP tool-filtering)`);
  }
  // Same isolated per-workspace profile the agent's executions browse with.
  const browser = args.strictMcpIsolation && args.appBrowserEnabled && ws.browserEnabled
    ? browserMcpServer(args.port, { profile: agentBrowserProfile(ws.id), sessionId: args.chatSessionId })
    : null;
  if (browser) servers.push(browser);

  if (ws.isGit) {
    disallowedTools.push(...COORDINATOR_DISALLOWED_TOOLS);
    if (!TOOL_FILTER_PROVIDERS.has(providerType)) {
      warnings.push('the git write guard is prompt-only (this harness ignores tool filtering)');
    }
  }

  let referenceBlock = '';
  if (!args.elsewhere) try {
    const refs = await listUsableReferenceFolders(ws.id, { consumerCwd: ws.cwd });
    const refConfig = buildReferenceFolderSessionConfig(refs);
    const wiring = referenceFolderProviderWiring(refConfig, providerType);
    referenceBlock = refConfig.instructions;
    extraArgs.push(...wiring.extraArgs);
    disallowedTools.push(...wiring.disallowedTools);
    if (wiring.delivery === 'prompt-only') {
      warnings.push(`${refConfig.readOnlyDirs.length} read-only linked folder(s) announced in the prompt, but not fenced off`);
    }
  } catch (err) {
    // A reference-folder failure must never cost the user their chat.
    warnings.push(`reference folder resolution failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const blocks = [
    { name: 'agent preferences', text: renderStandingAgentInstructionsPrompt(ws) },
    {
      name: 'agent brief',
      text: renderAgentMainChatBrief({ ...ws, instructions: 'Use the current Ri instruction preferences supplied separately with this session.' }, {
        integrations: !!integrations,
        browser: !!browser,
        ...(args.elsewhere ? { elsewhere: { folder: args.elsewhere.folder } } : {}),
      }),
    },
    { name: 'reference folders', text: referenceBlock },
  ];
  const plan = planSessionInstructions(providerType, blocks);
  const config: Partial<ProviderConfig> = { strictMcpConfig: true };
  if (servers.length > 0) config.mcpServers = servers;
  if (disallowedTools.length > 0) config.disallowedTools = disallowedTools;

  const firstTurnPreamble = plan.undelivered.length > 0
    ? blocks.filter((b) => b.name !== 'agent preferences').map((b) => b.text.trim()).filter(Boolean).join('\n\n') || null
    : null;
  if (firstTurnPreamble) warnings.push('this harness ignores session instructions, so the brief accompanies each submitted message');

  return { config, extraArgs, instructions: plan.text || null, firstTurnPreamble, warnings };
}

/**
 * Providers that materialize `skillDirs` inside the session's cwd (Codex
 * symlinks them into `<cwd>/.agents/skills`, agentex 0.0.37). The rest never
 * write there: Claude and Antigravity get a temp dir added with `--add-dir`,
 * Cursor a temporary plugin (agentex 0.0.47), OpenCode a temporary config,
 * and Pi each skill by path. An agent's main chat runs in the user's own
 * folder, so on these it gets no `skillDirs` rather than leaving files
 * behind.
 */
const WRITES_SKILLS_INTO_CWD = new Set(['codex']);

export function skillDirsWriteIntoCwd(providerType: string): boolean {
  return WRITES_SKILLS_INTO_CWD.has(providerType);
}

export { withFirstTurnPreamble } from '@/lib/runner/first-turn';
