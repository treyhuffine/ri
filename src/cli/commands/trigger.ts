/**
 * `<cli> trigger …` — ergonomic CLI surface for scheduled work.
 *
 * Wraps Ri's `create_trigger`, `list_triggers`,
 * `update_trigger`, `delete_trigger`, `run_trigger`,
 * `cancel_run`, etc. with friendlier flag shapes, name-based lookups,
 * and pretty terminal output. Everything routes through `dispatchAction`
 * so the behavior matches the MCP transport exactly.
 *
 * Also registers `<cli> runs` and `<cli> spend` since they share the
 * runs surface.
 */

import fs from 'node:fs';
import readline from 'node:readline';
import { Command } from 'commander';
import { dispatchAction } from '../lib/dispatch';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import type { TriggerRecord, RunRecord, TriggerWithLastRun } from '@/db/types';

export function registerTriggerCommands(program: Command) {
  registerTriggerCommand(program);
  registerRunsCommand(program);
  registerSpendCommand(program);
}

// ── trigger ────────────────────────────────────────────────

function registerTriggerCommand(program: Command) {
  const trigger = program
    .command('trigger')
    .description('Manage scheduled agent work (cron, interval, one-shot, webhook).');

  trigger
    .command('create')
    .description(
      'Create a new trigger. Prefer the friendly cadence flags ' +
        '(--manual / --hourly / --daily-at / --weekly-on / --monthly-on / --webhook / --cron) ' +
        'over the low-level --cron/--every/--at trio.',
    )
    .requiredOption('--name <name>', 'Human-facing name. Unique within scope.')
    .option('--prompt <prompt>', 'Prompt text. One of --prompt or --prompt-file is required.')
    .option('--prompt-file <path>', 'Path to a file containing the prompt text.')
    .option('--description <text>', 'Short description (shown alongside the name).')
    // ── Friendly cadence ──
    .option('--manual', 'No automatic firing. Only fires via `ri trigger run`.')
    .option('--hourly', 'Fire at the top of every hour.')
    .option('--daily-at <time>', 'Fire daily at HH:MM (e.g. 09:00).')
    .option('--weekly-on <day>', 'Weekday: monday|tuesday|... (use with --at).')
    .option('--monthly-on <day>', 'Day of month 1-28 (use with --at).', Number)
    .option('--at <time>', 'HH:MM time, used with --weekly-on / --monthly-on.')
    // ── Raw cadence (advanced) ──
    .option('--cron <expr>', '5-field cron expression (advanced).')
    .option('--every <seconds>', 'Interval in seconds.', Number)
    .option('--run-at <iso>', 'Absolute ISO timestamp for a one-shot trigger.')
    .option('--webhook', 'Webhook-triggered trigger.')
    .option('--timezone <tz>', 'IANA timezone for cron interpretation.', 'UTC')
    // ── Target / provider ──
    .option(
      '--target <kind>',
      'workspace (a fresh chat in that agent each fire) | coordinator (a fresh Ri chat each fire) | ' +
        'session (one existing chat each fire)',
      'workspace',
    )
    .option('--workspace <id-or-slug>', 'Target workspace (required when target=workspace).')
    .option(
      '--session <chat-id>',
      'Chat each fire sends to (target=session). Run from inside a chat, omit it to target that chat.',
    )
    .option(
      '--provider <id>',
      `Who runs it: ${KNOWN_HARNESS_IDS.join(' | ')}. Defaults to your default provider.`,
    )
    // ── Per-run overrides ──
    .option('--model <model>', 'Per-run model override. Must belong to the provider.')
    .option('--effort <level>', 'low | medium | high | xhigh | max | ultra (which levels a model has varies)')
    .option('--ultracode', "Claude Code's Ultracode, on top of the effort: it plans and runs workflows of subagents by itself.")
    .option('--timeout <seconds>', 'Run timeout (seconds).', Number)
    .option(
      '--active-hours <start-end>',
      'Active-hours window, e.g. 09:00-17:00. Only fires inside the window.',
    )
    .option(
      '--concurrency <policy>',
      'skip_if_running | coalesce_if_active | allow_concurrent. Defaults to skip_if_running for ' +
        'target=session, coalesce_if_active otherwise.',
    )
    .action(async (opts) => {
      const promptText = opts.promptFile
        ? fs.readFileSync(opts.promptFile, 'utf8')
        : opts.prompt;
      if (!promptText || !promptText.trim()) {
        process.stderr.write(
          'Provide --prompt "..." or --prompt-file <path>.\n',
        );
        process.exit(1);
      }

      // Compile friendly cadence flags into kind + cronExpression. Raw
      // --cron / --every / --run-at / --webhook still win if set —
      // they're the low-level escape hatch.
      const compiled = await compileCadence(opts);

      const [startHours, endHours] = parseActiveHours(opts.activeHours);
      const input: Record<string, unknown> = {
        name: opts.name,
        description: opts.description ?? null,
        prompt: promptText,
        ...(opts.provider ? { provider: opts.provider } : {}),
        targetKind: opts.target,
        workspaceId: opts.workspace ?? null,
        ...(opts.session ? { targetSessionId: opts.session } : {}),
        kind: compiled.kind,
        cronExpression: compiled.cronExpression,
        intervalSeconds: compiled.intervalSeconds,
        runAt: compiled.runAt,
        timezone: opts.timezone,
        model: opts.model ?? null,
        effort: opts.effort ?? null,
        ...(opts.ultracode ? { ultracode: true } : {}),
        timeoutSeconds: opts.timeout,
        activeHoursStart: startHours,
        activeHoursEnd: endHours,
        ...(opts.concurrency ? { concurrencyPolicy: opts.concurrency } : {}),
      };
      const envelope = await dispatchAction('create_trigger', input);
      unwrapAndPrint(envelope);
    });

  trigger
    .command('list')
    .description('List triggers.')
    .option('--enabled', 'Only enabled triggers.')
    .option('--workspace <id>', 'Restrict to a workspace.')
    .action(async (opts) => {
      const envelope = await dispatchAction('list_triggers', {
          ...(opts.enabled ? { enabled: true } : {}),
          ...(opts.workspace ? { workspaceId: opts.workspace } : {}),
        });
      if (!envelope.ok) return printErrorAndExit(envelope);
      printTriggerTable(envelope.result as TriggerWithLastRun[]);
    });

  trigger
    .command('show <idOrName>')
    .description('Show a trigger in detail.')
    .action(async (idOrName) => {
      const result = await resolveTriggerByIdOrName(idOrName);
      console.log(JSON.stringify(result, null, 2));
    });

  trigger
    .command('run <idOrName>')
    .description('Fire a trigger immediately (records as a manual run).')
    .option('--wait', 'Block until the run terminates.')
    .action(async (idOrName) => {
      const trigger = await resolveTriggerByIdOrName(idOrName);
      const envelope = await dispatchAction('run_trigger', { id: trigger.id });
      unwrapAndPrint(envelope);
      // --wait poll loop omitted for V1 — the run row is durable in
      // the DB; `ri run show <id>` covers the status check.
    });

  trigger
    .command('pause <idOrName>')
    .description('Disable a trigger. Existing runs are unaffected.')
    .action(async (idOrName) => {
      const target = await resolveTriggerByIdOrName(idOrName);
      const envelope = await dispatchAction('update_trigger', { id: target.id, enabled: false });
      unwrapAndPrint(envelope);
    });

  trigger
    .command('resume <idOrName>')
    .description('Re-enable a previously paused trigger.')
    .action(async (idOrName) => {
      const target = await resolveTriggerByIdOrName(idOrName);
      const envelope = await dispatchAction('update_trigger', { id: target.id, enabled: true, disabledReason: null });
      unwrapAndPrint(envelope);
    });

  trigger
    .command('edit <idOrName>')
    .description('Patch a trigger (prompt, cadence, provider, model, effort, Ultracode).')
    .option('--prompt <text>', 'New prompt text')
    .option('--cron <expr>', 'New cron expression')
    .option('--every <seconds>', 'New interval in seconds', Number)
    .option('--timezone <tz>', 'New timezone')
    .option('--enabled <bool>', 'true | false', (v: string) => v === 'true')
    .option(
      '--provider <id>',
      'Switch who runs it. Resets model, effort and Ultracode to the provider defaults unless they are also passed.',
    )
    .option('--model <model>', 'New model. Pass "default" to clear back to the provider default.')
    .option('--effort <level>', 'low | medium | high | xhigh | max | ultra, or "default" to clear.')
    .option('--ultracode <bool>', "true | false. Claude Code's Ultracode, on top of the effort.", (v: string) => v === 'true')
    .action(async (idOrName, opts) => {
      const target = await resolveTriggerByIdOrName(idOrName);
      const patch: Record<string, unknown> = { id: target.id };
      if (opts.prompt) patch.prompt = opts.prompt;
      if (opts.cron) patch.cronExpression = opts.cron;
      if (opts.every) patch.intervalSeconds = opts.every;
      if (opts.timezone) patch.timezone = opts.timezone;
      if (opts.enabled !== undefined) patch.enabled = opts.enabled;
      if (opts.provider) patch.provider = opts.provider;
      if (opts.model) patch.model = opts.model === 'default' ? null : opts.model;
      if (opts.effort) patch.effort = opts.effort === 'default' ? null : opts.effort;
      if (opts.ultracode !== undefined) patch.ultracode = opts.ultracode;
      const envelope = await dispatchAction('update_trigger', patch);
      unwrapAndPrint(envelope);
    });

  trigger
    .command('delete <idOrName>')
    .description('Delete a trigger. Runs survive with trigger_id=NULL.')
    .option('--force', 'Skip the confirmation prompt.')
    .action(async (idOrName, opts) => {
      const target = await resolveTriggerByIdOrName(idOrName);
      if (!opts.force) {
        const ans = await readLine(`Delete trigger "${target.name}" (${target.id})? [y/N] `);
        if (ans.toLowerCase() !== 'y' && ans.toLowerCase() !== 'yes') {
          console.log('Aborted.');
          return;
        }
      }
      const envelope = await dispatchAction('delete_trigger', { id: target.id });
      unwrapAndPrint(envelope);
    });
}

