/** Last successful display catalog. Launch validation never reads this file. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ProviderRuntimeContext } from '@agentex/agent';
import { getConfigDir } from '@/lib/config/paths';
import { HARNESS_REGISTRY, type HarnessId } from './registry';
import type { HarnessModelsResponse } from './options';
import { z } from 'zod/v4';
import { DEFAULT_EFFORT_LEVELS, EFFORT_LEVELS } from '@/db/types';

export interface ModelCatalogIdentity {
  file: string;
  account: string;
  binary: string;
}
export interface SavedModelCatalog {
  version: 1;
  account: string;
  binary: string;
  observedAt: number;
  value: HarnessModelsResponse;
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const model = z.object({
  id: z.string(), label: z.string(), hint: z.string().optional(),
  supportedEfforts: z.array(z.enum(EFFORT_LEVELS)).optional(), defaultEffort: z.enum(DEFAULT_EFFORT_LEVELS).optional(),
  serviceTiers: z.array(z.object({ id: z.string(), name: z.string(), description: z.string().optional(), availability: z.enum(['available', 'unavailable', 'unknown']).optional(), reason: z.string().optional() })).optional(),
  defaultServiceTier: z.string().optional(), supportsUltracode: z.boolean().optional(), provider: z.string().optional(), providerName: z.string().optional(),
  variants: z.array(z.object({ id: z.string(), name: z.string(), description: z.string().optional(), isDefault: z.boolean().optional(), disabled: z.boolean().optional() })).optional(),
  contextWindow: z.number().optional(), maxOutputTokens: z.number().optional(), inputCostPerMillion: z.number().optional(), outputCostPerMillion: z.number().optional(),
  supportsImages: z.boolean().optional(), supportsTools: z.boolean().optional(), availability: z.enum(['available', 'unavailable']).optional(), availabilityReason: z.string().optional(),
});
const snapshot = z.object({ version: z.literal(1), account: z.string(), binary: z.string(), observedAt: z.number().finite(), value: z.object({ source: z.literal('provider'), models: z.array(model).min(1) }) });

function fileIdentity(file: string): unknown[] {
  try {
    const stat = fs.statSync(/* turbopackIgnore: true */ file);
    return [file, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
  } catch { return [file, null]; }
}

function claudeAccountIdentity(file: string): unknown[] {
  try {
    const config = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8'));
    // Claude also writes startup counters and project history here. Those
    // writes do not change which account supplies this model catalog.
    return [file, config.oauthAccount ?? null, config.primaryApiKey ?? null];
  } catch { return [file, null]; }
}

/** File metadata catches native login/config edits without reading credentials. */
export function modelCatalogIdentity(harness: HarnessId, cwd: string, runtime: ProviderRuntimeContext): ModelCatalogIdentity {
  const env = { ...process.env, ...runtime.env };
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  const at = (...parts: string[]) => path.resolve(/* turbopackIgnore: true */ cwd, ...parts);
  const claude = at(env.CLAUDE_CONFIG_DIR ?? path.join(/* turbopackIgnore: true */ home, '.claude'));
  const codex = at(env.CODEX_HOME ?? path.join(/* turbopackIgnore: true */ home, '.codex'));
  const config = at(env.OPENCODE_CONFIG_DIR ?? path.join(/* turbopackIgnore: true */ env.XDG_CONFIG_HOME ?? path.join(/* turbopackIgnore: true */ home, '.config'), 'opencode'));
  const files: Record<HarnessId, string[]> = {
    claude: [at(claude, '.credentials.json'), at(claude, 'settings.json'), at(cwd, '.claude/settings.json'), at(cwd, '.claude/settings.local.json')],
    codex: [at(codex, 'auth.json'), at(codex, 'config.toml'), at(cwd, '.codex/config.toml')],
    cursor: [at(getConfigDir(), 'agents/credentials.json'), at(home, '.cursor/cli-config.json')],
    opencode: [at(env.XDG_DATA_HOME ?? path.join(/* turbopackIgnore: true */ home, '.local/share'), 'opencode/auth.json'), at(config, 'opencode.json'), at(config, 'opencode.jsonc'), at(env.OPENCODE_CONFIG ?? 'opencode.json'), at(cwd, 'opencode.jsonc')],
    antigravity: [at(home, '.gemini/antigravity-cli/settings.json'), at(env.GEMINI_CONFIG_DIR ?? path.join(/* turbopackIgnore: true */ home, '.gemini'), 'oauth_creds.json')],
  };
  const defaults: Record<HarnessId, string> = { claude: 'claude', codex: 'codex', cursor: 'agent', opencode: 'opencode', antigravity: 'agy' };
  const command = runtime.config?.command ?? env[HARNESS_REGISTRY[harness].commandEnv]?.trim() ?? defaults[harness];
  const suffixes = process.platform === 'win32' ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')] : [''];
  const candidates = path.isAbsolute(command) || command.includes('/') || command.includes('\\')
    ? [at(command)]
    : (env.PATH ?? env.Path ?? '').split(path.delimiter).flatMap(dir => suffixes.map(suffix => at(dir, command + suffix)));
  const executable = candidates.find(file => {
    try { return fs.statSync(/* turbopackIgnore: true */ file).isFile(); } catch { return false; }
  });
  const relevantEnv = Object.entries(env)
    .filter(([key, value]) => value !== undefined && /^(ANTHROPIC_|OPENAI_|AZURE_|AWS_|CLAUDE_|CODEX_|CURSOR_|OPENCODE_|GEMINI_|GOOGLE_|AGY_|XDG_)/.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  return {
    file: path.join(/* turbopackIgnore: true */ getConfigDir(), 'model-catalogs', `${harness}-${digest(cwd)}.json`),
    account: digest([harness, cwd, home, runtime.config, runtime.env, relevantEnv, files[harness].map(fileIdentity), harness === 'claude' ? claudeAccountIdentity(at(home, '.claude.json')) : null]),
    binary: digest([command, executable ? fileIdentity(executable) : null]),
  };
}

export function readModelCatalog(identity: ModelCatalogIdentity): SavedModelCatalog | undefined {
  try {
    const saved = snapshot.parse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ identity.file, 'utf8')));
    if (saved.account === identity.account) return saved;
  } catch { /* Missing or invalid snapshots are disposable. */ }
}

/** Account/setup changes discard saved catalogs as well as in-process state. */
export function clearSavedModelCatalogs(harness?: HarnessId): void {
  const dir = path.join(/* turbopackIgnore: true */ getConfigDir(), 'model-catalogs');
  try {
    for (const name of fs.readdirSync(/* turbopackIgnore: true */ dir)) {
      if (/^(claude|codex|cursor|opencode|antigravity)-[a-f0-9]{64}\.json$/.test(name) && (!harness || name.startsWith(`${harness}-`))) {
        fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, name), { force: true });
      }
    }
  } catch { /* An absent or read-only cache needs no cleanup. */ }
}

export function writeModelCatalog(identity: ModelCatalogIdentity, value: HarnessModelsResponse): SavedModelCatalog {
  const saved: SavedModelCatalog = { version: 1, account: identity.account, binary: identity.binary, observedAt: Date.now(), value };
  try {
    fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(identity.file), { recursive: true });
    const tmp = `${identity.file}.${process.pid}.tmp`;
    fs.writeFileSync(/* turbopackIgnore: true */ tmp, JSON.stringify(saved), { mode: 0o600 });
    fs.renameSync(/* turbopackIgnore: true */ tmp, identity.file);
  } catch { /* In-memory reuse still works when the config folder is read-only. */ }
  return saved;
}
