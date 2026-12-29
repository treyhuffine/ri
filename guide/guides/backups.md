---
title: Back up your Ri
description: Ri saves a copy of your Home every night, and you choose where it goes so a dead computer doesn't take your data with it.
---

Everything in your Ri lives in your Home, on one computer. If that computer's disk dies, or it's lost or stolen, your Home goes with it. Backups are how you get it back.

Ri backs up your Home every night at 3:30 in the morning. If the computer is asleep or off then, it backs up as soon as it's running again. Each backup is a full copy: your tasks, notes, chats, files, skills, and settings.

## Choose where backups go

At first, backups go to a folder next to your Home, on the same computer. That covers mistakes, like something deleted by accident, but not losing the computer. So add at least one place that isn't this computer's own disk.

Backups can go to as many places as you like, and each one gets every backup. Two places that fail in different ways, like a drive at home and a cloud drive, are safer than one.

Open **Settings**, then **Backups**, and click **Add a place**. Ri lists the places it finds on this computer:

| Place | What to know |
| --- | --- |
| iCloud Drive | Backups sync to iCloud. Your iCloud plan needs room for them. See how much below. |
| Dropbox, Google Drive, OneDrive, or Box | Each one shows up when its app is installed and signed in on this computer. |
| An external drive | Keep it plugged in. If it's unplugged when a backup runs, that place misses it and Ri tells you. |
| A network drive | A NAS or a shared folder on another computer. It has to be connected when backups run. |
| Another folder | Type the full path to any folder. |
| Cloud storage | Backblaze, Cloudflare R2, Amazon S3, or another computer over SSH, through rclone. See [Send backups to cloud storage](/docs/guides/cloud-backups). |

In a folder, Ri puts the backups in a folder named Ri Backups. Inside every place, each of your Ri's Homes gets a folder of its own, named for it, like My Ri (3f9a1c). Your own Ri and a team's can share an iCloud folder or a bucket without mixing up their backups. Then click **Back up now** to make one in every place.

To stop using a place, click **Remove** next to it. The backups already there stay, so delete them yourself if you don't want them. If you keep backups on this computer on purpose, you can remove every other place, but Ri keeps reminding you they won't survive losing the computer.

In a terminal, `ri backup places` lists what Ri can see, `ri backup add` followed by a folder adds one, and `ri backup remove` takes a place away.

## Keep your backups private

A backup is a full copy of your Home, sign-ins included. That's how a restore brings back your Connectors, your paired devices, and your teams. It also means that anyone who can open a backup can read what's in it and use those accounts. Choose places only you can open.

The place you choose is what protects a backup:

- **An external drive:** encrypt the drive. On a Mac, Control-click it in Finder and choose Encrypt. On Windows, use BitLocker.
- **iCloud Drive, Dropbox, or another cloud drive:** anyone signed in to your account can open your backups. Use a strong password with two-step sign-in, and don't share the folder.
- **Cloud storage:** keep the bucket private. rclone can also encrypt your backups before they leave. See [Send backups to cloud storage](/docs/guides/cloud-backups).

## See that backups work

**Settings**, under **Backups**, shows when the last backup finished and how big it was. Each place shows its own last backup and the backups kept there.

If a place misses a backup, Ri still saves it everywhere else, says which place failed and why, and sends you a notification. You hear about it once, until backups work again. Ri tries again a few hours later by itself, so a drive you plug back in the morning is backed up the same day.

To be sure a backup would restore, click **Check** next to it in a folder place. Ri reads the whole backup back and confirms every file matches, without changing anything. In a terminal, `ri backup check` checks the newest one.

You can also ask your main chat whether your backups are working. It can see the same status.

## How much space backups take

Each place keeps the newest 7 backups, and Ri removes older ones there. Change that for every place under **Keep**, or with `ri backup keep` and a number. A place can also keep its own number, chosen under **Keeps** on its row: a few in a cloud drive with little room, a month on a big drive. In a terminal, add `--place` and the place's name. Ri only ever removes its own backups from a place, never anything else in it.

A backup is smaller than your Home, because Ri compresses the database. Files you attached are copied as they are. **Settings** shows the size of each backup, so multiply that by how many you keep to see how much room each place needs.

Ri makes each backup on the computer your Home is on before it sends it anywhere, so that computer needs room for one too. If there isn't enough, the backup fails and Ri says how much it needs. On most Macs that's a little more than the size of your last backup. On other disks, Ri needs room for a second copy of your Home while it works.

Every backup is a full copy. A cloud folder uploads the whole thing each night, so a slow connection may still be uploading in the morning. That's fine, as long as it finishes before the next one.

## Restore from a backup

A restore puts a backup into an empty Home folder, checking every file as it goes. It never writes over a Home that's there.

1. On the computer you're restoring to, install Ri if it isn't there yet. See [Install Ri](/docs/getting-started/install). With the desktop app, turn on **Add `ri` to Terminal** in **Settings**, under **This computer**.
2. If Ri is running there, stop it with `ri stop`. If an old Home is in the way, rename its folder to set it aside. [Your Home](/docs/concepts/home) says where the folder is.
3. Get the backup onto this computer. It's a folder named for its date, like ri-20261208-033004, inside your Home's folder in the place your backups went.
4. Restore it: `ri home import ~/Downloads/ri-20261208-033004`.
5. Run `ri home claim`, then `ri start`.

If you restored onto a new computer, your phone and other devices need its address. Pair them again, or run `ri connect --address` with the new address on each one.

### If an older backup's sign-ins are locked

For a while, Ri locked the sign-ins inside each backup with a recovery key. If you restore one of those, Ri says they were left out. Everything else is restored, and you can reconnect your Connectors, pair your devices, and join your teams again.

To bring the sign-ins back too, you need the key. If the Home that made the backup still runs, `ri backup recovery-key` shows it there. Import the backup into an empty folder, with `--recovery-key` and the key at the end.

## Teams

A team you run on this computer backs up every night too, into a folder beside it. To send its backups somewhere else, use the same commands with the team's folder after `--root`. `ri status` lists the folder of every Home on this computer.

```sh
ri backup add "/Volumes/Backup Drive/Ri Backups" --root ~/Teams/Acme
ri backup status --root ~/Teams/Acme
```

To restore a team, import its backup into an empty folder with `ri home import` followed by the backup, and `--root` with the new folder. Then run `ri home claim --root` with that folder.

## Other ways to keep a copy

Backups are the way to survive losing the computer. Ri has two more tools for history on the same computer. See [Your data and backups](/docs/guides/data-and-backups).