// ── runs ────────────────────────────────────────────────────

function registerRunsCommand(program: Command) {
  program
    .command('runs')
    .description('List recent runs across all triggers + manual chats.')
    .option('--unread', 'Only runs whose chat is still unread.')
    .option('--status <s>', 'Filter by status.')
    .option('--trigger <t>', 'Filter by trigger.')
    .option('--trigger-id <id>', 'Filter by trigger id.')
    .option('--limit <n>', 'Max rows.', Number)
    .action(async (opts) => {
      // Accept either `--status running` (single) or `--status running,failed`
      // (multi). Splitting before forwarding lets the Zod union match
      // the array branch.
      const splitMulti = (raw: string | undefined): string | string[] | undefined =>
        raw == null
          ? undefined
          : raw.includes(',')
            ? raw.split(',').map((s) => s.trim()).filter(Boolean)
            : raw;
      const envelope = await dispatchAction('list_runs', {
          ...(opts.status ? { status: splitMulti(opts.status) } : {}),
          ...(opts.trigger ? { trigger: splitMulti(opts.trigger) } : {}),
          ...(opts.triggerId ? { triggerId: opts.triggerId } : {}),
          ...(opts.limit ? { limit: opts.limit } : { limit: 25 }),
        });
      if (!envelope.ok) return printErrorAndExit(envelope);
      printRunTable(envelope.result as RunRecord[]);
    });

  const run = program
    .command('run')
    .description('Operate on a single run.');

  run
    .command('show <id>')
    .description('Fetch a single run.')
    .action(async (id) => {
      const envelope = await dispatchAction('get_run', { id });
      unwrapAndPrint(envelope);
    });

  run
    .command('cancel <id>')
    .description('Cancel an in-flight run (SIGTERM the executor).')
    .action(async (id) => {
      const envelope = await dispatchAction('cancel_run', { id });
      unwrapAndPrint(envelope);
    });
}

