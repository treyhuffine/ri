import type { HarnessId } from './registry';

/**
 * Flags every one-shot run needs, whatever it's for. `codex exec` refuses a
 * folder that isn't a git repository or on the person's trusted list, and Ri
 * runs its own calls in the home folder, which is neither on a new computer:
 * without the flag the first run's test and every background call fail there.
 * Chats don't need it (`codex app-server` has no such check).
 */
export const ONE_SHOT_ARGS: Record<HarnessId, readonly string[]> = {
  claude: [],
  codex: ['--skip-git-repo-check'],
  cursor: [],
  opencode: [],
  antigravity: [],
};
