/** Lets waiting requests run before a long job goes on. */
export function yieldToRequests() {
  return new Promise<void>(resolve => setImmediate(resolve));
}
