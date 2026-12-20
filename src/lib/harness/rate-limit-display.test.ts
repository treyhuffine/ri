import { describe, expect, it } from 'vitest';
import { ageLabel, byUrgency, enabledUsageWarnings, rateLimitRows, rateLimitTone, resetLabel, rateLimitWarning, rateLimitStatus, USAGE_WARNING_THRESHOLDS } from './rate-limit-display';
import type { StoredRateLimitBucket } from './rate-limits';

const NOW = new Date(2026, 9, 9, 14, 0, 0);
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const bucket = (id: string, extra: Partial<StoredRateLimitBucket> = {}): StoredRateLimitBucket => ({
  id, owner: { kind: 'account' }, applicability: { kind: 'all_models' }, observedAt: at(-0.1), ...extra,
});

const DEFAULTS = enabledUsageWarnings();
const only = (...percents: number[]) => USAGE_WARNING_THRESHOLDS.filter(({ percent }) => percents.includes(percent));

describe('header usage warnings', () => {
  it('chooses the fullest independent window, and names its actual scope', () => {
    const warning = rateLimitWarning([
      bucket('five_hour', { usedPercent: 84 }),
      bucket('seven_day_opus', { usedPercent: 94, applicability: { kind: 'model_family', family: 'opus' } }),
    ], DEFAULTS, NOW);
    expect(warning).toMatchObject({ label: 'Weekly Opus', percent: 94, tone: 'critical' });
    expect(rateLimitStatus(warning!)).toBe('Almost used up');
    expect(rateLimitWarning([bucket('five_hour', { usedPercent: 49.9 })], DEFAULTS, NOW)).toBeUndefined();
    expect(rateLimitStatus(rateLimitWarning([bucket('five_hour', { usedPercent: 79.9 })], DEFAULTS, NOW)!)).toBeUndefined();
    expect(rateLimitStatus(rateLimitWarning([bucket('five_hour', { usedPercent: 80 })], DEFAULTS, NOW)!)).toBe('Near limit');
  });

  it('defaults to 50%, 80% and 90%, and follows each saved choice alone', () => {
    expect(DEFAULTS.map(({ percent }) => percent)).toEqual([50, 80, 90]);
    expect(enabledUsageWarnings({ usageWarningAboveZero: null, usageWarning50: null, usageWarning80: null, usageWarning90: null })).toEqual(DEFAULTS);
    expect(enabledUsageWarnings({ usageWarningAboveZero: true }).map(({ percent }) => percent)).toEqual([0, 50, 80, 90]);
    expect(enabledUsageWarnings({ usageWarning80: false }).map(({ percent }) => percent)).toEqual([50, 90]);
    expect(enabledUsageWarnings({ usageWarning50: false, usageWarning80: false, usageWarning90: false })).toEqual([]);
  });

  it('shows positive usage below 50% and keeps higher warning colors independent', () => {
    const buckets = [bucket('five_hour', { usedPercent: 0.1 })];
    expect(rateLimitWarning(buckets, only(0), NOW)).toMatchObject({ percent: 0.1, tone: 'normal', observedAt: at(-0.1) });
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)).toBeUndefined();
    expect(rateLimitWarning([bucket('five_hour', { usedPercent: 85 })], only(0, 80), NOW)?.tone).toBe('warn');
    expect(rateLimitWarning([bucket('five_hour', { usedPercent: 95 })], only(0, 90), NOW)?.tone).toBe('critical');
  });

  it('omits zero, unknown and reset usage from the above-zero badge', () => {
    expect(rateLimitWarning([
      bucket('five_hour', { usedPercent: 0 }),
      bucket('unknown'),
      bucket('reset', { usedPercent: 1, resetAt: at(-0.01) }),
      bucket('extra_usage', { overage: { enabled: true }, usedPercent: 25 }),
    ], only(0), NOW)).toBeUndefined();
  });

  // Every combination at 60, 85 and 95 percent. Undefined is no badge.
  it.each([
    [[], undefined, undefined, undefined],
    [[50], 'normal', 'normal', 'normal'],
    [[80], undefined, 'warn', 'warn'],
    [[90], undefined, undefined, 'critical'],
    [[50, 80], 'normal', 'warn', 'warn'],
    [[50, 90], 'normal', 'normal', 'critical'],
    [[80, 90], undefined, 'warn', 'critical'],
    [[50, 80, 90], 'normal', 'warn', 'critical'],
  ] as const)('with %j on, shows the highest threshold reached', (percents, at60, at85, at95) => {
    const tone = (usedPercent: number) => rateLimitWarning([bucket('five_hour', { usedPercent })], only(...percents), NOW)?.tone;
    expect([tone(60), tone(85), tone(95)]).toEqual([at60, at85, at95]);
  });

  it('names no status below the near limit level, and leaves the card rows on their real tone', () => {
    const buckets = [bucket('five_hour', { usedPercent: 60 })];
    const warning = rateLimitWarning(buckets, only(50), NOW)!;
    expect(rateLimitStatus(warning)).toBeUndefined();
    expect(rateLimitWarning([bucket('five_hour', { usedPercent: 95 })], only(50), NOW)?.percent).toBe(95);
    expect(rateLimitRows([bucket('five_hour', { usedPercent: 95 })], NOW)[0].tone).toBe('critical');
  });

  it('shows confirmed enforcement at any threshold, and nothing with all of them off', () => {
    const blocked = [bucket('enforcement', { enforcement: { allowed: false } })];
    expect(rateLimitWarning(blocked, only(0), NOW)).toMatchObject({ blocked: true, tone: 'critical' });
    expect(rateLimitWarning(blocked, only(90), NOW)).toMatchObject({ blocked: true, tone: 'critical' });
    expect(rateLimitWarning(blocked, only(50), NOW)).toMatchObject({ blocked: true, tone: 'critical' });
    expect(rateLimitWarning(blocked, [], NOW)).toBeUndefined();
  });

  it('prioritizes confirmed enforcement without inventing a percentage', () => {
    const warning = rateLimitWarning([
      bucket('five_hour', { usedPercent: 92 }),
      bucket('enforcement', { enforcement: { allowed: false } }),
    ], DEFAULTS, NOW);
    expect(warning).toMatchObject({ key: 'enforcement', blocked: true });
    expect(warning?.percent).toBeUndefined();
    expect(rateLimitStatus(warning!)).toBe('Limit reached');
    expect(rateLimitStatus({ ...warning!, blocked: false, percent: 100 })).toBe('Plan allowance used up');
  });

  it('clears warnings after reset, including enforcement with no percentage', () => {
    const buckets = [
      bucket('five_hour', { usedPercent: 100, resetAt: at(-0.01) }),
      bucket('enforcement', { enforcement: { allowed: false }, resetAt: at(-0.01) }),
    ];
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)).toBeUndefined();
  });

  it('keeps an older weekly warning until its known reset when refreshes are unavailable', () => {
    const buckets = [bucket('seven_day', { usedPercent: 97, observedAt: at(-1), resetAt: at(24) })];
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)).toMatchObject({ label: 'Weekly', percent: 97, tone: 'critical' });
    expect(rateLimitWarning(buckets, DEFAULTS, new Date(at(24)))).toBeUndefined();
  });

  it('keeps older enforcement until its known reset without inventing a percentage', () => {
    const buckets = [bucket('enforcement', { enforcement: { allowed: false }, observedAt: at(-1), resetAt: at(1) })];
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)).toMatchObject({ blocked: true, tone: 'critical' });
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)?.percent).toBeUndefined();
    expect(rateLimitWarning(buckets, DEFAULTS, new Date(at(1)))).toBeUndefined();
  });

  it.each([undefined, 'invalid'])('retains old readings without a valid reset time (%s)', (resetAt) => {
    const buckets = [bucket('seven_day', { usedPercent: 97, observedAt: at(-24 * 365), resetAt })];
    expect(rateLimitWarning(buckets, DEFAULTS, NOW)).toMatchObject({ percent: 97, tone: 'critical' });
    expect(rateLimitWarning(buckets, DEFAULTS, new Date(at(24)))).toMatchObject({ percent: 97, tone: 'critical' });
    expect(rateLimitWarning([bucket('five_hour', { usedPercent: 0.1, observedAt: at(-1), resetAt })], only(0), NOW)?.percent).toBe(0.1);
    expect(rateLimitWarning([bucket('enforcement', { enforcement: { allowed: false }, observedAt: at(-1), resetAt })], DEFAULTS, NOW)?.blocked).toBe(true);
  });
});

