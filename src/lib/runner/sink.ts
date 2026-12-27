/**
 * The runner's one sink, installed by whoever hosts the runner: the home's
 * sink in the home's server, a worker's journal on a connected device.
 * Kept on `globalThis`, like the rest of the runner's state, so Next.js
 * module re-evaluation doesn't lose it.
 */

import type { RunnerSink } from './types';

const SINK_KEY = Symbol.for('@ri/runner-sink');
const globalRef = globalThis as unknown as { [SINK_KEY]?: RunnerSink };

export function installRunnerSink(sink: RunnerSink): void {
  globalRef[SINK_KEY] = sink;
}

export function runnerSink(): RunnerSink {
  const sink = globalRef[SINK_KEY];
  if (!sink) throw new Error('No runner sink installed. The runner has nowhere to report.');
  return sink;
}

/**
 * This process is about to exit and closes its harnesses itself, as it must on
 * Windows. A turn that ends now was cut off. Nobody stopped it, and it didn't
 * fail, so nothing says so: the next server settles it, or carries its chat on
 * (docs/always-on-spec.md 6.3), as it does where harnesses end with the process.
 */
export function leaveTurnsToNextServer(): void {
  const sink = globalRef[SINK_KEY];
  if (!sink) return;
  globalRef[SINK_KEY] = { ...sink, signal: (chatSessionId, signal) => {
    if (signal.type === 'turn_result' && (!signal.ok || signal.stopped)) return;
    sink.signal(chatSessionId, signal);
  } };
}

export function hasRunnerSink(): boolean {
  return globalRef[SINK_KEY] !== undefined;
}
