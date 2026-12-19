/**
 * How the rate limits pill words a harness's limits. Pure and client-safe.
 *
 * Every bucket is its own row. Agentex's rule is that independent windows are
 * never added together or collapsed into one reset (docs/telemetry.md in
 * @agentex/agent), so a 5-hour window, a weekly window and a weekly Opus
 * window each show their own percentage and reset.
 *
 * What each harness actually reports (live reads, 2026-10-09) shaped three
 * rules: Claude Code's usage read lists every allowance twice, as named
 * windows and again in a `limits` collection, so the collection is left out
 * when the named windows are there. A pool with no name (Claude's
 * "iguana_necktie" credit) shows once it's in use. Extra usage is one line of
 * state, never a percentage bar.
 */
import type { UserStateRecord } from '@/db/types';
import type { StoredRateLimitBucket } from './rate-limits';

export interface RateLimitRow {
  key: string;
  label: string;
  /** Measured use, 0 to 100 or above. Absent when unknown or reset since. */
  percent?: number;
  /** Short text in place of, or beside, the percentage. */
  detail?: string;
  /** When it resets, already worded ("resets 3:40 PM"). */
  reset?: string;
  /** The provider says this allowance is used up or blocking. */
  blocked: boolean;
  /** How close to the limit: normal (blue), warn from 80% (yellow), critical from 90% or when blocked (red). */
  tone: RateLimitTone;
}

export type RateLimitTone = 'normal' | 'warn' | 'critical';

/** Without a known reset, an old reading cannot keep a warning lit forever. */
export const RATE_LIMIT_WARNING_MAX_AGE_MS = 10 * 60_000;

/** Keep the last report until its reset, even when provider refreshes fail. */
export function rateLimitWarningExpiresAt(bucket: Pick<StoredRateLimitBucket, 'observedAt' | 'resetAt'>): number {
  const observedAt = Date.parse(bucket.observedAt);
  if (!Number.isFinite(observedAt)) return NaN;
  const resetAt = Date.parse(bucket.resetAt ?? '');
  return Number.isFinite(resetAt) ? resetAt : observedAt + RATE_LIMIT_WARNING_MAX_AGE_MS;
}

/** The levels that can highlight Usage, lowest first. */
export const USAGE_WARNING_THRESHOLDS = [
  { percent: 0, field: 'usageWarningAboveZero', tone: 'normal', defaultOn: false },
  { percent: 50, field: 'usageWarning50', tone: 'normal', defaultOn: true },
  { percent: 80, field: 'usageWarning80', tone: 'warn', defaultOn: true },
  { percent: 90, field: 'usageWarning90', tone: 'critical', defaultOn: true },
] as const;

export type UsageWarningThreshold = (typeof USAGE_WARNING_THRESHOLDS)[number];

export function enabledUsageWarnings(
  preference?: Partial<Pick<UserStateRecord, UsageWarningThreshold['field']>>,
): UsageWarningThreshold[] {
  return USAGE_WARNING_THRESHOLDS.filter((threshold) => preference?.[threshold.field] ?? threshold.defaultOn);
}

/**
 * The most urgent current allowance, never a sum of independent windows. It
 * appears at the lowest threshold that's on and takes the tone of the highest
 * one it has reached, so each button changes something whatever the others
 * say. Confirmed enforcement isn't a level: any threshold being on shows it.
 */
export function rateLimitWarning(
  buckets: StoredRateLimitBucket[],
  thresholds: readonly UsageWarningThreshold[],
  now = new Date(),
): RateLimitRow | undefined {
  if (!thresholds.length) return undefined;
  // Normalize duplicates before filtering expiry: an old named window
  // must not make its repeated collection look like a separate allowance.
  const current = new Set(buckets.filter((bucket) => now.getTime() < rateLimitWarningExpiresAt(bucket)).map((bucket) => bucket.id));
  return rateLimitRows(buckets, now)
    .flatMap((row) => {
      const used = row.percent ?? 0;
      const tone = row.blocked ? 'critical' : thresholds.findLast(({ percent }) => used > 0 && used >= percent)?.tone;
      return tone && current.has(row.key) ? [{ ...row, tone }] : [];
    })
    .sort(byUrgency)[0];
}

