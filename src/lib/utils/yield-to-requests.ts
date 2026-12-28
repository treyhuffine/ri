/**
 * Lets waiting requests run before a long job goes on.
 *
 * Never `setImmediate` from `node:timers/promises`, or `promisify(setImmediate)`:
 * inside the server Next replaces both with a version that calls itself until
 * the stack overflows. Tests and scripts have Node's own, so only a running
 * Home fails. Lint rejects the import, and a test of server code that yields
 * imports `@/test/next-timers` to run with Next's.
 */
export function yieldToRequests() {
  return new Promise<void>(resolve => setImmediate(resolve));
}
