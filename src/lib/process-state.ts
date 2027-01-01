/**
 * One value per Node process, by name, even when a module is loaded twice.
 *
 * The server is one bundle, so its modules load once and new state can be an
 * ordinary module-level variable. This is for what has to outlive that: a test
 * that loads a module again and expects the same database connection.
 */
export function processState<T>(name: string, init: () => T): T {
  const slots = globalThis as unknown as Record<symbol, T | undefined>;
  const key = Symbol.for(`ri.process.${name}`);
  return (slots[key] ??= init());
}
