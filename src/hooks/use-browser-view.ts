'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiErrorText } from '@/lib/api/client';
import { canWait, queueInput } from '@/components/browser/page-input';
import { SoundPlayer } from '@/components/browser/sound-player';
import { canPlayVideo } from '@/components/browser/video-player';
import { isMacPlatform } from '@/constants/commands';
import type {
  BrowserViewArea, BrowserViewCapture, BrowserViewCommand, BrowserViewEvent, BrowserViewFrame, BrowserViewInput, BrowserViewList, BrowserViewPoint, BrowserViewPointer, BrowserViewSize, BrowserViewVideo,
  BrowserViewSpot, BrowserViewState, BrowserViewTarget,
} from '@/lib/browser/viewer-contract';
import { MAX_UPLOAD_BYTES, UPLOAD_PIECE_BYTES } from '@/lib/browser/viewer-contract';
import type { FindStep, FoundWords } from '@/lib/browser/page-find';
import type { ItemDetails, PageItems } from '@/lib/browser/page-items';
import { browserTRPCClient } from '@/lib/trpc/client';
import { useClientLocation } from './use-client-location';

/** `closed`: the browser was closed, and only the person starts it again. */
export type BrowserConnection = 'connecting' | 'live' | 'lost' | 'closed';

/** Per device: a phone in a meeting and a laptop with headphones want different things. */
const MUTED_KEY = 'ri:browser-muted';
const readMuted = () => { try { return localStorage.getItem(MUTED_KEY) === 'true'; } catch { return false; } };
const RECONNECT_MS = 15_000;
const RETRY_MS = [500, 1_000, 2_000, 5_000];

/** What every browser can do, whether it's a picture from the Home or real pages in the desktop app's window. */
export interface BrowserHandle {
  connection: BrowserConnection;
  state: BrowserViewState | null;
  error: string | null;
  /** Run a toolbar command. False when an agent has the page. */
  run: (command: BrowserViewCommand) => Promise<boolean>;
  /** This device plays what the page plays, unless they'd rather it didn't. */
  muted: boolean;
  mute: (muted: boolean) => void;
  open: () => void;
  /** What's on the page in front to point at, and what one of those is. */
  items: () => Promise<PageItems | null>;
  describe: (index: number) => Promise<ItemDetails | null>;
}

export interface BrowserViewHandle extends BrowserHandle {
  /** Send input to the page in front. */
  send: (...events: BrowserViewInput[]) => void;
  /** At the screen's own resolution: all of the page, or a part of it. */
  capture: (area?: BrowserViewArea) => Promise<BrowserViewCapture | null>;
  /** Where things are on the page, without a picture of it. */
  spots: () => Promise<BrowserViewSpot[] | null>;
  /** Mark words on the page. None takes the marks away. Null when there's no page to look on now. */
  find: (words: string, step: FindStep) => Promise<FoundWords | null>;
  copy: (cut?: boolean) => Promise<string>;
  list: (at: BrowserViewPoint) => Promise<BrowserViewList | null>;
  choose: (list: string, index: number) => void;
  /** Send files to the Home for the page, as a batch a command then gives it. */
  upload: (batch: string, files: File[], progress: (done: number) => void, signal: AbortSignal) => Promise<void>;
}

interface Options {
  target: BrowserViewTarget;
  /** The chat it's beside, whose tab it follows. */
  chat?: string;
  /** The space for the page. Null until it's measured, and nothing connects before that. */
  size: BrowserViewSize | null;
  /** Rejects when it can't be shown, which only video can do. */
  onFrame: (frame: BrowserViewFrame | BrowserViewVideo) => Promise<void>;
  /** An agent went somewhere on the page. */
  onPointer?: (pointer: BrowserViewPointer) => void;
  /** The person clicked or typed while an agent had the page. */
  onRefused: () => void;
  onError: (message: string) => void;
}

