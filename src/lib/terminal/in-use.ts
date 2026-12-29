/**
 * How many terminals an update or planned restart should wait for
 * (docs/always-on-spec.md 7.2): one a window is showing, or one running a
 * command, since walking away from a long job is normal. An idle shell nobody
 * has open doesn't count, because nothing ever closes those by itself. Reads the
 * registry pty-manager keeps on globalThis, so the service's HTTP host can ask
 * without loading node-pty.
 */
import path from 'node:path';

interface Terminal { exited: boolean; ownerId: string; cwd: string; shell: string; listeners: Set<unknown>; proc: { process: string } }

function runningCommand(terminal: Terminal) {
  // The foreground process, which is the shell itself when it's idle. Linux
  // reports the full path it was started with, macOS only the name.
  try { return path.basename(/* turbopackIgnore: true */ terminal.proc.process) !== path.basename(/* turbopackIgnore: true */ terminal.shell); }
  catch { return false; }
}

const terminals = () => (globalThis as { __ptyRegistry?: { terminals: Map<string, Terminal> } }).__ptyRegistry;

/** The commands running in terminals opened in a folder `inside` accepts, by name, and whose terminal each is in. An idle shell runs none. */
export function runningCommandsIn(inside: (cwd: string) => boolean): Array<{ command: string; ownerId: string }> {
  return [...(terminals()?.terminals.values() ?? [])]
    .filter((terminal) => !terminal.exited && runningCommand(terminal) && inside(terminal.cwd))
    .map((terminal) => ({ command: path.basename(/* turbopackIgnore: true */ terminal.proc.process), ownerId: terminal.ownerId }));
}

export function terminalsInUse(): number {
  const registry = terminals();
  if (!registry) return 0;
  let inUse = 0;
  for (const terminal of registry.terminals.values()) {
    if (!terminal.exited && (terminal.listeners.size > 0 || runningCommand(terminal))) inUse++;
  }
  return inUse;
}