describe('rateLimitRows', () => {
  it('keeps observation ages per allowance and drops malformed reset text without hiding usage', () => {
    const rows = rateLimitRows([
      bucket('five_hour', { usedPercent: 5, observedAt: NOW.toISOString() }),
      bucket('seven_day', { usedPercent: 97, observedAt: at(-96), resetAt: 'invalid' }),
    ], NOW);
    expect(rows[0]).toMatchObject({ percent: 5, observedAt: NOW.toISOString() });
    expect(rows[1]).toMatchObject({ percent: 97, observedAt: at(-96) });
    expect(rows[1].reset).toBeUndefined();
    expect(resetLabel('invalid', NOW)).toBeUndefined();
    expect(ageLabel(at(-96), NOW)).toBe('4 days ago');
    expect(JSON.stringify(rows)).not.toContain('Invalid Date');
    expect(rateLimitWarning([bucket('seven_day', { usedPercent: 97, resetAt: 'invalid' })], DEFAULTS, NOW)?.percent).toBe(97);
  });
  it('names Claude windows from their ids, shared windows first, each with its own reset', () => {
    const rows = rateLimitRows([
      bucket('seven_day_opus', { applicability: { kind: 'model_family', family: 'opus' }, usedPercent: 30, resetAt: at(72) }),
      bucket('seven_day', { usedPercent: 61, resetAt: at(72) }),
      bucket('five_hour', { usedPercent: 42.4, resetAt: at(1.5) }),
    ], NOW);
    expect(rows.map((row) => [row.label, row.percent])).toEqual([['5-hour', 42.4], ['Weekly', 61], ['Weekly Opus', 30]]);
    expect(rows[0].reset).toBe(resetLabel(at(1.5), NOW));
    expect(rows[0].reset).toMatch(/^resets \d/);
    expect(rows[1].reset).toMatch(/^resets [A-Z][a-z]{2} /);
  });

  it('names Codex windows from their duration and prefixes the pool only when there are several', () => {
    const primary = bucket('codex:primary', { applicability: { kind: 'provider_pool', pool: 'codex' }, label: 'Codex', durationMs: 300 * 60_000, usedPercent: 12 });
    const weekly = bucket('codex:secondary', { applicability: { kind: 'provider_pool', pool: 'codex' }, label: 'Codex', durationMs: 10_080 * 60_000, usedPercent: 8 });
    expect(rateLimitRows([weekly, primary], NOW).map((row) => row.label)).toEqual(['5-hour', 'Weekly']);
    const spark = bucket('spark:primary', { applicability: { kind: 'provider_pool', pool: 'spark' }, durationMs: 300 * 60_000, usedPercent: 50 });
    expect(rateLimitRows([primary, spark], NOW).map((row) => row.label)).toEqual(['Codex 5-hour', 'spark 5-hour']);
  });

  it('shows credits, blocking and reset windows without inventing a percentage', () => {
    const rows = rateLimitRows([
      bucket('codex:credits', { credits: { hasCredits: true, balance: '12.50' } }),
      bucket('codex:enforcement', { enforcement: { allowed: false, reason: 'spend_control' } }),
      bucket('five_hour', { usedPercent: 100, resetAt: at(-1) }),
      bucket('seven_day', { usedPercent: 101, resetAt: at(24), enforcement: { status: 'rejected' } }),
      bucket('quiet', { enforcement: { allowed: true } }),
    ], NOW);
    expect(rows).toEqual([
      { key: 'five_hour', label: '5-hour', detail: 'Reset since last report', blocked: false, tone: 'normal', observedAt: at(-0.1) },
      expect.objectContaining({ key: 'seven_day', percent: 101, blocked: true }),
      expect.objectContaining({ key: 'codex:enforcement', detail: 'Limit reached', blocked: true }),
      { key: 'codex:credits', label: 'Credits', detail: (12.5).toLocaleString([], { maximumFractionDigits: 2 }), blocked: false, tone: 'normal', observedAt: at(-0.1) },
    ]);
  });

  it('shows extra usage only when it says something, and never as a blocked window', () => {
    expect(rateLimitRows([bucket('extra_usage', { overage: { isUsing: true } })], NOW))
      .toEqual([{ key: 'extra_usage', label: 'Extra usage', detail: 'In use', blocked: false, tone: 'normal', observedAt: at(-0.1) }]);
    expect(rateLimitRows([bucket('overage', { overage: {} })], NOW)).toEqual([]);
    // Claude Code's real report on 2026-10-09: extra usage enabled, out of credits.
    expect(rateLimitRows([bucket('overage', {
      applicability: { kind: 'provider_pool', pool: 'overage' },
      overage: { status: 'rejected', reason: 'out_of_credits', isUsing: false, enabled: true },
      enforcement: { status: 'rejected' },
    })], NOW)).toEqual([{ key: 'overage', label: 'Extra usage', detail: 'Out of credits', blocked: false, tone: 'normal', observedAt: at(-0.1) }]);
  });

  it('formats a long credit balance', () => {
    expect(rateLimitRows([bucket('codex:credits', { credits: { hasCredits: true, unlimited: false, balance: '49316.6808475000' } })], NOW)[0].detail)
      .toBe((49316.68).toLocaleString([], { maximumFractionDigits: 2 }));
  });
});

