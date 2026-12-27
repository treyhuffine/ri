# Backups that leave the computer

A Home lives on one computer. `ri commit` and `ri snapshot` keep history on that same disk, so if
the computer dies, is lost or stolen, the Home goes with it. Every Home now backs itself up each
night, to every place the person chose: folders on this computer, other drives, cloud drives'
folders, and cloud storage, as many of each as they like (Trey, 2026-12-07: "local, multiple local,
cloud, multiple cloud"). Guide pages: `guide/guides/backups.md` and `guide/guides/cloud-backups.md`.

## The split: what Ri owns, what agents do

Decided with Trey on 2026-12-07.

Ri owns the parts that have to be right every time and can never fail quietly:

- **A consistent copy.** A plain `cp data.db` while Ri writes gives a torn copy that looks fine.
  `createHomeBackup` (`src/lib/home/backup.ts`) copies through SQLite's online backup API, checks
  it, and checksums every file.
- **The schedule.** Every Home, on every platform, with nothing to install.
- **Knowing when it stopped working.** A failure notification and a status in Settings.
- **Restore.** `ri home import <backup>`, then `ri home claim`.

Where backups end up varies with each person's setup, so a place is one of two kinds, and there can be
any number of each:

- **A folder.** iCloud Drive, Dropbox, Google Drive, OneDrive, Box, external drives and network
  shares are all folders, so Ri offers the ones it finds by name (`places.ts`) and needs no
  provider code.
- **Cloud storage**, an rclone remote and path (`b2:my-ri-backups`), for buckets and servers with
  no folder here. rclone reaches B2, R2, S3, GCS, SFTP and dozens more with one set of commands,
  and its remotes are set up once with `rclone config`. The guide walks through it, and a person's
  agent can follow that page. Ri uploads, lists and prunes there itself (`cloud.ts`). This replaced
  an earlier after-backup shell command, which left Ri unable to list, prune or report on the copy.

## Files

`src/lib/backups/`:

| File | What it does |
| --- | --- |
| `state.ts` | `.config/backups/`: `settings.json` (places, keep, and an older Home's recovery key), `status.json` (last run, each place's last result and listing, failing streak, checks), `running.json` (the backup or check running now, by pid). Machine-local: `CONFIG_MACHINE_LOCAL` keeps the folder out of every backup and every move. |
| `pack.ts` | zstd (built into Node, gzip on an older Node), and opening older backups' locked secrets. |
| `run.ts` | One backup, start to finish, to every place. Pruning. Checking a backup. |
| `cloud.ts` | rclone: find it, list its remotes, upload, list this Home's backups, remove. |
| `manage.ts` | Adding and removing places and setting a place's own keep, for Settings and the CLI. |
| `list.ts` | This Home's backups in a folder, from small files only. |
| `schedule.ts` | When backups are due, the server's timer, the failure notification, and the overview Settings shows. |
| `places.ts` | Places Ri can see on this computer, and checking a folder a person typed. |
| `router.ts` | tRPC `backups.*`, `homeOwnerProcedure` only. |

Also: `src/cli/commands/backup.ts` (`ri backup`), `src/lib/actions/backup-actions.ts`
(`backup_status`, `backup_now`), and the Backups section and Get started item in Settings.

## A backup

1. `createHomeBackup` into `<work dir>/backup-staging/ri-<stamp>`. The work folder is never
   backed up, so staging there is allowed. Where the disk can clone (APFS, btrfs, xfs), this is
   instant and takes no space: the database's file and its log are cloned while a read holds them
   in place (`cloneInUse` in `src/lib/home/source-db.ts`), and opening the clone replays the log.
   Elsewhere SQLite's online backup copies every page. A free-space check comes first, here and at
   the place. With a clone it asks for the last backup's size and a quarter more, plus 1 GiB.
   Without one it asks for the Home again on top. A full copy used to be made everywhere, so a
   38 GB Home needed 56 GB free to make a 6 GB backup, and a nearly full disk had no backups.
2. Packed once into `<work dir>/backup-staging/ri-<stamp>.packed`:
   - `data.db.zst`, compressed as it streams.
   - Everything else as it was, `.config/` included (Connector tokens, the host token, VAPID keys,
     team keys), readable only by this account.
   - `manifest.json`, format 2. `files` lists every file as it was in the Home, with checksums.
     `packed` says where the database went, with the packed file's checksum.
   - `ri-backup.json`, a small summary (home id, root, size), written first so a partial
     run is known as this Home's.
3. Sent to each place in turn. A folder gets a copy (cloned file by file where the disk allows)
   as `ri-<stamp>.partial`, renamed to `ri-<stamp>` when complete. Cloud storage gets it through
   `rclone copy`, the summary last, so a backup without one was cut short (and is removed after a
   day). Then that place's backups past its keep are removed: its own number when it has one
   (a small iCloud plan, a big drive), otherwise the settings' `keep`. Only backups whose summary names this
   Home are ever removed, because a place can be shared between Homes or with the person's files.
4. A place that fails doesn't stop the others. The run is `ok` only when every place got it, and
   its error names each place that didn't and why ("Saved to iCloud Drive, but not to Seagate
   (Can't reach ...)"). Each place's last result and listing go into the status for Settings.

A place whose parent is missing (an unplugged drive, a removed cloud app) is never created.
Otherwise the backup would land on the computer's own disk under a path that looks like the drive.
The default place, `<home>-backups` beside the Home, is the one exception.

## Each Home's own folder

A place can be shared: Trey's Mini runs his own Ri and two team Homes, and the same "Ri Backups"
folder in iCloud is suggested to each. So every Home writes inside its own folder in every place,
`<place>/<Home name> (<last 6 of its id>)`, chosen on the first backup and kept in the settings
(`homeFolder`), so renaming the Home doesn't strand its backups. The id's random end, not its
time-ordered start, so two Homes made the same day differ. Listing, pruning and clearing partial
copies only ever look inside that folder (review of PR #131: a shared cloud folder could lose
another Home's backup, and two Homes starting in the same second wrote into one folder).

In cloud storage, a backup with no summary is removed after a day only when rclone says the
summary isn't there. A summary it couldn't read (a network blip, an expired key) fails that
place, and nothing is removed.

## No key: the place protects the backup

A backup is a full copy, and Ri doesn't encrypt any of it. The drive or the cloud account does that,
as it does for the Home itself, whose `.config` sits unlocked on the computer's own disk. The guide
says how to encrypt a drive and how to put rclone's crypt remote in front of a bucket.

Until December 2026, `.config` was packed into `secrets.enc`, locked
with a recovery key Ri made by itself. That was removed because:

- It was easy not to know you had a key. It was made silently, shown only at the bottom of Settings,
  Backups, and needed only after the computer it was stored on was gone. Someone who hadn't saved it
  would have restored without their sign-ins.
- It protected part of a backup. Every chat, note and file sat beside it readable, so a place still had
  to be private.
- Making it work would have meant asking everyone to save a key before anything went wrong.

What it cost: someone who gets into the place can now use the connected accounts, not only read what's
in the Home. Settings, `ri backup add` and the guide say so where a place is chosen.

Backups made with a key still open. `restoreHomeBackup` takes `--recovery-key`, restores everything else
without it and reports `secretsLeftOut`, and refuses a wrong key by its id before writing anything. A
Home that had a key keeps it in its settings, for `ri backup check` and the hidden
`ri backup recovery-key`. New Homes never get one.

## When backups run

The first 03:30, local time, after the last attempt (or after Ri first looked, for a new Home).
A computer asleep at 03:30 backs up when it's next running. After a failure, Ri tries again six
hours later, or at 03:30 if that comes first.

The server never runs a backup itself: copying and hashing many gigabytes would stall its one
thread. `startBackupTimer` looks every ten minutes and starts `ri backup run --scheduled` as a
detached process through the session CLI launcher (`ensureSessionCli`), which pins this Home. The
run outlives a server restart. `running.json` keeps two runs from overlapping, whoever starts
them. Output goes to `<work dir>/backup.log`.

Off for the test home and with `RI_BACKUPS=off`.

## Keeping the server off the drives

The server never reads a place. It shows what the last `ri backup` process recorded. Adding a
folder and looking for places to suggest do read drives, so the server asks a short
`ri backup add --json` or `ri backup places --json` process (`askBackupCli`), run directly with
Node and the CLI entry (`ownCliCommand`, no shell), and gives up after 20 seconds. A drive that
stopped answering fails that request instead of freezing the server, and the suggestions fall back
to this computer with a note.

Staging happens in `<Home>/.work/backup-staging` whatever `RI_WORK_DIR` says, since a copy holds
the Home's sign-ins and only leaves for a place the person chose. Restoring checks every path a manifest names stays inside
the backup and the folder it's restored into.

## Teams

A team's Home backs itself up nightly like a personal one (`startTeamSpace` starts the timer),
beside its folder until its owner adds places. The CLI picks a Home by `--root`, never by the
terminal's folder, so every `ri backup` command takes `--root` (before or after its subcommand),
and `ri home import` and `ri home claim` do too. The role guard lets a team's folder run `backup`
and `home claim`, so a restored team can be claimed. Not yet: a Backups section in
the team's Settings and failure alerts that reach its owner.

A Home restored on another computer has no backup settings there (they stay with the computer),
so its first backup looks in its places for a folder ending in its id before naming a new one.
A Home renamed before it was restored carries on in the folder that holds its backups.

## Telling the person

- **Settings, Backups**: the last run, any error in plain words, a warning while every place is
  on this computer, Back up now, the places with each one's last result and backups (Check and
  Reveal on folders), Add a place (suggestions, another folder, cloud storage), Remove, and how
  many each place keeps. One sentence says a backup holds sign-ins, so choose places only you can open.
- **Get started**: "Choose where backups go", done once a place is chosen, the default included.
- **A notification**, `system.backup_failed`, on the first failure of a streak. The streak's
  start is kept in the status file, so it holds across restarts and never repeats. A success ends
  the streak.
- **Chats**: `backup_status` answers "are my backups working?". Where backups go stays the
  person's choice in Settings, so no action changes it.

## Checking a backup

Checking works on folder places: downloading a whole backup from cloud storage to check it isn't
worth the time and the bill. `checkBackup` re-reads every file against its checksum, decompresses the database while hashing
it (nothing written) and compares that with the checksum taken before it was packed. An older
backup's locked secrets are opened with this Home's key and compared too. It runs as `ri backup check` in its own
process, like a backup.

## Ideas, not built

- **The main chat asks, about a week in.** One card ("Your backups stay on this computer. If it
  dies, they go with it", with Choose a place and Not now), posted by Ri on a fixed rule once the
  Home has something worth losing. Proposed 2026-12-07. Trey: overengineered for now, since Ri
  doesn't do that kind of thing yet. Get started carries the ask instead.
- **Shipping rclone with Ri.** Cloud storage needs rclone installed. Packaging it for four
  platforms waits until installing it is what people struggle with.
- **Incremental backups.** Each backup is a full copy, which a cloud folder re-uploads nightly.
  zstd output doesn't dedupe, so this would need a chunked store like restic over the raw database.
- **Encrypting the whole backup.** The guide shows rclone's crypt remote for people who want it.
