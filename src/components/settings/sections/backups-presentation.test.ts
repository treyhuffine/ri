import { describe, expect, it } from 'vitest';
import type { PlaceSuggestion } from '@/lib/backups/places';
import type { BackupOverview, PlaceOverview } from '@/lib/backups/schedule';
import {
  backupCount,
  backupSize,
  backupStatusLine,
  backupWhen,
  cloudRemote,
  keepChoices,
  listWords,
  placeStatusLine,
  unaddedSuggestions,
} from './backups-presentation';

const NOW = new Date(2026, 11, 8, 10, 0, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const ICLOUD = '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Ri Backups';

const SUGGESTIONS: PlaceSuggestion[] = [
  { kind: 'this-computer', label: 'This computer', path: '/Users/me/ri-backups', offComputer: false },
  { kind: 'icloud', label: 'iCloud Drive', path: ICLOUD, offComputer: true },
  { kind: 'drive', label: 'Backup Drive', path: '/Volumes/Backup Drive/Ri Backups', offComputer: true },
];

function place(patch: Partial<PlaceOverview> = {}): PlaceOverview {
  return {
    id: 'this-computer',
    kind: 'folder',
    label: 'This computer',
    location: '/Users/me/ri-backups',
    isThisComputer: true,
    offComputer: false,
    keep: 7,
    ownKeep: false,
    lastAttempt: null,
    lastSuccess: null,
    backups: [],
    ...patch,
  };
}

const icloud = (patch: Partial<PlaceOverview> = {}) => place({ id: 'a1', label: 'iCloud Drive', location: ICLOUD, isThisComputer: false, offComputer: true, ...patch });
const b2 = (patch: Partial<PlaceOverview> = {}) => place({ id: 'c1', kind: 'cloud', label: 'Backblaze', location: 'b2:my-ri-backups', isThisComputer: false, offComputer: true, ...patch });

function overview(patch: Partial<BackupOverview> = {}): BackupOverview {
  return {
    homeFolder: null,
    places: [place()],
    onlyThisComputer: true,
    placeChosen: false,
    keep: 7,
    running: null,
    lastAttempt: null,
    lastSuccess: null,
    failingSince: null,
    nextAt: at(9, 3, 30),
    enabled: true,
    ...patch,
  };
}

type Run = NonNullable<BackupOverview['lastAttempt']>;
const run = (patch: Partial<Run> = {}): Run => ({
  startedAt: at(8, 3, 30), finishedAt: at(8, 3, 34), ok: true, by: 'schedule', bytes: 5.2 * 1024 ** 3, name: 'ri-20261208-033000',
  places: [{ id: 'this-computer', label: 'This computer', ok: true }],
  ...patch,
});

const backup = (name: string, createdAt: string) => ({ name, dir: `/x/${name}`, homeId: 'h', root: '/r', createdAt, totalBytes: 1, check: null });

describe('backupWhen', () => {
  it('names nearby days by name and others by date', () => {
    expect(backupWhen(at(8, 3, 30), NOW)).toMatch(/^today at 3:30/);
    expect(backupWhen(at(7, 3, 30), NOW)).toMatch(/^yesterday at 3:30/);
    expect(backupWhen(at(9, 3, 30), NOW)).toMatch(/^tomorrow at 3:30/);
    expect(backupWhen(at(3, 3, 30), NOW)).toMatch(/Dec 3 at 3:30/);
  });
});

describe('sizes, counts and lists', () => {
  it('reads in GB from a gigabyte, MB below, never 0 MB for a real file', () => {
    expect(backupSize(5.2 * 1024 ** 3)).toBe('5.2 GB');
    expect(backupSize(830 * 1024 ** 2)).toBe('830 MB');
    expect(backupSize(12_000)).toBe('1 MB');
    expect(backupSize(undefined)).toBe('0 MB');
  });

  it('counts and joins the way a sentence does', () => {
    expect(backupCount(1)).toBe('1 backup');
    expect(backupCount(3)).toBe('3 backups');
    expect(listWords(['A'])).toBe('A');
    expect(listWords(['A', 'B'])).toBe('A and B');
    expect(listWords(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('backupStatusLine', () => {
  it('says when, how big and every place the last backup reached', () => {
    const places = [place(), icloud(), b2()];
    const both = run({ places: places.map((p) => ({ id: p.id, label: p.label, ok: true })) });
    const line = backupStatusLine(overview({ places, onlyThisComputer: false, lastAttempt: both, lastSuccess: both }), NOW);
    expect(line.tone).toBe('success');
    expect(line.text).toMatch(/^Last backup today at 3:34.*, 5\.2 GB, saved to this computer, iCloud Drive and Backblaze\.$/);
  });

  it('says a backup missed some places, naming them, and when Ri tries again', () => {
    const partial = run({
      ok: false,
      finishedAt: at(8, 3, 31),
      error: "Saved to iCloud Drive, but not to Backup Drive (Can't reach /Volumes/Backup Drive. If it's a drive, connect it.)",
      places: [{ id: 'a1', label: 'iCloud Drive', ok: true }, { id: 'd1', label: 'Backup Drive', ok: false, error: "Can't reach /Volumes/Backup Drive." }],
    });
    const line = backupStatusLine(overview({ places: [icloud()], lastAttempt: partial, nextAt: at(8, 9, 31) }), NOW);
    expect(line.tone).toBe('danger');
    expect(line.text).toMatch(/^The last backup today at 3:31.* reached iCloud Drive, but not Backup Drive\. Ri tries again today at 9:31/);
  });

  it('says a backup that reached nowhere failed', () => {
    const failed = run({ ok: false, finishedAt: at(8, 3, 31), error: 'Not enough free space on this computer to make a backup.', places: [] });
    const line = backupStatusLine(overview({ lastAttempt: failed, lastSuccess: run({ finishedAt: at(7, 3, 34) }), nextAt: at(8, 9, 31) }), NOW);
    expect(line.text).toMatch(/^The last backup failed today at 3:31.*\. Not enough free space on this computer to make a backup\. Ri tries again today at 9:31/);
  });

  it('follows a run, and a check names its backup and place', () => {
    expect(backupStatusLine(overview({ running: { pid: 1, startedAt: at(8, 9), kind: 'backup', by: 'person' } }), NOW).text).toBe('Backing up now.');
    const places = [place(), icloud({ backups: [backup('ri-20261208-033000', at(8, 3, 30))] })];
    const checking = backupStatusLine(overview({ places, running: { pid: 1, startedAt: at(8, 9), kind: 'check', by: 'person', target: 'a1/ri-20261208-033000' } }), NOW);
    expect(checking.text).toMatch(/^Checking the backup from today at 3:30.* in iCloud Drive\.$/);
  });

  it('says when the first one runs before there are any', () => {
    expect(backupStatusLine(overview(), NOW).text).toMatch(/^No backups yet\. The first one runs tomorrow at 3:30.*, or back up now\.$/);
    expect(backupStatusLine(overview({ enabled: false }), NOW).text).toBe('Nightly backups are off for this Home.');
  });

  it('never uses a dash or a semicolon', () => {
    const lines = [
      backupStatusLine(overview(), NOW),
      backupStatusLine(overview({ lastAttempt: run(), lastSuccess: run() }), NOW),
      backupStatusLine(overview({ lastAttempt: run({ ok: false, error: 'Not enough free space.' }) }), NOW),
      placeStatusLine(place({ lastAttempt: { at: at(8, 3, 31), ok: false, error: "Can't reach it" } }), NOW),
    ];
    for (const line of lines) expect(line.text).not.toMatch(/[—–;]/);
  });
});

describe('placeStatusLine', () => {
  it("gives each place its own result and how many backups it holds", () => {
    const two = [backup('ri-20261208-033000', at(8, 3, 30)), backup('ri-20261207-033000', at(7, 3, 30))];
    expect(placeStatusLine(icloud({ lastAttempt: { at: at(8, 3, 34), ok: true }, lastSuccess: { at: at(8, 3, 34), name: 'ri-20261208-033000' }, backups: two }), NOW).text)
      .toMatch(/^Saved today at 3:34.*\. 2 backups here\.$/);
    const missed = placeStatusLine(place({ label: 'Backup Drive', lastAttempt: { at: at(8, 3, 31), ok: false, error: "Can't reach /Volumes/Backup Drive. If it's a drive, connect it." }, backups: two }), NOW);
    expect(missed.tone).toBe('danger');
    expect(missed.text).toMatch(/^Missed today at 3:31.*\. Can't reach \/Volumes\/Backup Drive\. If it's a drive, connect it\. 2 backups here\.$/);
    expect(placeStatusLine(b2(), NOW).text).toBe('No backups here yet.');
  });
});

describe('unaddedSuggestions', () => {
  it('offers only the places not yet added, this computer included once removed', () => {
    expect(unaddedSuggestions(SUGGESTIONS, [place(), icloud({ location: `${ICLOUD}/` })]).map((s) => s.label)).toEqual(['Backup Drive']);
    expect(unaddedSuggestions(SUGGESTIONS, [icloud()]).map((s) => s.label)).toEqual(['This computer', 'Backup Drive']);
    expect(unaddedSuggestions(undefined, [place()])).toEqual([]);
  });
});

describe('cloudRemote', () => {
  it('joins an rclone remote and a bucket or folder', () => {
    expect(cloudRemote('b2:', 'my-ri-backups')).toBe('b2:my-ri-backups');
    expect(cloudRemote('b2:', ' my-ri-backups/ri/ ')).toBe('b2:my-ri-backups/ri');
    // A leading slash is a path from the root on SFTP, so it stays.
    expect(cloudRemote('nas:', '/volume1/Ri Backups')).toBe('nas:/volume1/Ri Backups');
    expect(cloudRemote('nas:', '/')).toBe('nas:/');
    expect(cloudRemote('mini', 'Ri Backups')).toBe('mini:Ri Backups');
  });
});

describe('keepChoices', () => {
  it('offers the usual counts, and the current one when the terminal set another', () => {
    expect(keepChoices(7)).toEqual([3, 7, 14, 30]);
    expect(keepChoices(5)).toEqual([3, 5, 7, 14, 30]);
  });
});
