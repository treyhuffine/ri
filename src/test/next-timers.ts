/**
 * Import first in a test of server code that yields, to run it with the timers
 * the server has. Next replaces `setImmediate` in every form when it starts.
 * The built server reads builtins with `require`, which sees the replacement.
 * Vitest imports them, which doesn't until the two are synced.
 */
import { syncBuiltinESMExports } from 'node:module';
import 'next/dist/server/node-environment-extensions/fast-set-immediate.external';

syncBuiltinESMExports();
