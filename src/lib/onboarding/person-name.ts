import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';

const execFileAsync = promisify(execFile);

/**
 * What the person is probably called, for the name field in first-run setup
 * to start with. Looked up on the computer that runs Ri: the name in their
 * git settings, then the full name on their account. Nothing is saved until
 * they start.
 */
export async function suggestPersonName(): Promise<string | null> {
  const [git, account] = await Promise.all([
    read('git', ['config', '--global', 'user.name']),
    process.platform === 'darwin' ? read('id', ['-F'])
      : process.platform === 'linux' ? read('getent', ['passwd', loginName()]).then((line) => line?.split(':')[4]?.split(',')[0] ?? null)
        : null,
  ]);
  return firstName(git, loginName()) ?? firstName(account, loginName());
}

/**
 * The first word of a full name, or null when it doesn't read as one: empty,
 * a login ("root", "dev01") or a bot.
 */
export function firstName(full: string | null | undefined, login: string): string | null {
  const name = full?.trim();
  if (!name || name.toLowerCase() === login.toLowerCase() || /\bbot\b|\[bot\]/i.test(name)) return null;
  const first = name.split(/\s+/)[0]!;
  return /^\p{L}[\p{L}\p{M}'’.-]*$/u.test(first) ? first : null;
}

function loginName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}

async function read(command: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, { env: sanitizeChildEnv(), timeout: 3_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
