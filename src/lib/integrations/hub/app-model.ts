import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StreamEvent } from '@agentex/agent';
import type { HarnessId } from '@/lib/harness/registry';
import { untraced } from '@/lib/utils/untraced';

/**
 * Ri's model for apps (docs/personal-apps.md "The person's model, for an app"): the person's fast
 * model, for one short answer. An app's text and photos are lower trust, so words in them must not
 * be able to open a file, run a command or reach an account. Each harness is held to that twice:
 * what it could do that with is switched off, and an answer is thrown away the moment the model
 * reaches for anything else.
 */
export interface ModelAsk {
  label: string;
  system: string;
  prompt: string;
  /** A folder of its own, holding nothing but the photo when there is one. */
  cwd: string;
  /** The photo's file name in `cwd`. */
  photo?: string;
  timeoutSec: number;
}

export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelUnavailableError';
  }
}

interface HeldHarness {
  args(ask: ModelAsk): Promise<string[]>;
  maxTurns(ask: ModelAsk): number;
  /** Where the photo is, as the first words of the instructions. */
  photo(name: string): string;
  /** Whether this event is the model reaching for something it wasn't given. */
  reaches(event: StreamEvent, ask: ModelAsk): boolean;
}

/** Whether a Read opens the photo and nothing else. */
function opensPhoto(input: unknown, ask: ModelAsk): boolean {
  const file = (input as { file_path?: unknown } | null | undefined)?.file_path;
  if (!ask.photo || typeof file !== 'string') return false;
  const folders = [path.resolve(/* turbopackIgnore: true */ ask.cwd)];
  // A folder behind a link has two names, and Claude Code may use either.
  try { folders.push(fs.realpathSync(/* turbopackIgnore: true */ ask.cwd)); } catch { /* only the one it was given */ }
  return folders.some((folder) => path.resolve(/* turbopackIgnore: true */ folder, file) === path.join(/* turbopackIgnore: true */ folder, ask.photo!));
}

/**
 * Claude Code opens the photo with its Read tool, the only one it gets. It reads its own folder
 * freely and has to ask for anything outside it, which an unattended call refuses.
 */
const claude: HeldHarness = {
  args: async (ask) => ['--tools', ask.photo ? 'Read' : '', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'],
  maxTurns: (ask) => ask.photo ? 3 : 1,
  photo: (name) => `Look at the one photo in this folder, ./${name}, and answer about it. Open no other file.`,
  reaches: (event, ask) => event.type === 'tool_call' && !(event.name === 'Read' && opensPhoto(event.input, ask)),
};

/**
 * What a Codex could open, run or reach with. Its read-only sandbox still reads the whole disk, so
 * these are off. Codex refuses to start over a name it doesn't know, and the names change between
 * versions, so only the ones the installed Codex lists are passed.
 */
export const CODEX_FEATURES_OFF = [
  'shell_tool', 'unified_exec', 'code_mode', 'code_mode_host', 'js_repl', 'view_image',
  'apps', 'plugins', 'remote_plugin', 'tool_suggest', 'hooks', 'memories',
  'multi_agent', 'multi_agent_v2', 'goals', 'sleep_tool', 'image_generation',
  'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use',
] as const;

/** The feature names in `codex features list`: one a line, then its stage and whether it's on. */
export function codexFeatureNames(listing: string): Set<string> {
  return new Set(listing.split('\n').map((line) => /^([a-z0-9_]+)\s+\S.*\s(?:true|false)\s*$/.exec(line)?.[1]).filter((name): name is string => Boolean(name)));
}

async function installedCodexFeatures(cwd: string): Promise<Set<string>> {
  const [{ findBinary }, { runtimeContextForHarness }] = await Promise.all([import('@agentex/agent'), import('@/lib/harness/runtime')]);
  const { config } = await runtimeContextForHarness('codex', { cwd });
  const { bin, prefixArgs } = await findBinary('codex', config?.command);
  const { stdout } = await promisify(execFile)(untraced(bin), [...prefixArgs, 'features', 'list'], { cwd, timeout: 10_000 });
  return codexFeatureNames(stdout);
}

/** Codex is handed the photo with the prompt, so it needs no tool at all. */
const codex: HeldHarness = {
  args: async (ask) => {
    const installed = await installedCodexFeatures(ask.cwd).catch(() => new Set<string>());
    // Without a list there is no telling what is still on.
    if (!installed.has('shell_tool')) throw new ModelUnavailableError('Update Codex to use Ri\'s model service for apps');
    return [
      ...CODEX_FEATURES_OFF.filter((name) => installed.has(name)).flatMap((name) => ['--disable', name]),
      '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort="low"',
      // `--image` takes every word up to the next flag, so it is never last.
      ...(ask.photo ? ['--image', ask.photo] : []),
      '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '--ignore-rules',
    ];
  },
  maxTurns: () => 1,
  photo: () => 'Look at the attached photo and answer about it. Use no tool.',
  reaches: (event) => {
    if (event.type === 'tool_call' || event.type === 'tool_result') return true;
    // A web search, a file change or another agent arrives as an item with no event of its own.
    if (event.type !== 'unknown' || !event.subtype?.startsWith('item.')) return false;
    const item = (event.raw as { item?: { type?: unknown } } | null)?.item;
    // Codex also reports its own notices this way, such as a feature that is off.
    return item?.type !== 'error';
  },
};

/** The harnesses Ri can hold to one answer. The rest have no switch for their own tools. */
const HELD: Record<HarnessId, HeldHarness | null> = { claude, codex, cursor: null, opencode: null, antigravity: null };

export async function askAppModel(ask: ModelAsk, signal: AbortSignal): Promise<string> {
  const { resolveBackgroundHarness, runHarnessText } = await import('@/lib/harness/one-shot');
  const harness = resolveBackgroundHarness();
  const held = HELD[harness];
  if (!held) throw new ModelUnavailableError('Ri\'s model service for apps needs Claude or Codex as the default harness');
  const stop = new AbortController();
  const { text } = await runHarnessText({
    label: ask.label, prompt: ask.prompt, cwd: ask.cwd, timeoutSec: ask.timeoutSec,
    system: ask.photo ? `${held.photo(ask.photo)} ${ask.system}` : ask.system,
    tier: 'fast', maxTurns: held.maxTurns(ask), requiredHarness: harness, allowedTools: [], skipPermissions: false,
    extraArgs: await held.args(ask),
    signal: AbortSignal.any([signal, stop.signal]),
    onEvent: (event) => { if (held.reaches(event, ask)) stop.abort(); },
  });
  // A harness that finished before the stop reached it still doesn't get its answer through.
  stop.signal.throwIfAborted();
  return text;
}