/** A screen on a browser: what it shows, in order, and what the person does to it. */
export function useBrowserView({ target, chat, size, onFrame, onPointer, onRefused, onError }: Options): BrowserViewHandle {
  const [connection, setConnection] = useState<BrowserConnection>('connecting');
  const [state, setState] = useState<BrowserViewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const viewer = useRef<string | null>(null);
  const tab = useRef<string | null>(null);
  const queue = useRef<BrowserViewInput[]>([]);
  const frame = useRef<number | null>(null);
  const player = useRef<SoundPlayer | null>(null);
  const [muted, setMuted] = useState(readMuted);
  const latest = useRef({ size, muted, onFrame, onPointer, onRefused, onError });
  useEffect(() => { latest.current = { size, muted, onFrame, onPointer, onRefused, onError }; });

  const { workspaceId, profile } = target;
  const measured = size !== null;
  // On the Home's own computer whole pictures travel at once, and making video of them would only take time.
  const isAway = useClientLocation().kind === 'remote';
  useEffect(() => {
    if (!measured) return;
    let subscription: { unsubscribe: () => void } | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let failures = 0;
    let current = 0;

    const stop = () => {
      current++;
      viewer.current = null;
      queue.current = [];
      subscription?.unsubscribe();
      subscription = null;
      player.current?.stop();
      player.current = null;
      if (retry) clearTimeout(retry);
      retry = null;
    };
    const lost = (cause: unknown) => {
      stop();
      // The connection ends a few seconds after they look away. It's back as soon as they are.
      if (document.visibilityState === 'hidden') return setConnection('connecting');
      setError(apiErrorText(cause));
      setConnection(was => (was === 'connecting' && failures === 0 ? 'connecting' : 'lost'));
      retry = setTimeout(() => void start(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
    };
    const start = async () => {
      stop();
      const mine = current;
      const live = () => mine === current;
      const { size, muted } = latest.current;
      const video = isAway && await canPlayVideo();
      if (!live()) return;
      subscription = browserTRPCClient.browserView.stream.subscribe({ workspaceId, profile, chat, size: size!, mac: isMacPlatform(), sound: !SoundPlayer.supported() ? 'none' : muted ? 'muted' : 'on', video }, {
        onData(event: BrowserViewEvent) {
          if (!live()) return;
          if (event.type === 'state') {
            if (viewer.current !== event.viewerId) { viewer.current = event.viewerId; failures = 0; }
            tab.current = event.state.activeTabId;
            setState(event.state);
            setConnection('live');
            setError(null);
          } else if (event.type === 'frame' || event.type === 'video') {
            const { id } = event.frame;
            const told = (failed: boolean) => { if (live() && viewer.current) void browserTRPCClient.browserView.ack.mutate({ viewerId: viewer.current, frameId: id, failed }).catch(() => {}); };
            void latest.current.onFrame(event.frame).then(() => told(false), () => told(event.type === 'video'));
          } else if (event.type === 'pointer') latest.current.onPointer?.(event.pointer);
          else if (event.type === 'sound') {
            if (!latest.current.muted) (player.current ??= new SoundPlayer()).play(event.sound);
          } else { closed = true; stop(); setState(null); setConnection('closed'); }
        },
        onError(cause: unknown) { if (live()) lost(cause); },
        onComplete() { if (live()) lost(new Error('The connection to the browser ended.')); },
      });
    };
    const seen = () => { if (document.visibilityState !== 'hidden' && !subscription && !closed) void start(); };
    setConnection('connecting');
    void start();
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      stop();
    };
  }, [workspaceId, profile, chat, measured, attempt, isAway]);

  const { width, height, scale } = size ?? {};
  useEffect(() => {
    if (!width || !height || !scale) return;
    // A panel being dragged goes through many sizes, and a page lays itself out for each.
    const timer = setTimeout(() => {
      if (viewer.current) void browserTRPCClient.browserView.resize.mutate({ viewerId: viewer.current, size: { width, height, scale } }).catch(() => {});
    }, 120);
    return () => clearTimeout(timer);
  }, [width, height, scale]);

  const flush = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const events = queue.current.splice(0);
    if (!events.length || !viewer.current || !tab.current) return;
    void browserTRPCClient.browserView.input.mutate({ viewerId: viewer.current, tabId: tab.current, events })
      .then(({ accepted }) => { if (!accepted) latest.current.onRefused(); }, () => { /* the connection says so itself */ });
  }, []);

  const send = useCallback((...events: BrowserViewInput[]) => {
    for (const event of events) queueInput(queue.current, event);
    if (!events.every(canWait)) flush();
    else frame.current ??= requestAnimationFrame(flush);
  }, [flush]);

  const run = useCallback(async (command: BrowserViewCommand) => {
    if (!viewer.current) return false;
    flush();
    try {
      const { accepted } = await browserTRPCClient.browserView.command.mutate({ viewerId: viewer.current, command });
      if (!accepted) latest.current.onRefused();
      return accepted;
    } catch (cause) {
      latest.current.onError(apiErrorText(cause));
      return false;
    }
  }, [flush]);

  const capture = useCallback(async (area?: BrowserViewArea) => {
    if (!viewer.current || !tab.current) return null;
    return browserTRPCClient.browserView.capture.query({ viewerId: viewer.current, tabId: tab.current, area }).catch(() => null);
  }, []);

  const spots = useCallback(async () => {
    if (!viewer.current || !tab.current) return null;
    return browserTRPCClient.browserView.spots.query({ viewerId: viewer.current, tabId: tab.current }).catch(() => null);
  }, []);

  const items = useCallback(async () => {
    if (!viewer.current || !tab.current) return null;
    return browserTRPCClient.browserView.items.query({ viewerId: viewer.current, tabId: tab.current }).catch(() => null);
  }, []);

  const describe = useCallback(async (index: number) => {
    if (!viewer.current || !tab.current) return null;
    return browserTRPCClient.browserView.describe.query({ viewerId: viewer.current, tabId: tab.current, index }).catch(() => null);
  }, []);

  const find = useCallback(async (words: string, step: FindStep) => {
    if (!viewer.current || !tab.current) return null;
    return browserTRPCClient.browserView.find.mutate({ viewerId: viewer.current, tabId: tab.current, words, step }).catch(() => null);
  }, []);

  const copy = useCallback(async (cut = false) => {
    if (!viewer.current || !tab.current) return '';
    return browserTRPCClient.browserView.copy.mutate({ viewerId: viewer.current, tabId: tab.current, cut }).then(({ text }) => text, () => '');
  }, []);

  const list = useCallback(async (at: BrowserViewPoint) => {
    if (!viewer.current) return null;
    return browserTRPCClient.browserView.list.mutate({ viewerId: viewer.current, at }).catch(() => null);
  }, []);

  const choose = useCallback((list: string, index: number) => {
    if (!viewer.current) return;
    void browserTRPCClient.browserView.choose.mutate({ viewerId: viewer.current, list, index })
      .then(({ accepted }) => { if (!accepted) latest.current.onRefused(); }, () => {});
  }, []);

  const upload = useCallback(async (batch: string, files: File[], progress: (done: number) => void, signal: AbortSignal) => {
    const big = files.find(file => file.size > MAX_UPLOAD_BYTES);
    if (big) throw new Error(`${big.name} is larger than 2 GB.`);
    const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
    let sent = 0;
    for (const [index, file] of files.entries()) {
      let offset = 0;
      do {
        const piece = file.slice(offset, offset + UPLOAD_PIECE_BYTES);
        const data = await base64(piece);
        for (let tries = 1; ; tries++) {
          signal.throwIfAborted();
          // Picking a file can take someone away from Ri long enough to lose the connection. It comes back.
          for (const until = Date.now() + RECONNECT_MS; !viewer.current && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100));
          if (!viewer.current) throw new Error('The browser is out of reach. Try again in a moment.');
          try { await browserTRPCClient.browserView.upload.mutate({ viewerId: viewer.current, batch, index, name: file.name.slice(0, 1024) || 'file', offset, data }); break; }
          catch (cause) { if (tries === 3) throw cause; await new Promise(resolve => setTimeout(resolve, 500)); }
        }
        offset += piece.size;
        sent += piece.size;
        progress(sent / total);
      } while (offset < file.size);
    }
    signal.throwIfAborted();
  }, []);

  const mute = useCallback((muted: boolean) => {
    setMuted(muted);
    latest.current.muted = muted;
    try { localStorage.setItem(MUTED_KEY, String(muted)); } catch { /* only for this visit then */ }
    if (muted) { player.current?.stop(); player.current = null; }
    if (viewer.current) void browserTRPCClient.browserView.mute.mutate({ viewerId: viewer.current, muted }).catch(() => {});
  }, []);

  const open = useCallback(() => setAttempt(count => count + 1), []);

  return useMemo(() => ({ connection, state, error, send, run, capture, spots, items, describe, find, copy, list, choose, muted, mute, upload, open }),
    [connection, state, error, send, run, capture, spots, items, describe, find, copy, list, choose, muted, mute, upload, open]);
}

function base64(piece: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsDataURL(piece);
  });
}
