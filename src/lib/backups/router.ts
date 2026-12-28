import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';
import { openInTarget } from '@/lib/fs/open-target';
import { homeOwnerProcedure, router } from '@/lib/trpc/init';
import { rcloneRemotes } from './cloud';
import { BACKUP_NAME } from './list';
import { PlaceError, addCloudPlace, addFolderPlace, confirmPlaces, removePlace, setPlaceKeep } from './manage';
import type { PlaceSuggestion } from './places';
import { BackupCliError, askBackupCli, backupOverview, startBackupProcess } from './schedule';
import { MAX_KEEP, defaultPlace, readRunning, updateBackupSettings } from './state';

const PLACES_TIMEOUT_MS = 20_000;
const ADD_TIMEOUT_MS = 20_000;

const placeId = z.string().min(1).max(64);

/** A place change, with its refusal as a request error. */
async function changePlaces(change: () => unknown): Promise<ReturnType<typeof backupOverview>> {
  try {
    await change();
  } catch (error) {
    if (error instanceof PlaceError) throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
    throw error;
  }
  return backupOverview();
}

/** Start `ri backup <args>`, or say why it can't start. */
function start(args: string[]): { started: true } {
  if (readRunning()) throw new TRPCError({ code: 'CONFLICT', message: 'A backup or check is already running.' });
  if (!startBackupProcess(args)) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "This Ri can't start a backup here. Run `ri backup` in a terminal." });
  }
  return { started: true };
}

/**
 * Settings, Backups (docs/backups.md). Backups copy everything in the Home,
 * secrets included, to a folder on the computer running it, so only the
 * Home's owner sees or changes them: the person at a personal Home, a team's
 * owner on a team's server.
 */
export const backupsRouter = router({
  overview: homeOwnerProcedure.query(() => backupOverview()),
  /**
   * Places Ri can see here, and the cloud storage rclone has set up. Looking
   * reads drives, so a short `ri backup` process does it (`askBackupCli`).
   * When it doesn't answer, this computer is still offered.
   */
  places: homeOwnerProcedure.query(async (): Promise<{ suggestions: PlaceSuggestion[]; rclone: { installed: boolean; remotes: string[] }; problem?: string }> => {
    try {
      return await askBackupCli<{ suggestions: PlaceSuggestion[]; rclone: { installed: boolean; remotes: string[] } }>(['places'], PLACES_TIMEOUT_MS);
    } catch (error) {
      const thisComputer: PlaceSuggestion = { kind: 'this-computer', label: 'This computer', path: defaultPlace(), offComputer: false };
      return {
        suggestions: [thisComputer],
        rclone: await rcloneRemotes(),
        problem: `Ri couldn't look for drives and cloud folders here. ${error instanceof Error ? error.message : ''} If a drive isn't answering, disconnect it and try again.`.replace(/\s+/g, ' ').trim(),
      };
    }
  }),
  /**
   * Add a folder place. Checking the folder reads it, so a short `ri backup`
   * process does that (`askBackupCli`), and a drive that stopped answering
   * fails this request instead of freezing the server.
   */
  addFolder: homeOwnerProcedure
    .input(z.object({ folder: z.string().min(1).max(1000).nullable(), label: z.string().max(100).optional() }).strict())
    .mutation(async ({ input }) => {
      if (input.folder === null) return changePlaces(() => addFolderPlace(null));
      let answer: { ok: boolean; error?: string };
      try {
        answer = await askBackupCli(['add', input.folder, ...(input.label ? ['--label', input.label] : [])], ADD_TIMEOUT_MS);
      } catch (error) {
        const reason = error instanceof BackupCliError && error.timedOut
          ? `That folder didn't answer within ${ADD_TIMEOUT_MS / 1000} seconds. If it's on a drive, check the drive is connected and working.`
          : `Ri couldn't check that folder. ${error instanceof Error ? error.message : ''}`.trim();
        throw new TRPCError({ code: 'BAD_REQUEST', message: reason });
      }
      if (!answer.ok) throw new TRPCError({ code: 'BAD_REQUEST', message: answer.error ?? "That folder can't hold backups." });
      return backupOverview();
    }),
  addCloud: homeOwnerProcedure
    .input(z.object({ remote: z.string().min(2).max(1000), label: z.string().max(100).optional() }).strict())
    .mutation(({ input }) => changePlaces(() => addCloudPlace(input.remote, { label: input.label }))),
  removePlace: homeOwnerProcedure
    .input(z.object({ id: placeId }).strict())
    .mutation(({ input }) => changePlaces(() => removePlace(input.id))),
  /** Keep the places as they are and count it as chosen (backups staying on this computer, on purpose). */
  confirmPlaces: homeOwnerProcedure.mutation(() => changePlaces(() => confirmPlaces())),
  /** One place's own keep, or null to follow the settings' number. */
  setPlaceKeep: homeOwnerProcedure
    .input(z.object({ id: placeId, keep: z.number().int().min(1).max(MAX_KEEP).nullable() }).strict())
    .mutation(({ input }) => changePlaces(() => setPlaceKeep(input.id, input.keep))),
  setKeep: homeOwnerProcedure
    .input(z.object({ keep: z.number().int().min(1).max(MAX_KEEP) }).strict())
    .mutation(({ input }) => {
      updateBackupSettings({ keep: input.keep });
      return backupOverview();
    }),
  backUpNow: homeOwnerProcedure.mutation(() => start(['run'])),
  check: homeOwnerProcedure
    .input(z.object({ placeId, name: z.string().regex(BACKUP_NAME) }).strict())
    .mutation(({ input }) => start(['check', input.name, '--place', input.placeId])),
  /**
   * Show a folder place, or one of this Home's backups there, in the computer's
   * file manager. Only for a browser on the computer running Ri, which sends
   * `x-ri-host` the way `/api/fs/open` requires (its comment says why), and
   * only for folders Ri itself lists, never a path from the request.
   */
  reveal: homeOwnerProcedure
    .input(z.object({ placeId, name: z.string().regex(BACKUP_NAME).optional() }).strict())
    .mutation(async ({ ctx, input }) => {
      if (ctx.request.headers.get('x-ri-host') !== '1') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Open it on the computer running Ri.' });
      }
      const place = backupOverview().places.find((p) => p.id === input.placeId);
      if (!place || place.kind !== 'folder') throw new TRPCError({ code: 'NOT_FOUND', message: 'That place is not a folder on this computer.' });
      const overview = backupOverview();
      const folder = input.name
        ? place.backups.find((b) => b.name === input.name)?.dir
        : overview.homeFolder ? path.join(/* turbopackIgnore: true */ place.location, overview.homeFolder) : place.location;
      if (!folder) throw new TRPCError({ code: 'NOT_FOUND', message: `There's no backup named ${input.name} in ${place.label}.` });
      // Known from the last run, not by looking: the place may be a drive that stopped answering.
      if (!input.name && place.backups.length === 0) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'There are no backups there yet. Back up now to make the folder.' });
      }
      const opened = await openInTarget('finder', folder);
      if (!opened.ok) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: opened.message ?? "Ri couldn't open the folder." });
      return { ok: true as const };
    }),
});
