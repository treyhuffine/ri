/**
 * Build-only stand-in for the page's live stream. A preview has no Home to
 * stream from, so a component that follows a chat live (a handoff on its own
 * page) subscribes to nothing instead of opening a connection.
 */
import type { PageStream } from '@/lib/realtime/page-stream';
export type { TerminalPosition } from '@/lib/realtime/page-stream';

const subscribe = () => () => {};
const quiet = { subscribeSession: subscribe, subscribeGlobal: subscribe, subscribeTerminal: subscribe };

export function pageStream(): Pick<PageStream, keyof typeof quiet> {
  return quiet;
}
