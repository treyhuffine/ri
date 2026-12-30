/**
 * Writes another process makes to this Home's records, chiefly the `ri` CLI
 * at a terminal, which changes the database itself and can't publish on this
 * server's bus (docs/multi-window.md). While any page is listening, ask SQLite
 * once a second whether another connection has committed. Only when one has,
 * compare when each record was last written and announce the ones that moved.
 */
import { getHome, listLiveEntityStamps, liveEntityStamp, outsideCommitCount } from '@/lib/db/queries';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { globalSessionChannel, publishEntityUpdated, subscribe, type LiveEntity } from './bus';

const LOOK_EVERY_MS = 1_000;

type Stamps = Map<string, { entity: LiveEntity; id: string; updatedAt: string }>;

const watch = processState('realtime.outside-writes', () => ({
  followers: 0,
  timer: null as ReturnType<typeof setInterval> | null,
  commits: 0,
  stamps: new Map() as Stamps,
  unsubscribe: null as (() => void) | null,
}));

function readStamps(): Stamps {
  return new Map(listLiveEntityStamps().map((row) => [`${row.entity}:${row.id}`, row]));
}

/** This server's own write, which every page has heard of already. */
function keepStamp({ entity, id }: { entity: LiveEntity; id: string }): void {
  const row = liveEntityStamp(entity, id);
  if (row) watch.stamps.set(`${entity}:${id}`, row);
  else watch.stamps.delete(`${entity}:${id}`);
}

/** Exported for tests, which move time themselves. */
export function announceOutsideWrites(): void {
  const commits = outsideCommitCount();
  if (commits === watch.commits) return;
  watch.commits = commits;
  const before = watch.stamps;
  const now = (watch.stamps = readStamps());
  for (const [key, row] of now) {
    if (before.get(key)?.updatedAt !== row.updatedAt) publishEntityUpdated(row.entity, row.id);
  }
  for (const [key, row] of before) if (!now.has(key)) publishEntityUpdated(row.entity, row.id);
}

/** Look for outside writes while a page listens. A team's pages never hear of records, so a team never looks. */
export function followOutsideWrites(): () => void {
  if (getHome()?.kind === 'team') return () => {};
  watch.followers += 1;
  if (!watch.timer) {
    watch.commits = outsideCommitCount();
    watch.stamps = readStamps();
    watch.unsubscribe = subscribe(globalSessionChannel, (message) => { if (message.kind === 'entity_updated') keepStamp(message); });
    watch.timer = setInterval(() => {
      try { perfScope('timer:outside-writes', announceOutsideWrites); }
      // A look that fails (the disk is full, the file is busy) is tried again in a second.
      catch (error) { console.warn('[realtime] could not look for outside writes', error); }
    }, LOOK_EVERY_MS);
    watch.timer.unref?.();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    watch.followers -= 1;
    if (watch.followers > 0 || !watch.timer) return;
    clearInterval(watch.timer);
    watch.timer = null;
    watch.unsubscribe?.();
    watch.unsubscribe = null;
    watch.stamps = new Map();
  };
}