// Sessionless reads on 2026-10-09 (agentex 0.0.44), trimmed to the fields Ri keeps.
const pool = (name: string) => ({ kind: 'provider_pool' as const, pool: name });
const claudeRead = (resetFive: string, resetWeek: string): StoredRateLimitBucket[] => [
  bucket('five_hour', { usedPercent: 15, resetAt: resetFive }),
  bucket('seven_day', { usedPercent: 93, resetAt: resetWeek }),
  bucket('iguana_necktie', { applicability: pool('iguana_necktie'), usedPercent: 0, used: 0, limit: 250, unit: 'USD', resetAt: at(600) }),
  bucket('extra_usage', { applicability: pool('extra_usage'), usedPercent: 0, overage: { enabled: false }, used: 0, limit: 10000, unit: 'USD:minor', enforcement: { reason: 'out_of_credits' } }),
  bucket('limits:%5B%22session%22%2C%22session%22%2Cnull%5D', { applicability: pool('limits:session'), collectionId: 'limits', usedPercent: 15, resetAt: resetFive, enforcement: { status: 'normal' } }),
  bucket('limits:%5B%22weekly_all%22%2C%22weekly%22%2Cnull%5D', { applicability: pool('limits:weekly'), collectionId: 'limits', usedPercent: 93, resetAt: resetWeek, enforcement: { status: 'critical' } }),
  bucket('limits:fable', { applicability: pool('limits:fable'), collectionId: 'limits', label: 'Fable', usedPercent: 88, resetAt: resetWeek, enforcement: { status: 'warning' } }),
  bucket('model_scoped:Fable', { applicability: pool('model_scoped:Fable'), collectionId: 'model_scoped', label: 'Fable', usedPercent: 88, resetAt: resetWeek }),
];

