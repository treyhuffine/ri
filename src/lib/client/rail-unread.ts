/**
 * Whether the rail lists what's unread: the agents-only rail's Unread row, and
 * Needs you at the top of the other styles. Hidden since 2026-12-21, because
 * the top bar's lists show the same chats from every view. Hidden rather than
 * removed while it's open whether the rail's own list could say something the
 * top bar doesn't (docs/rail-agents-first.md). Its tests still run with it on.
 */
export const RAIL_UNREAD_SHOWN: boolean = false;
