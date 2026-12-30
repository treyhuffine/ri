/**
 * Global test sandbox: point the app home at a throwaway temp dir before any
 * test code runs. Without this, a test that sandboxes only the DB
 * (`RI_DB_PATH`) still leaks side-channel writes into the real prod home —
 * the markdown mirror resolves through `getAppRoot()`, which falls back to
 * `~/<APP_SHORT_ID>` when `<APP>_ROOT` is unset. That is exactly how test
 * fixtures ended up exported into the production mirror (2026-09-11).
 *
 * Always a fresh one, whatever the shell running the tests has set. Under
 * `pnpm iso`, the launcher sets the root, database, config and work paths to
 * that instance's, and a test that sets only the root would otherwise read
 * and write that instance's database and config (and seven tests failed
 * there for it, P2 review). Tests that need a specific home set it
 * themselves, after this runs.
 */
import path from 'node:path';
import { HARNESS_REGISTRY } from '@/lib/harness/registry';
import { makeTestHome } from './test-homes';
import { APP_ROOT_ENV, BRAIN_PATH_ENV, CONFIG_DIR_ENV, DB_PATH_ENV, WORK_DIR_ENV } from '@/lib/config/paths';

process.env[APP_ROOT_ENV] = makeTestHome();
for (const name of [DB_PATH_ENV, CONFIG_DIR_ENV, WORK_DIR_ENV, BRAIN_PATH_ENV]) delete process.env[name];

/**
 * No test reaches a paid model API with the key of whoever runs the tests.
 * With `OPENAI_API_KEY` in the shell, every task or note a test saved sent
 * its text to OpenAI for an embedding, and the answer landed after the test
 * had closed its database (the review's "closed database" rejections). Tests
 * that need a key set their own.
 */
for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'CURSOR_API_KEY', 'GEMINI_API_KEY']) delete process.env[name];

/**
 * No test reaches a real server on this machine. A call to the app's own
 * server (`serverFetch`, the CLI's self-calls) falls back to port 4224 when
 * nothing says otherwise, and on a machine that runs Ri, production answers
 * there. Point those calls at the discard port, where nothing listens, so an
 * unmocked self-call fails at once instead of reaching production. Tests
 * that start their own server pass its address explicitly.
 */
if (!process.env.PORT) {
  process.env.PORT = '9';
}

/**
 * No test reaches this computer's Ri installation: its release store, its
 * Homes' records and launchers, or `~/.local/bin/ri`. With a release on the
 * machine, `ri start` in a test would otherwise supervise a test Home through
 * the real launchd or systemd. Tests that need an installation set their own.
 */
process.env.RI_INSTALL_ROOT = path.join(process.env[APP_ROOT_ENV]!, 'installation');
process.env.RI_COMMAND_DIR = path.join(process.env[APP_ROOT_ENV]!, 'command');

/**
 * No test reads the hosted app catalog from GitHub. The shipped list only, unless a test names
 * another (`RI_APP_CATALOG`), and the feed's own tests stub `fetch` and clear this.
 */
process.env.RI_APP_CATALOG = 'bundled';

/** Native providers must be mocked or explicitly pointed at a test binary.
 * A missed mock must fail locally rather than use the operator's signed-in CLI.
 * Tests with controlled stand-ins set their command override after setup. */
for (const [harness, definition] of Object.entries(HARNESS_REGISTRY)) {
  process.env[definition.commandEnv] = path.join(process.env[APP_ROOT_ENV]!, 'no-real-harness', harness);
}

/**
 * No test signals its own process group. A pid read from a file a child is
 * still writing parses as 0, and `process.kill(0)` or `process.kill(-0)` sends
 * the signal to every process in this group: vitest and the pnpm that started
 * it. A test cleanup did that on CI and killed `pnpm test` mid-run with no
 * failure to show. Read a child's pid with `src/test/pids.ts`.
 */
const signal = process.kill.bind(process);
process.kill = ((pid: number, kind?: string | number) => {
  if (pid === 0 || pid === -process.pid) throw new Error(`A test asked to signal process group ${pid}, which holds the test runner itself.`);
  return signal(pid, kind);
}) as typeof process.kill;
