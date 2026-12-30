/**
 * What the Browser view and the Home say to each other. Client-safe: types and
 * schemas only.
 *
 * Down the subscription: the state of the browser whenever it changes, and
 * pictures of the page. Up: what the person did, in order, and commands from
 * the toolbar. Coordinates are the page's own CSS pixels.
 *
 * What someone does names what they did it to: the picture they clicked on,
 * the box they answered, the list they chose from. If that's gone by the time
 * it arrives, it isn't done to whatever took its place.
 */
import { z } from 'zod/v4';
import type { TabControl } from './control';
import type { SoundPackets } from './sound';

export interface BrowserViewTab {
  /** DevTools' id for the tab, the same across reconnects. */
  id: string;
  url: string;
  title: string;
  /** The site's icon as a data URL, once the tab has been looked at. */
  icon: string | null;
  /** A new tab, with nothing in it. A page without an address isn't: another page may have written it, or it's on its way. */
  blank: boolean;
  /** An agent is working in it, or asked the person for something there. */
  agent?: 'agent' | 'asked';
}

export interface BrowserViewDialog {
  id: string;
  type: 'alert' | 'confirm' | 'prompt';
  message: string;
  defaultValue: string;
  /** The site asking. */
  site: string;
}

/** The page asked the person for files. */
export interface BrowserViewChooser {
  id: string;
  multiple: boolean;
  /** What the page says it takes, as an `accept` attribute has it. */
  accept: string;
  /** It wants a folder, which can't be sent from another device. */
  folder: boolean;
  site: string;
}

export interface BrowserViewDownload {
  id: string;
  name: string;
  site: string;
  state: 'running' | 'done' | 'failed' | 'canceled';
  received: number;
  /** Zero when the site didn't say. */
  total: number;
  /** The attachment it became, once it's all here. */
  fileName: string | null;
  mimeType: string | null;
  /** The person started it, not an agent. */
  mine: boolean;
}

export interface BrowserViewSignIn { id: string; site: string; realm: string }

export interface BrowserViewState {
  profile: string;
  /** "Your browser", what they called the profile, or the agent's name. */
  name: string;
  /** The profile an agent is signed in with, when it isn't the person's own. */
  signedInAs: string | null;
  /** Signing in here signs in their agents too. */
  sharesSignIns: boolean;
  tabs: BrowserViewTab[];
  activeTabId: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** `busy`: the page has stopped answering. `crashed`: it's gone until it's reloaded. */
  page: 'ready' | 'busy' | 'crashed';
  dialog: BrowserViewDialog | null;
  /** The site wants a name and password before it shows anything. */
  signIn: BrowserViewSignIn | null;
  /** The page asked for a passkey, and can't have one. */
  passkey: boolean;
  chooser: BrowserViewChooser | null;
  /** Newest first. */
  downloads: BrowserViewDownload[];
  /** Something here can be heard, or could be if it weren't muted. */
  playing: boolean;
  /** Who is using the tab on this screen. */
  control: TabControl;
}

export interface BrowserViewFrame {
  id: number;
  tabId: string;
  /** A JPEG, base64. */
  data: string;
  /** The page's size in CSS pixels. The picture can hold more of them. */
  width: number;
  height: number;
}

/** What pictures are compared by, in their own pixels. */
export const PICTURE_TILE = 32;
/** All of a pixel but the last bit of each color. Brave flips a few of those whenever a page reads a picture back, so sites can't tell people apart by it. */
export const PIXEL_BITS = 0xfefefe;
/** VP9, which every Chromium makes and every browser with WebCodecs plays. It never holds a picture back for the next one, which some H.264 players do. */
export const VIDEO_CODEC = 'vp09.00.51.08';

/** The same picture as video: what it takes to get there from the one before. */
export interface BrowserViewVideo extends BrowserViewFrame {
  /** It doesn't need the one before. */
  key: boolean;
  /** The tiles that differ from the last picture, or null for all of it. Video is never exactly the same twice, so the Home says. */
  changed: number[] | null;
  /** How big the picture is, in its own pixels. Video is rounded up to an even size. */
  across: number;
  down: number;
}

/** Where on the page an agent is about to do something, in the page's CSS pixels. */
export interface BrowserViewPointer { tabId: string; x: number; y: number; click: boolean }

