/**
 * Backups for chats (docs/backups.md): how they're going, and one now. A
 * main chat that's asked "are my backups working?" reads `backup_status`
 * rather than guessing. Where backups go stays a person's choice in Settings,
 * so there's no action to change it.
 */

import { backupOverview, startBackupProcess } from '@/lib/backups/schedule';
import { readRunning } from '@/lib/backups/state';
import { isTeamAuthority } from '@/lib/home/authority';
import { ActionError, defineAction, type ActionContext } from './types';

function personalHomeOnly(ctx: ActionContext): void {
  if (ctx.caller?.scope === 'home_content') {
    throw new ActionError('unsupported', 'Backups are part of Ri itself, not its content.', 'Ask in Ri.');
  }
  if (isTeamAuthority()) {
    throw new ActionError('unsupported', "A team's backups belong to whoever runs its server.", 'They see them in Settings, Backups there.');
  }
}

const backup_status_action = defineAction({
  name: 'backup_status',
  description:
    "How this Home's nightly backups are going: every place they go (folders and cloud storage) with each one's last result and the backups kept there, " +
    'whether any place survives this computer dying, the last run and any error, and when the next one runs. ' +
    'Use it before answering whether backups work. The person adds and removes places in Settings, Backups.',
  params: {},
  handler: (ctx) => {
    personalHomeOnly(ctx);
    const o = backupOverview();
    return {
      ...o,
      hint: o.onlyThisComputer
        ? "Backups stay on this computer, so they won't survive it dying. Settings, Backups (or `ri backup add`) adds iCloud Drive, Dropbox, a drive or cloud storage."
        : undefined,
    };
  },
});

const backup_now_action = defineAction({
  name: 'backup_now',
  description:
    'Start a backup of this Home now, in the background. Returns at once: read backup_status for how it went. ' +
    'Safe to repeat, since a backup already running is left to finish.',
  params: {},
  mutating: true,
  handler: (ctx) => {
    personalHomeOnly(ctx);
    const running = readRunning();
    if (running) return { started: false, running };
    if (!startBackupProcess(['run'])) {
      throw new ActionError('unsupported', "This Ri can't start a backup from here.", 'Run `ri backup` in a terminal on the computer running Ri.');
    }
    return { started: true };
  },
});

export const backupActions = [backup_status_action, backup_now_action] as const;