// ── spend ───────────────────────────────────────────────────

function registerSpendCommand(program: Command) {
  program
    .command('spend')
    .description('Spending rollups across runs (today / week / month).')
    .option('--by <group>', 'Group by harness or trigger.')
    .action(async (opts) => {
      // We compute the rollup client-side from list_runs since V1 has
      // no dedicated spend Ri action.
      const since = new Date();
      since.setUTCDate(1);
      since.setUTCHours(0, 0, 0, 0);
      const envelope = await dispatchAction('list_runs', { since: since.toISOString(), limit: 500 });
      if (!envelope.ok) return printErrorAndExit(envelope);
      const runs = envelope.result as RunRecord[];
      const now = new Date();
      const today = sumWhere(runs, (r) =>
        r.startedAt != null && sameUtcDay(r.startedAt, now),
      );
      const weekStart = new Date(now);
      weekStart.setUTCDate(weekStart.getUTCDate() - 6);
      weekStart.setUTCHours(0, 0, 0, 0);
      const week = sumWhere(runs, (r) => r.startedAt != null && r.startedAt >= weekStart.toISOString());
      const monthStart = since.toISOString();
      const month = sumWhere(runs, (r) => r.startedAt != null && r.startedAt >= monthStart);

      console.log(`Today: $${today.toFixed(4)}`);
      console.log(`Week:  $${week.toFixed(4)}`);
      console.log(`Month: $${month.toFixed(4)}`);

      if (opts.by === 'harness' || opts.by === 'trigger') {
        const keyOf = (r: RunRecord) =>
          opts.by === 'harness' ? r.harness : (r.triggerId ?? 'manual');
        const byKey = new Map<string, number>();
        for (const r of runs) {
          const k = keyOf(r);
          byKey.set(k, (byKey.get(k) ?? 0) + (r.costUsd ?? 0));
        }
        console.log(`\nBy ${opts.by}:`);
        for (const [k, v] of byKey) {
          console.log(`  ${k.padEnd(40)}  $${v.toFixed(4)}`);
        }
      }
    });
}

