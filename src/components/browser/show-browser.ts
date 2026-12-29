/**
 * Point the Browser beside a chat, on an agent's page or on Home at one
 * browser. A request card opens that tool, and this says which browser the
 * request is in, since the person may have switched it to another.
 *
 * The view may not be there yet, or may be mounted again a moment later, so
 * the ask stays for a few seconds instead of being taken by the first to look.
 */
import { useEffect, useState } from 'react';

const EVENT_NAME = 'ri:show-browser';
const TTL_MS = 15_000;

/** Every Browser on screen. Only the person's own can be asked for this way, since it's in all of them. */
export const ANYWHERE = '*';

let asked: { beside: string | null; profile: string; at: number } | null = null;

/** `beside` is the agent whose tools the Browser is in, or null for the person's own. */
export function showBrowser(beside: string | null, profile: string): void {
  asked = { beside, profile, at: Date.now() };
  window.dispatchEvent(new Event(EVENT_NAME));
}

/** Ask the dashboard to bring up the Browser, from somewhere it can't be shown, such as Settings. */
export const OPEN_BROWSER = 'ri:open-browser';
export function openBrowser(profile: string): void {
  showBrowser(ANYWHERE, profile);
  window.dispatchEvent(new Event(OPEN_BROWSER));
}

function shown(beside: string | null): string | null {
  return asked && (asked.beside === beside || asked.beside === ANYWHERE) && Date.now() - asked.at < TTL_MS ? asked.profile : null;
}

/** The one the person was last in when it wasn't beside an agent, so going to a chat and back doesn't lose their place. */
let theirs: string | null = null;

/** The browser picked here, by the person or by an ask. Null is the one the view opens with. */
export function usePickedBrowser(beside: string | null): [string | null, (profile: string) => void] {
  const [picked, pick] = useState(() => shown(beside) ?? (beside === null ? theirs : null));
  useEffect(() => { if (beside === null) theirs = picked; }, [beside, picked]);
  useEffect(() => {
    const look = () => { const profile = shown(beside); if (profile) pick(profile); };
    window.addEventListener(EVENT_NAME, look);
    return () => window.removeEventListener(EVENT_NAME, look);
  }, [beside]);
  return [picked, pick];
}