/** Closest to stopping work first: a reached limit, then the fullest allowance. */
export function byUrgency(a: Pick<RateLimitRow, 'blocked' | 'percent'>, b: Pick<RateLimitRow, 'blocked' | 'percent'>): number {
  return Number(b.blocked) - Number(a.blocked) || (b.percent ?? 0) - (a.percent ?? 0);
}

export function rateLimitStatus(row: RateLimitRow): string | undefined {
  if (row.blocked) return 'Limit reached';
  if ((row.percent ?? 0) >= 100) return 'Plan allowance used up';
  if (row.tone === 'critical') return 'Almost used up';
  if (row.tone === 'warn') return 'Near limit';
}

/** Usage counts up toward the limit, so the color rises with it. */
export function rateLimitTone(percent: number | undefined, blocked: boolean): RateLimitTone {
  if (blocked || (percent ?? 0) >= 90) return 'critical';
  return (percent ?? 0) >= 80 ? 'warn' : 'normal';
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Claude's live windows carry ids but no duration. Display names only; the
// ids stay opaque everywhere else.
const WINDOW_NAMES: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly',
  seven_day_sonnet: 'Weekly',
};

const BLOCKING = new Set(['exceeded', 'blocked', 'limited', 'throttled', 'rejected', 'rate_limit_reached']);

/** An explicit `allowed` wins: Codex marks its pool allowed while credits carry on past a full window. */
function isBlocked(bucket: StoredRateLimitBucket): boolean {
  const { allowed, status } = bucket.enforcement ?? {};
  if (allowed !== undefined) return !allowed;
  return BLOCKING.has((status ?? '').toLowerCase());
}

/** Claude Code's repeat of its named windows (see the module comment). */
const REPEATED_COLLECTION = 'limits';

function durationName(ms: number): string {
  if (ms < DAY) return `${Math.round(ms / HOUR)}-hour`;
  const days = Math.round(ms / DAY);
  if (days === 7) return 'Weekly';
  if (days >= 28 && days <= 31) return 'Monthly';
  return `${days}-day`;
}