// ── helpers ─────────────────────────────────────────────────

interface ActionEnvelope {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; suggestion?: string };
}

function unwrapAndPrint(envelope: ActionEnvelope) {
  if (!envelope.ok) return printErrorAndExit(envelope);
  process.stdout.write(JSON.stringify(envelope.result, null, 2) + '\n');
}

function printErrorAndExit(envelope: ActionEnvelope) {
  process.stderr.write(JSON.stringify(envelope, null, 2) + '\n');
  process.exit(1);
}

async function resolveTriggerByIdOrName(idOrName: string): Promise<TriggerRecord> {
  // Try id first.
  const byId = await dispatchAction('get_trigger', { id: idOrName });
  if (byId.ok) return byId.result as TriggerRecord;
  // Fall back to name (brain-level scope).
  const byName = await dispatchAction('get_trigger', { name: idOrName, workspaceId: null });
  if (byName.ok) return byName.result as TriggerRecord;
  printErrorAndExit(byName as ActionEnvelope);
  throw new Error('unreachable');
}

/**
 * Resolve the trigger's cadence from CLI flags. Friendly flags
 * (--manual / --hourly / --daily-at / --weekly-on / --monthly-on /
 * --webhook) take priority; --cron / --every / --run-at are the
 * advanced escape hatch.
 *
 * Returns the four fields the create_trigger action needs:
 * `{ kind, cronExpression, intervalSeconds, runAt }`.
 */
async function compileCadence(opts: Record<string, unknown>): Promise<{
  kind: string;
  cronExpression: string | null;
  intervalSeconds: number | null;
  runAt: string | null;
}> {
  const { frequencyToTrigger } = await import('@/lib/scheduler/frequency');

  // Friendly cadence first.
  if (opts.manual) {
    return { kind: 'manual', cronExpression: null, intervalSeconds: null, runAt: null };
  }
  if (opts.webhook) {
    return { kind: 'webhook', cronExpression: null, intervalSeconds: null, runAt: null };
  }
  if (opts.hourly) {
    const c = frequencyToTrigger({ kind: 'hourly' });
    return { kind: c.kind, cronExpression: c.cronExpression, intervalSeconds: null, runAt: null };
  }
  if (opts.dailyAt) {
    const c = frequencyToTrigger({ kind: 'daily', time: opts.dailyAt as string });
    return { kind: c.kind, cronExpression: c.cronExpression, intervalSeconds: null, runAt: null };
  }
  if (opts.weeklyOn) {
    const weekday = parseWeekday(opts.weeklyOn as string);
    if (!opts.at) throw new Error('--weekly-on requires --at HH:MM');
    const c = frequencyToTrigger({ kind: 'weekly', weekday, time: opts.at as string });
    return { kind: c.kind, cronExpression: c.cronExpression, intervalSeconds: null, runAt: null };
  }
  if (opts.monthlyOn) {
    if (!opts.at) throw new Error('--monthly-on requires --at HH:MM');
    const c = frequencyToTrigger({
      kind: 'monthly',
      dayOfMonth: opts.monthlyOn as number,
      time: opts.at as string,
    });
    return { kind: c.kind, cronExpression: c.cronExpression, intervalSeconds: null, runAt: null };
  }

  // Advanced raw cadence.
  if (opts.cron) {
    return { kind: 'cron', cronExpression: opts.cron as string, intervalSeconds: null, runAt: null };
  }
  if (opts.every) {
    return { kind: 'every', cronExpression: null, intervalSeconds: opts.every as number, runAt: null };
  }
  if (opts.runAt) {
    return { kind: 'at', cronExpression: null, intervalSeconds: null, runAt: opts.runAt as string };
  }

  throw new Error(
    'Pick a cadence: --manual, --hourly, --daily-at, --weekly-on, --monthly-on, --webhook, ' +
      '--cron, --every, or --run-at.',
  );
}

