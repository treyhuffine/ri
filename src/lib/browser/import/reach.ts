/**
 * Opens what another browser on this computer keeps.
 *
 * On a Mac, whoever opens a file of another app's waits until the person has
 * answered whether they may. There's no telling how long that takes, and Node
 * can only have a few files open that way before every other one waits behind
 * them. So another program opens it there, which can be left waiting and
 * stopped. macOS asks in Ri's name all the same.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { untraced } from '@/lib/utils/untraced';

export interface Reach {
  open: (file: string) => Promise<Buffer>;
  /** The folders in one. */
  folders: (at: string) => Promise<string[]>;
}

/** Long enough to get to that computer and answer, or to find a password. */
export const ANSWER_MS = 3 * 60_000;
const MOST_BYTES = 2 ** 30;

const directly: Reach = {
  open: file => fs.promises.readFile(/* turbopackIgnore: true */ file),
  folders: async at => (await fs.promises.readdir(/* turbopackIgnore: true */ at, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(({ name }) => name).sort(),
};

const throughAnother = (waitMs: number, signal?: AbortSignal): Reach => {
  const run = (command: string, args: string[]) => new Promise<Buffer>((resolve, reject) => {
    execFile(untraced(command), args, { encoding: 'buffer', maxBuffer: MOST_BYTES, timeout: waitMs, signal, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C' } }, (error, said, complaint) => {
      if (!error) return resolve(said);
      const why = complaint.toString();
      const code = error.killed ? 'ETIMEDOUT' : /not permitted|denied/i.test(why) ? 'EPERM' : /No such file/i.test(why) ? 'ENOENT' : 'EIO';
      reject(Object.assign(new Error(why || error.message), { code }));
    });
  });
  return {
    open: file => run('/bin/cat', [file]),
    // Folders end with a slash.
    folders: async at => (await run('/bin/ls', ['-1p', at])).toString('utf8').split('\n').filter(name => name.endsWith('/')).map(name => name.slice(0, -1)).sort(),
  };
};

export const reachOn = (platform: NodeJS.Platform, waitMs = ANSWER_MS, signal?: AbortSignal): Reach => (platform === 'darwin' ? throughAnother(waitMs, signal) : directly);