describe('real harness reads', () => {
  it('shows Claude Code\'s named windows once, its model window, and extra usage as state', () => {
    const rows = rateLimitRows(claudeRead(at(4), at(54)), NOW);
    expect(rows.map(({ key, label, percent, detail }) => ({ key, label, percent, detail }))).toEqual([
      { key: 'five_hour', label: '5-hour', percent: 15, detail: undefined },
      { key: 'seven_day', label: 'Weekly', percent: 93, detail: undefined },
      { key: 'model_scoped:Fable', label: 'Fable', percent: 88, detail: undefined },
      { key: 'extra_usage', label: 'Extra usage', percent: undefined, detail: 'Off' },
    ]);
    expect(rows.every((row) => !row.blocked)).toBe(true);
  });

  it('shows an unnamed pool once it is in use, and the repeated collection when nothing else names the windows', () => {
    const inUse = claudeRead(at(4), at(54)).map((b) => (b.id === 'iguana_necktie' ? { ...b, usedPercent: 12 } : b));
    expect(rateLimitRows(inUse, NOW).map((row) => row.label)).toContain('Iguana necktie');
    const onlyCollection = claudeRead(at(4), at(54)).filter((b) => b.collectionId === 'limits');
    expect(rateLimitRows(onlyCollection, NOW)).toHaveLength(3);
  });

  it('keeps the newest extra usage when chat events and reads both reported it', () => {
    const rows = rateLimitRows([
      bucket('overage', { observedAt: at(-2), applicability: pool('overage'), overage: { reason: 'out_of_credits', enabled: true } }),
      bucket('extra_usage', { observedAt: at(-0.1), applicability: pool('extra_usage'), usedPercent: 0, overage: { enabled: false } }),
    ], NOW);
    expect(rows).toEqual([{ key: 'extra_usage', label: 'Extra usage', detail: 'Off', blocked: false, tone: 'normal', observedAt: at(-0.1) }]);
  });

  it('marks a full Codex window as reached, while the pool stays allowed on credits', () => {
    const codex = pool('codex');
    const rows = rateLimitRows([
      bucket('codex:primary', { applicability: codex, usedPercent: 100, durationMs: 604_800_000, resetAt: at(100), enforcement: { reason: 'rate_limit_reached', status: 'rate_limit_reached' } }),
      bucket('codex:credits', { applicability: codex, credits: { hasCredits: true, unlimited: false, balance: '48592.1613725000' }, unit: 'credits', enforcement: { reason: 'rate_limit_reached', status: 'rate_limit_reached' } }),
      bucket('codex:enforcement', { applicability: codex, enforcement: { status: 'rate_limit_reached', reason: 'rate_limit_reached', allowed: true } }),
    ], NOW);
    expect(rows.map(({ label, percent, detail, blocked }) => ({ label, percent, detail, blocked }))).toEqual([
      { label: 'Weekly', percent: 100, detail: undefined, blocked: true },
      { label: 'Credits', percent: undefined, detail: (48592.16).toLocaleString([], { maximumFractionDigits: 2 }), blocked: false },
    ]);
  });
});