const WEEKDAY_NAMES: Record<string, 0 | 1 | 2 | 3 | 4 | 5 | 6> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

function parseWeekday(spec: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  const key = spec.trim().toLowerCase();
  const v = WEEKDAY_NAMES[key];
  if (v == null) {
    throw new Error(
      `--weekly-on "${spec}": expected monday|tuesday|wednesday|thursday|friday|saturday|sunday`,
    );
  }
  return v;
}

function parseActiveHours(spec?: string): [string | null, string | null] {
  if (!spec) return [null, null];
  const m = spec.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
  if (!m) throw new Error(`--active-hours must look like 09:00-17:00, got "${spec}"`);
  return [m[1], m[2]];
}

function sumWhere(runs: RunRecord[], pred: (r: RunRecord) => boolean): number {
  let sum = 0;
  for (const r of runs) if (pred(r)) sum += r.costUsd ?? 0;
  return sum;
}

function sameUtcDay(iso: string, ref: Date): boolean {
  const d = new Date(iso);
  return (
    d.getUTCFullYear() === ref.getUTCFullYear() &&
    d.getUTCMonth() === ref.getUTCMonth() &&
    d.getUTCDate() === ref.getUTCDate()
  );
}

function printTriggerTable(rows: TriggerWithLastRun[]) {
  if (rows.length === 0) {
    console.log('No triggers.');
    return;
  }
  const header = ['NAME', 'KIND', 'TARGET', 'PROVIDER', 'ENABLED', 'NEXT FIRE', 'LAST'];
  const data = rows.map((s) => [
    s.name,
    s.kind,
    s.targetKind,
    s.provider ?? '-',
    s.enabled ? 'yes' : 'no',
    s.nextRunAt ? humanize(s.nextRunAt) : '-',
    s.lastRunStatus ?? '-',
  ]);
  printTable(header, data);
}

function printRunTable(rows: RunRecord[]) {
  if (rows.length === 0) {
    console.log('No runs.');
    return;
  }
  const header = ['ID', 'TRIGGER', 'STATUS', 'STARTED', 'COST', 'SUMMARY'];
  const data = rows.map((r) => [
    r.id.slice(0, 8),
    r.triggerKind,
    r.status,
    r.startedAt ? humanize(r.startedAt) : '-',
    r.costUsd != null ? `$${(r.costUsd ?? 0).toFixed(4)}` : '-',
    (r.summary ?? '').slice(0, 50),
  ]);
  printTable(header, data);
}

function printTable(header: string[], rows: string[][]) {
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)),
  );
  const pad = (cells: string[]) =>
    cells.map((c, i) => (c ?? '').padEnd(widths[i])).join('  ');
  console.log(pad(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of rows) console.log(pad(row));
}

function humanize(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 16);
}

/**
 * Single-line interactive prompt. Uses `readline.question` so a normal
 * Enter terminates the line; the previous implementation waited for
 * stdin `end`, which only fires on EOF (Ctrl-D) and made `ri trigger
 * delete <name>` hang forever.
 */
function readLine(prompt = ''): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}