export type BrowserViewEvent =
  | { type: 'state'; viewerId: string; state: BrowserViewState }
  | { type: 'frame'; frame: BrowserViewFrame }
  | { type: 'video'; frame: BrowserViewVideo }
  | { type: 'sound'; sound: SoundPackets }
  | { type: 'pointer'; pointer: BrowserViewPointer }
  /** The browser was closed. Nothing starts it again until the person asks. */
  | { type: 'closed' };

/** Part of the page that takes typing, opens a dropdown, or turns the pointer into a hand. */
export interface BrowserViewSpot {
  kind: 'field' | 'list' | 'link';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserViewArea { left: number; top: number; width: number; height: number }

/** The page at the screen's full resolution, taken once it stops moving. */
export interface BrowserViewCapture {
  /** The last ordinary picture sent before this one was taken. */
  after: number;
  tabId: string;
  data: string;
  /** The page's, in CSS pixels. */
  width: number;
  height: number;
  /** The part of the page the picture is of, or null for all of it. */
  area: BrowserViewArea | null;
  spots: BrowserViewSpot[];
}

/** A dropdown's choices, for the view to show itself. */
export interface BrowserViewList {
  id: string;
  selected: number;
  options: Array<{ index: number; label: string; group: string | null; disabled: boolean }>;
}

export interface BrowserViewSize { width: number; height: number; scale: number }

export const MAX_UPLOAD_BYTES = 2 * 1024 ** 3;
export const UPLOAD_PIECE_BYTES = 768 * 1024;

const id = z.string().min(1).max(128);
const coordinate = z.number().finite().min(-10_000).max(10_000);
/** DevTools' bits: Alt 1, Control 2, Meta 4, Shift 8. */
const modifiers = z.number().int().min(0).max(15);
const side = z.number().int().min(1).max(20_000);
/** The picture they were looking at. The same point is something else on a page of another width. */
const pictureSchema = z.object({ tabId: id, width: side, height: side }).strict();
export type BrowserViewPicture = z.infer<typeof pictureSchema>;
const pointSchema = z.object({ x: coordinate, y: coordinate, on: pictureSchema }).strict();
export type BrowserViewPoint = z.infer<typeof pointSchema>;

export const browserViewSizeSchema = z.object({
  width: z.number().int().min(240).max(3840),
  height: z.number().int().min(200).max(2400),
  /** Device pixels per CSS pixel. */
  scale: z.number().min(0.5).max(4),
}).strict();

export const browserViewInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mouse'), action: z.enum(['move', 'down', 'up']), ...pointSchema.shape,
    button: z.enum(['left', 'middle', 'right']).optional(), clicks: z.number().int().min(1).max(3).optional(), modifiers,
  }).strict(),
  z.object({ kind: z.literal('wheel'), x: coordinate, y: coordinate, dx: coordinate, dy: coordinate, modifiers }).strict(),
  z.object({
    kind: z.literal('key'), action: z.enum(['down', 'up']), key: z.string().min(1).max(32), code: z.string().max(32),
    keyCode: z.number().int().min(0).max(255), modifiers, repeat: z.boolean().optional(),
  }).strict(),
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(100_000) }).strict(),
]);
export type BrowserViewInput = z.infer<typeof browserViewInputSchema>;

const address = z.string().trim().min(1).max(8192);
export const browserViewCommandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('go'), address }).strict(),
  z.object({ kind: z.enum(['back', 'forward', 'reload', 'stop']) }).strict(),
  z.object({ kind: z.literal('new-tab'), address: address.optional() }).strict(),
  z.object({ kind: z.enum(['select-tab', 'close-tab']), tabId: id }).strict(),
  z.object({ kind: z.literal('sign-in'), box: id, username: z.string().max(500), password: z.string().max(2000) }).strict(),
  z.object({ kind: z.literal('answer'), dialog: id, accept: z.boolean(), text: z.string().max(2000).optional() }).strict(),
  /** Give the page the files it asked for, or none. */
  z.object({ kind: z.literal('choose-files'), chooser: id, batch: z.uuid().nullable() }).strict(),
  /** They let go of files over the page. Said at once, since what's there can be gone when the files have arrived. */
  z.object({ kind: z.literal('hold-drop'), batch: z.uuid(), ...pointSchema.shape }).strict(),
  z.object({ kind: z.literal('drop-files'), batch: z.uuid() }).strict(),
  z.object({ kind: z.literal('cancel-download'), id }).strict(),
  /** `request`: what the agent had asked for when they pressed it, if anything. */
  z.object({ kind: z.literal('hand-back'), tabId: id, request: id.nullable() }).strict(),
  z.object({ kind: z.literal('dismiss-request'), request: id }).strict(),
  z.object({ kind: z.enum(['take-over', 'clear-history', 'clear-downloads']) }).strict(),
]);
export type BrowserViewCommand = z.infer<typeof browserViewCommandSchema>;

