/**
 * `<app> backup`: this Home's nightly backups (docs/backups.md).
 *
 *   ri backup                        back up now, to every place, and wait for it
 *   ri backup status                 every place, how the last backup went there, the backups there
 *   ri backup places                 places Ri can see here, and the rclone remotes set up
 *   ri backup add <folder>           add a folder: a cloud drive's, another drive, a share
 *   ri backup add --this-computer    add the folder beside the Home back
 *   ri backup add --cloud <remote:path>   add cloud storage set up in rclone
 *   ri backup remove <place>         stop sending backups there (they stay where they are)
 *   ri backup keep <n>               how many each place keeps
 *   ri backup check [name]           read a backup back and prove it would restore
 *   ri backup run --scheduled        what the Home's nightly timer starts
 *
 * Every one takes --root <dir> for a Home other than the default, like a
 * team's (`ri status` lists their folders).
 *
 * Restoring is `ri home import <backup>` in an empty folder, then
 * `ri home claim` and `ri start`. `ri backup recovery-key` (hidden) shows the
 * key a backup from December 2026 needs, when Ri locked the sign-ins inside.
 */

import pc from 'picocolors';
import { Command } from 'commander';

function bytes(n: number | undefined): string {
  if (!n) return '0 MB';
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

async function backUpNow(scheduled: boolean): Promise<void> {
  const { runBackup } = await import('@/lib/backups/run');
  const stamp = () => (scheduled ? `${new Date().toISOString()} ` : '');
  const record = await runBackup({
    by: scheduled ? 'schedule' : 'person',
    log: (line) => console.log(scheduled ? `${stamp()}${line}` : pc.dim(line)),
  });
  if (!record) {
    console.log(`${stamp()}A backup or check is already running.${scheduled ? '' : ' `ri backup status` shows it.'}`);
    return;
  }
  if (!record.ok) {
    console.error(scheduled ? `${stamp()}failed: ${record.error}` : pc.red(record.error ?? 'The backup failed.'));
    process.exitCode = 1;
    return;
  }
  const places = (record.places ?? []).map((p) => p.label).join(', ');
  const line = `Backed up in ${record.seconds}s, ${bytes(record.bytes)}, to ${places}: ${record.name}`;
  console.log(scheduled ? `${stamp()}${line}` : pc.green(line));
}

export function registerBackupCommand(program: Command) {
  const backup = program
    .command('backup')
    .description('Back up this Home now, or see and change where its nightly backups go')
    .action(() => backUpNow(false));

  backup
    .command('run')
    .description('Back up now (what the nightly timer runs)')
    .option('--scheduled', 'log for the backup log instead of a person')
    .action((opts: { scheduled?: boolean }) => backUpNow(!!opts.scheduled));

  backup
    .command('status')
    .description('Every place backups go, how the last backup went there, and the backups there')
    .option('--json', 'print it as JSON')
    .action(async (opts: { json?: boolean }) => {
      const { refreshListings } = await import('@/lib/backups/run');
      const { backupOverview } = await import('@/lib/backups/schedule');
      const problems = await refreshListings();
      const o = backupOverview();
      if (opts.json) {
        console.log(JSON.stringify({ ...o, listingProblems: problems }, null, 2));
        return;
      }
      if (!o.enabled) console.log(pc.yellow('Nightly backups are off for this Home.'));
      if (o.running) console.log(pc.cyan(`${o.running.kind === 'check' ? `Checking ${o.running.target}` : 'Backing up'} since ${when(o.running.startedAt)}.`));
      if (o.lastAttempt && !o.lastAttempt.ok) console.log(pc.red(`Last backup ${when(o.lastAttempt.finishedAt)}: ${o.lastAttempt.error}`));
      console.log(o.lastSuccess ? `Last backup everywhere: ${when(o.lastSuccess.finishedAt)}.` : 'No backup has reached every place yet.');
      console.log(pc.dim(`Next: ${when(o.nextAt)}. Each place keeps ${o.keep} unless it says otherwise.`));
      if (o.onlyThisComputer) console.log(pc.yellow("Every place is on this computer, so backups won't survive it dying. Add one with `ri backup add`."));
      o.places.forEach((p, i) => {
        console.log('');
        console.log(`${i + 1}. ${pc.bold(p.label)}${p.location === p.label ? '' : `  ${pc.dim(p.location)}`}${p.ownKeep ? pc.dim(`  keeps ${p.keep}`) : ''}`);
        if (problems[p.id]) console.log(pc.red(`   Couldn't look: ${problems[p.id]}`));
        else if (p.lastAttempt && !p.lastAttempt.ok) console.log(pc.red(`   Last try ${when(p.lastAttempt.at)}: ${p.lastAttempt.error}`));
        if (p.backups.length === 0) console.log(pc.dim('   No backups here yet.'));
        for (const b of p.backups) {
          const check = b.check ? (b.check.ok ? pc.green('  checked') : pc.red(`  check failed: ${b.check.problems[0]}`)) : '';
          console.log(`   ${b.name}  ${bytes(b.totalBytes)}${check}`);
        }
      });
    });

  backup
    .command('places')
    .description('Places Ri can see on this computer, and the cloud storage rclone has set up')
    .option('--json', 'print them as JSON (what Settings asks for)')
    .action(async (opts: { json?: boolean }) => {
      const { suggestPlaces } = await import('@/lib/backups/places');
      const { rcloneRemotes } = await import('@/lib/backups/cloud');
      if (opts.json) {
        console.log(JSON.stringify({ suggestions: suggestPlaces(), rclone: await rcloneRemotes() }));
        return;
      }
      console.log('Folders:');
      for (const s of suggestPlaces()) console.log(`  ${s.label.padEnd(24)} ${s.path}${s.offComputer ? '' : pc.dim('  (this computer only)')}`);
      const rclone = await rcloneRemotes();
      console.log('');
      if (!rclone.installed) console.log(pc.dim('Cloud storage: install rclone to add Backblaze, R2, S3 and more (guide: Send backups to cloud storage).'));
      else if (rclone.remotes.length === 0) console.log(pc.dim('Cloud storage: rclone has no remotes yet. Set one up with `rclone config`.'));
      else console.log(`Cloud storage in rclone: ${rclone.remotes.join(', ')}`);
      console.log(pc.dim('Add one with `ri backup add <folder>` or `ri backup add --cloud <remote:path>`.'));
    });

  backup
    .command('add [folder]')
    .description('Add a place backups go: a folder, this computer, or cloud storage set up in rclone')
    .option('--this-computer', 'the folder beside the Home, on this computer')
    .option('--cloud <remote>', 'an rclone remote and path, like b2:my-ri-backups')
    .option('--label <name>', 'what to call it')
    .option('--json', 'answer as JSON (what Settings asks for)')
    .action(async (folder: string | undefined, opts: { thisComputer?: boolean; cloud?: string; label?: string; json?: boolean }) => {
      const { PlaceError, addCloudPlace, addFolderPlace } = await import('@/lib/backups/manage');
      const { placeLocation } = await import('@/lib/backups/state');
      if (!folder && !opts.thisComputer && !opts.cloud) return fail('Give a folder, --this-computer or --cloud <remote:path>. `ri backup places` lists what Ri can see.');
      try {
        const { place, settings } = opts.cloud
          ? await addCloudPlace(opts.cloud, { label: opts.label })
          : addFolderPlace(opts.thisComputer ? null : folder!, { label: opts.label });
        if (opts.json) {
          console.log(JSON.stringify({ ok: true, placeId: place.id }));
          return;
        }
        const where = placeLocation(place) === place.label ? place.label : `${place.label} (${placeLocation(place)})`;
        console.log(pc.green(`Backups go to ${where} too.`), pc.dim(`${settings.places.length} places now. Run \`ri backup\` to make one now.`));
        console.log(pc.dim('A backup is a full copy, with your sign-ins, so keep it somewhere only you can open.'));
      } catch (err) {
        if (!(err instanceof PlaceError)) throw err;
        if (opts.json) console.log(JSON.stringify({ ok: false, error: err.message }));
        fail(err.message);
      }
    });

  backup
    .command('remove <place>')
    .description('Stop sending backups to a place, by its number, name, folder or remote (its backups stay)')
    .action(async (input: string) => {
      const { PlaceError, findPlace, removePlace } = await import('@/lib/backups/manage');
      const place = findPlace(input);
      if (!place) return fail(`There's no place ${input}. \`ri backup status\` lists them.`);
      try {
        removePlace(place.id);
        console.log(`Backups no longer go to ${place.label}. The ones already there stay.`);
      } catch (err) {
        if (!(err instanceof PlaceError)) throw err;
        fail(err.message);
      }
    });

  backup
    .command('keep <count>')
    .description("How many backups each place keeps (the oldest are removed), or one place's own number with --place")
    .option('--place <place>', 'just this place, by number, name, folder or remote. `default` as the count makes it follow the others again')
    .action(async (count: string, opts: { place?: string }) => {
      const { updateBackupSettings, MAX_KEEP } = await import('@/lib/backups/state');
      const { PlaceError, findPlace, setPlaceKeep } = await import('@/lib/backups/manage');
      const n = Number(count);
      if (opts.place) {
        const place = findPlace(opts.place);
        if (!place) return fail(`There's no place ${opts.place}. \`ri backup status\` lists them.`);
        if (count !== 'default' && (!Number.isInteger(n) || n < 1 || n > MAX_KEEP)) return fail(`Give a whole number from 1 to ${MAX_KEEP}, or default.`);
        try {
          const settings = setPlaceKeep(place.id, count === 'default' ? null : n);
          console.log(count === 'default' ? `${place.label} keeps the newest ${settings.keep}, like the others.` : `${place.label} keeps the newest ${n}.`);
        } catch (err) {
          if (!(err instanceof PlaceError)) throw err;
          fail(err.message);
        }
        return;
      }
      if (!Number.isInteger(n) || n < 1 || n > MAX_KEEP) return fail(`Give a whole number from 1 to ${MAX_KEEP}.`);
      updateBackupSettings({ keep: n });
      console.log(`Each place keeps the newest ${n}, unless it has its own number.`);
    });

  backup
    .command('check [name]')
    .description('Read a backup in a folder back and prove it would restore (the newest when no name is given)')
    .option('--place <place>', 'which folder place, by number, name or folder (the first folder when not given)')
    .action(async (name: string | undefined, opts: { place?: string }) => {
      const { BackupError, refreshListings, runCheck } = await import('@/lib/backups/run');
      const { findPlace } = await import('@/lib/backups/manage');
      const { backupOverview } = await import('@/lib/backups/schedule');
      const { readBackupSettings } = await import('@/lib/backups/state');
      const place = opts.place ? findPlace(opts.place) : readBackupSettings().places.find((p) => p.kind === 'folder') ?? null;
      if (!place) return fail(opts.place ? `There's no place ${opts.place}.` : 'No place is a folder on this computer, so there is nothing to check here.');
      await refreshListings();
      const target = name ?? backupOverview().places.find((p) => p.id === place.id)?.backups[0]?.name;
      if (!target) return fail(`There are no backups in ${place.label} yet. Run \`ri backup\` first.`);
      console.log(pc.dim(`Checking ${target} in ${place.label}...`));
      let result: Awaited<ReturnType<typeof runCheck>>;
      try {
        result = await runCheck(place.id, target, { by: 'person' });
      } catch (err) {
        if (!(err instanceof BackupError)) throw err;
        return fail(err.message);
      }
      if (!result) {
        console.log('A backup or check is already running. `ri backup status` shows it.');
        return;
      }
      for (const note of result.notes) console.log(pc.dim(note));
      if (!result.ok) {
        console.error(pc.red(`${target} has problems:`));
        for (const p of result.problems) console.error(`  ${p}`);
        process.exitCode = 1;
        return;
      }
      console.log(pc.green(`${target} is good: every file matches, and the database inside is the one that was backed up.`));
    });

  // Only for backups from when Ri locked the sign-ins inside, so it isn't in the help.
  backup
    .command('recovery-key', { hidden: true })
    .description('Show the key that opens the sign-ins in this Home\'s older backups')
    .action(async () => {
      const { readBackupSettings } = await import('@/lib/backups/state');
      const key = readBackupSettings().recoveryKey;
      if (!key) return console.log('This Home\'s backups open without a key.');
      console.log(key);
      console.log(pc.dim('Only older backups need it. Ri no longer locks the sign-ins inside a backup.'));
    });

  // A team's Home, or any Home that isn't this computer's default, by its
  // folder: `ri status` lists them. The CLI picks a Home by --root, never by
  // the folder a terminal is in.
  for (const command of [backup, ...backup.commands]) {
    command.option('--root <dir>', "the Home, when this computer runs several (a team's folder, from `ri status`)");
  }
}