describe('byUrgency', () => {
  it('puts a reached limit first, then the fullest allowance, so one number can stand for every plan', () => {
    const rows = [
      { name: 'claude', blocked: false, percent: 84 },
      { name: 'codex', blocked: false, percent: 93 },
      { name: 'cursor', blocked: false, percent: undefined },
      { name: 'antigravity', blocked: true, percent: undefined },
    ];
    expect([...rows].sort(byUrgency).map((row) => row.name)).toEqual(['antigravity', 'codex', 'claude', 'cursor']);
  });
});

describe('rateLimitTone', () => {
  it.each([
    [0, false, 'normal'], [79.9, false, 'normal'], [80, false, 'warn'], [89, false, 'warn'],
    [90, false, 'critical'], [101, false, 'critical'], [12, true, 'critical'], [undefined, true, 'critical'], [undefined, false, 'normal'],
  ] as const)('%s%% used, blocked %s, is %s', (percent, blocked, tone) => {
    expect(rateLimitTone(percent, blocked)).toBe(tone);
  });

  it('colors the real reads: Claude 5-hour blue, Fable yellow, weekly and a reached Codex window red', () => {
    const tones = Object.fromEntries(rateLimitRows(claudeRead(at(4), at(54)), NOW).map((row) => [row.label, row.tone]));
    expect(tones).toMatchObject({ '5-hour': 'normal', Fable: 'warn', Weekly: 'critical', 'Extra usage': 'normal' });
  });
});

describe('resetLabel', () => {
  it('rounds a reset reported just before the minute', () => {
    const sixThirty = new Date(2026, 9, 9, 18, 30, 0);
    expect(resetLabel(new Date(sixThirty.getTime() - 40).toISOString(), NOW)).toBe(resetLabel(sixThirty.toISOString(), NOW));
    expect(resetLabel(new Date(sixThirty.getTime() - 40).toISOString(), NOW)).toMatch(/:30/);
  });
});

describe('ageLabel', () => {
  it.each([
    [-0.005, 'just now'],
    [-0.5, '30 min ago'],
    [-3, '3 hr ago'],
  ])('words an observation %s hours old', (hours, label) => {
    expect(ageLabel(at(hours), NOW)).toBe(label);
  });
});
