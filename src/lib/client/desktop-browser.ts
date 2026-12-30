/**
 * What Ri's page and the desktop app say to each other about the person's own
 * browser, which on a computer with the app is made of real pages in the
 * window (desktop/browser-pane.ts). Types and schemas only.
 */
import { z } from 'zod/v4';
import { browserViewCommandSchema, type BrowserViewDownload, type BrowserViewTab } from '@/lib/browser/viewer-contract';

/** Something only the person can answer before the page goes on. */
export type DesktopBrowserAsk = { id: string; site: string } & (
  | { kind: 'permission'; wants: 'camera' | 'microphone' | 'camera and microphone' | 'clipboard' }
  | { kind: 'app'; app: string }
  | { kind: 'password'; realm: string }
);

export interface DesktopBrowserState {
  tabs: BrowserViewTab[];
  activeTabId: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  page: 'ready' | 'busy' | 'crashed';
  /** Why the page in front couldn't be opened. */
  failure: { title: string; detail: string } | null;
  ask: DesktopBrowserAsk | null;
  /** The page asked for a passkey, and can't have one. An older app doesn't say. */
  passkey?: boolean;
  /** Newest first. They're on this computer, so `fileName` is always null. */
  downloads: BrowserViewDownload[];
  /** What the site in front was given and still has. */
  allowed: string[];
  playing: boolean;
  muted: boolean;
  zoom: number;
}

/**
 * Whether this computer and the Home are one set of sign-ins. `here` is a Home
 * on this computer, which always is. `unknown` is one that can't, or that
 * hasn't said, so there's nothing to ask.
 */
export interface DesktopBrowserSharing {
  state: 'here' | 'unknown' | 'ask' | 'on' | 'off';
  /** The Home isn't locked with the key it was known by, so it may be another. */
  newKey?: true;
}

const id = z.string().min(1).max(128);
const pixels = z.number().finite().min(-20_000).max(20_000);
export const desktopBrowserActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('open') }).strict(),
  z.object({
    type: z.literal('place'),
    /** Which Browser view this is. Only the one on screen has a place. */
    view: id,
    /** Where the page goes, in the window's CSS pixels. Null when it isn't showing. */
    rect: z.object({ x: pixels, y: pixels, width: pixels.min(0), height: pixels.min(0) }).strict().nullable(),
    /** Something of Ri's is over the page, which would otherwise be behind it. */
    covered: z.boolean(),
    /** The keyboard is in the browser's own bar, so its shortcuts apply. */
    engaged: z.boolean(),
  }).strict(),
  z.object({ type: z.literal('run'), command: browserViewCommandSchema }).strict(),
  /** The page in front as it looks now, no wider than `width`. Null when it isn't showing. */
  z.object({ type: z.literal('picture'), width: z.number().int().min(100).max(8_000).optional() }).strict(),
  /** Whether to say where the pointer goes on the page, which is only heard there. */
  z.object({ type: z.literal('follow-pointer'), on: z.boolean() }).strict(),
  /** What's on the page in front to point at, and what one of those is. */
  z.object({ type: z.literal('items') }).strict(),
  z.object({ type: z.literal('find') }).strict(),
  z.object({ type: z.literal('describe'), index: z.number().int().min(0).max(100_000) }).strict(),
  /** Whether a link from another app opened that nobody has brought the Browser up for. Asking takes it. */
  z.object({ type: z.literal('take-link') }).strict(),
  z.object({ type: z.literal('focus') }).strict(),
  z.object({ type: z.literal('zoom'), zoom: z.number().min(0.25).max(5) }).strict(),
  z.object({ type: z.literal('mute'), muted: z.boolean() }).strict(),
  z.object({ type: z.literal('forget-site') }).strict(),
  z.object({ type: z.literal('answer'), ask: id, allow: z.boolean(), username: z.string().max(1024).optional(), password: z.string().max(4096).optional() }).strict(),
  z.object({ type: z.literal('download'), id, show: z.boolean() }).strict(),
  /** The other browsers on this computer, and bringing in the sign-ins of one. */
  z.object({ type: z.literal('import-sources') }).strict(),
  z.object({ type: z.literal('import'), source: z.string().min(1).max(4096), site: z.string().min(1).max(253).optional() }).strict(),
  /** They cancelled while it waited for an answer. */
  z.object({ type: z.literal('import-stop') }).strict(),
  /** Whether this computer and the Home share sign-ins, and their answer to that. */
  z.object({ type: z.literal('sharing') }).strict(),
  z.object({ type: z.literal('share'), on: z.boolean() }).strict(),
  /** Where macOS lets an app read Safari's. */
  z.object({ type: z.literal('disk-access') }).strict(),
]);
export type DesktopBrowserAction = z.infer<typeof desktopBrowserActionSchema>;

export type DesktopBrowserEvent =
  | { type: 'state'; state: DesktopBrowserState }
  /** Where the pointer is on the page, in the window's pixels, once asked to follow it. */
  | { type: 'pointer'; x: number; y: number; click: boolean }
  /** The person asked for the address field from inside a page. */
  | { type: 'address' }
  /** A link from another app opened here, so the Browser should come up. `take-link` says whether it still should. */
  | { type: 'show' }
  | { type: 'sharing'; sharing: DesktopBrowserSharing }
  /** The profile was deleted, here or on another device, and what this computer had of it is gone. */
  | { type: 'deleted' };

export interface DesktopBrowserBridge {
  /** It has each of their profiles, rather than only their own. */
  profiles?: true;
  /** It can bring in sign-ins from another browser on this computer. */
  imports?: true;
  /** It can share sign-ins with a Home on another computer. */
  sharing?: true;
  /** `profile`: which of theirs. Null is their own. */
  act(action: DesktopBrowserAction, profile?: string | null): Promise<unknown>;
  onEvent(callback: (event: DesktopBrowserEvent & { profile?: string | null }) => void): () => void;
}