/** The agent whose browser to open, or a browser by name. Neither means the person's own. */
export const browserViewTargetSchema = z.object({
  workspaceId: id.optional(),
  profile: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
}).strict();
export type BrowserViewTarget = z.infer<typeof browserViewTargetSchema>;

export const browserViewStreamSchema = browserViewTargetSchema.extend({
  size: browserViewSizeSchema,
  /** The viewer's keyboard is a Mac's, so its shortcuts use Command. */
  mac: z.boolean(),
  /** `none`: this device can't play it. */
  sound: z.enum(['on', 'muted', 'none']),
  /** It's on another device, and can play video. */
  video: z.boolean().optional(),
  /** The chat this is beside. It opens on that chat's tab, and goes along when the chat goes on in another. */
  chat: id.optional(),
}).strict();

const viewer = z.object({ viewerId: id }).strict();
/** The page a chat's agent is on, small, for a corner of the chat. */
export interface BrowserPeek { url: string; title: string; /** JPEG, base64. */ data: string }
export const browserPeekSchema = z.object({ chat: id, /** For a window of its own, which they can make as big as they like. */ large: z.boolean().optional() }).strict();
export type BrowserPeekInput = z.infer<typeof browserPeekSchema>;
export const browserViewerSchema = viewer;
export const browserViewerAckSchema = viewer.extend({ frameId: z.number().int().positive(), /** The video doesn't play here after all. */ failed: z.boolean().optional() }).strict();
export const browserViewerResizeSchema = viewer.extend({ size: browserViewSizeSchema }).strict();
export const browserViewerInputSchema = viewer.extend({ tabId: id, events: z.array(browserViewInputSchema).min(1).max(200) }).strict();
export const browserViewerTabSchema = viewer.extend({ tabId: id }).strict();
const from = z.number().min(0).max(20_000);
const across = z.number().positive().max(20_000);
/** `area`: the part that isn't sharp yet, in the page's CSS pixels. All of it when left out. */
export const browserViewerCaptureSchema = viewer.extend({ tabId: id, area: z.object({ left: from, top: from, width: across, height: across }).strict().optional() }).strict();
export const browserViewerDescribeSchema = viewer.extend({ tabId: id, index: z.number().int().min(0).max(100_000) }).strict();
export const browserViewerFindSchema = viewer.extend({ tabId: id, words: z.string().max(500), step: z.enum(['here', 'next', 'previous']) }).strict();
export const browserViewerCopySchema = viewer.extend({ tabId: id, cut: z.boolean().optional() }).strict();
export const browserViewerListSchema = viewer.extend({ at: pointSchema }).strict();
export const browserViewerChooseSchema = viewer.extend({ list: id, index: z.number().int().min(0).max(100_000) }).strict();
export const browserViewerMuteSchema = viewer.extend({ muted: z.boolean() }).strict();
/** A piece of a file for the page. Together they make a batch, which a command then gives to the page. */
export const browserViewerUploadSchema = viewer.extend({
  batch: z.uuid(), index: z.number().int().min(0).max(99), name: z.string().min(1).max(1024),
  offset: z.number().int().min(0).max(MAX_UPLOAD_BYTES), data: z.base64().max(Math.ceil(UPLOAD_PIECE_BYTES / 3) * 4),
}).strict();
export const browserViewerCommandSchema = viewer.extend({ command: browserViewCommandSchema }).strict();
export const browserViewHistorySchema = browserViewTargetSchema.extend({
  query: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();
export const browserViewRequestSchema = z.object({ eventId: id }).strict();
export const browserLocalPortSchema = z.object({ port: z.number().int().min(1).max(65_535) }).strict();

export const MAX_PROFILE_NAME = 40;
const profileName = z.string().trim().min(1).max(MAX_PROFILE_NAME);
export const browserProfileCreateSchema = z.object({ name: profileName }).strict();
export const browserProfileRenameSchema = z.object({ id, name: profileName }).strict();
export const browserImportSchema = browserViewTargetSchema.extend({
  source: z.string().min(1).max(4096),
  /** Only this site, by an address of it. */
  site: z.string().min(1).max(253).optional(),
}).strict();
export const browserProfileDeleteSchema = z.object({ id }).strict();