function humanize(id: string): string {
  const words = decodeURIComponent(id).replace(/[_:]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "out_of_credits" → "Out of credits". */
function sentence(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A numeric balance to two decimals with separators. Anything else as given. */
function formatBalance(balance: string): string {
  const value = Number(balance);
  return Number.isFinite(value) ? value.toLocaleString([], { maximumFractionDigits: 2 }) : balance;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function poolOf(bucket: StoredRateLimitBucket): string | undefined {
  return bucket.applicability.kind === 'provider_pool' ? bucket.applicability.pool : undefined;
}

function windowLabel(bucket: StoredRateLimitBucket, prefixPool: boolean): string {
  if (bucket.credits) return 'Credits';
  if (bucket.overage) return 'Extra usage';
  const base = bucket.durationMs !== undefined
    ? durationName(bucket.durationMs)
    : WINDOW_NAMES[bucket.id] ?? bucket.label ?? humanize(bucket.id);
  const family = bucket.applicability.kind === 'model_family' ? ` ${capitalize(bucket.applicability.family)}` : '';
  const pool = prefixPool && bucket.durationMs !== undefined ? `${bucket.label ?? poolOf(bucket)} ` : '';
  return `${pool}${base}${family}`;
}

/** "resets 3:40 PM", "resets Mon 9 AM", "resets Oct 14". */
export function resetLabel(resetAt: string, now = new Date()): string {
  // Providers report a reset a few milliseconds either side of the minute.
  const at = new Date(Math.round(Date.parse(resetAt) / 60_000) * 60_000);
  if (at.getTime() <= now.getTime()) return 'reset since';
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: at.getMinutes() ? '2-digit' : undefined });
  if (at.toDateString() === now.toDateString()) return `resets ${time}`;
  if (at.getTime() - now.getTime() < 6 * DAY) return `resets ${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `resets ${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

/** "just now", "4 min ago", "3 hr ago", "Oct 7". */
export function ageLabel(observedAt: string, now = new Date()): string {
  const ms = now.getTime() - new Date(observedAt).getTime();
  if (ms < 60_000) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} hr ago`;
  return new Date(observedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const KNOWN_DURATIONS: Record<string, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY, seven_day_opus: 7 * DAY, seven_day_sonnet: 7 * DAY };

/** Shared windows, then model windows, then credits, then extra usage. Shortest first within each. */
function rank(bucket: StoredRateLimitBucket): [number, number] {
  const group = bucket.credits ? 2
    : bucket.overage ? 3
      : bucket.applicability.kind === 'model_family' || bucket.collectionId ? 1 : 0;
  return [group, bucket.durationMs ?? KNOWN_DURATIONS[bucket.id] ?? Number.MAX_SAFE_INTEGER];
}

function unnamedPool(bucket: StoredRateLimitBucket): boolean {
  return bucket.applicability.kind === 'provider_pool' && !bucket.label && bucket.durationMs === undefined
    && !WINDOW_NAMES[bucket.id] && !bucket.collectionId && !bucket.credits && !bucket.overage;
}

/** The rows for one harness, shortest window first. */
export function rateLimitRows(buckets: StoredRateLimitBucket[], now = new Date()): RateLimitRow[] {
  const named = buckets.some((b) => !b.collectionId && !b.overage && !b.credits && b.usedPercent !== undefined);
  // Chat events and reads name extra usage differently. Keep the newest.
  const extra = buckets.filter((b) => b.overage).sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];
  const shown = buckets.filter((b) => (!named || b.collectionId !== REPEATED_COLLECTION) && (!b.overage || b === extra));
  const pools = new Set(shown.filter((b) => b.durationMs !== undefined).map(poolOf).filter(Boolean));
  const rows: Omit<RateLimitRow, 'tone'>[] = [];
  const sorted = [...shown].sort((a, b) => {
    const [ga, da] = rank(a), [gb, db] = rank(b);
    return ga - gb || da - db;
  });
  for (const bucket of sorted) {
    const blocked = isBlocked(bucket);
    const expired = bucket.resetAt !== undefined && Date.parse(bucket.resetAt) <= now.getTime();
    const label = windowLabel(bucket, pools.size > 1);
    if (bucket.credits) {
      const { unlimited, balance, hasCredits } = bucket.credits;
      const detail = unlimited ? 'Unlimited' : balance !== undefined ? formatBalance(balance) : hasCredits === false ? 'None' : undefined;
      if (detail) rows.push({ key: bucket.id, label, detail, blocked: false });
      continue;
    }
    if (bucket.overage) {
      // Extra usage is what runs after a window fills. Its state is context,
      // never an alarm: "out of credits" while the windows have room is fine.
      const { reason, isUsing, enabled } = bucket.overage;
      const detail = isUsing ? 'In use' : enabled === false ? 'Off' : reason ? sentence(reason) : enabled ? 'On' : undefined;
      if (detail) rows.push({ key: bucket.id, label, detail, blocked: false });
      continue;
    }
    if (unnamedPool(bucket) && !((bucket.usedPercent ?? 0) > 0) && !blocked) continue;
    if (bucket.usedPercent === undefined) {
      // An allowance without a measurement shows only when the provider says it blocks.
      if (blocked && !expired) rows.push({ key: bucket.id, label, detail: 'Limit reached', blocked, ...(bucket.resetAt ? { reset: resetLabel(bucket.resetAt, now) } : {}) });
      continue;
    }
    rows.push(expired
      ? { key: bucket.id, label, detail: 'Reset since last report', blocked: false }
      : {
        key: bucket.id, label, percent: bucket.usedPercent, blocked,
        ...(bucket.resetAt ? { reset: resetLabel(bucket.resetAt, now) } : {}),
      });
  }
  return rows.map((row) => ({ ...row, tone: rateLimitTone(row.percent, row.blocked) }));
}
