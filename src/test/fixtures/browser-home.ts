/** A throwaway Home whose browser is a real Chromium, for tests that drive the Browser view. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeAuthConfig } from '@/lib/auth/config-file';
import { APP_ROOT_ENV } from '@/lib/config/paths';
import type { BrowserCaller } from '@/lib/browser/control';
import { browserOf } from '@/lib/browser/profiles';
import { forgetSession } from '@/lib/browser/runtime';
import { closeBrowser } from '@/lib/browser/session';
import { acknowledgeBrowserFrame, sendBrowserInput, streamBrowserView } from '@/lib/browser/viewer-service';
import type { SoundPackets } from '@/lib/browser/sound';
import type { BrowserViewEvent, BrowserViewFrame, BrowserViewInput, BrowserViewPoint, BrowserViewSize, BrowserViewState, BrowserViewTarget } from '@/lib/browser/viewer-contract';

/** Done with these profiles' browsers. Closed after each test, or a file with thirty tests ends with thirty of them running. */
export async function closeBrowsers(profiles: Set<string>): Promise<void> {
  const names = [...new Set([...profiles].map(browserOf))];
  profiles.clear();
  await Promise.all(names.map(async name => { await closeBrowser(name).catch(() => {}); forgetSession(name); }));
}

export function startBrowserHome(chromium: string): { root: string; stop: (...profiles: string[]) => Promise<void> } {
  const previous = process.env[APP_ROOT_ENV];
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-browser-view-')));
  process.env[APP_ROOT_ENV] = root;
  writeAuthConfig({ browserEnabled: true, browserHeadlessDefault: true, browserIdleCloseMs: 0, browserChromiumPath: chromium });
  return {
    root,
    async stop(...profiles) {
      await closeBrowsers(new Set(profiles));
      if (previous === undefined) delete process.env[APP_ROOT_ENV]; else process.env[APP_ROOT_ENV] = previous;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** A chat calling, or a command. */
export const by = (chat: string | null): BrowserCaller => ({ chat, name: chat ?? 'A command' });

export const DESKTOP_SIZE: BrowserViewSize = { width: 900, height: 640, scale: 1 };

/** A screen showing the Browser view, without the pixels: what it was sent, and what it does. */
export class TestScreen {
  state: BrowserViewState | null = null;
  id = '';
  frames: BrowserViewFrame[] = [];
  sounds: SoundPackets[] = [];
  ended: 'closed' | 'left' | Error | null = null;
  acknowledge = true;
  private readonly abort = new AbortController();
  private readonly listeners = new Set<() => void>();
  readonly done: Promise<void>;

  constructor(target: BrowserViewTarget & { size?: BrowserViewSize; mac?: boolean; sound?: 'on' | 'muted' | 'none'; chat?: string } = {}, readonly key = 'screen') {
    const { size = DESKTOP_SIZE, mac = os.platform() === 'darwin', sound = 'none', ...rest } = target;
    this.done = this.read(streamBrowserView({ ...rest, size, mac, sound }, key, () => {}, this.abort.signal));
  }

  private async read(stream: AsyncGenerator<BrowserViewEvent>): Promise<void> {
    try {
      for await (const event of stream) {
        if (event.type === 'state') { this.state = event.state; this.id = event.viewerId; }
        else if (event.type === 'frame') { this.frames.push(event.frame); if (this.acknowledge) acknowledgeBrowserFrame(this.id, this.key, event.frame.id); }
        else if (event.type === 'sound') this.sounds.push(event.sound);
        else if (event.type === 'closed') this.ended = 'closed';
        for (const listener of this.listeners) listener();
      }
      this.ended ??= 'left';
    } catch (error) { this.ended = error as Error; }
    for (const listener of this.listeners) listener();
  }

  async until(what: string, check: (screen: this) => boolean, ms = 10_000): Promise<void> {
    if (check(this)) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timer); this.listeners.delete(listener); if (error) reject(error); else resolve(); };
      const listener = () => {
        if (check(this)) finish();
        else if (this.ended) finish(new Error(`The view ended (${String(this.ended)}) before ${what}`));
      };
      const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${what}. Last state: ${JSON.stringify(this.state)}`)), ms);
      this.listeners.add(listener);
    });
  }

  get tab() { return this.state?.tabs.find(tab => tab.id === this.state?.activeTabId); }

  send(...events: BrowserViewInput[]): boolean {
    return sendBrowserInput(this.id, this.key, this.state!.activeTabId!, events).accepted;
  }

  /** A point on the picture they have in front of them. */
  at(x: number, y: number, { tabId, width, height } = this.frames.at(-1)!): BrowserViewPoint {
    return { x, y, on: { tabId, width, height } };
  }

  /** Nobody clicks on a page before they see it. */
  async click(x: number, y: number, frame?: BrowserViewFrame): Promise<boolean> {
    if (!frame) await this.until('a picture of the page', view => view.frames.at(-1)?.tabId === view.state!.activeTabId);
    const at = { kind: 'mouse' as const, ...this.at(x, y, frame), modifiers: 0 };
    return this.send({ ...at, action: 'move' }, { ...at, action: 'down', button: 'left', clicks: 1 }, { ...at, action: 'up', button: 'left', clicks: 1 });
  }

  type(text: string): boolean {
    const others: Record<string, [string, number]> = { ' ': ['Space', 32], ',': ['Comma', 188], '.': ['Period', 190] };
    return [...text].map(key => {
      const [code, keyCode] = others[key] ?? (/\d/.test(key) ? [`Digit${key}`, key.charCodeAt(0)] : [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)]);
      return this.press(key, { code, keyCode });
    }).every(Boolean);
  }

  press(key: string, { code = key, keyCode = 0, modifiers = 0 } = {}): boolean {
    return this.send({ kind: 'key', action: 'down', key, code, keyCode, modifiers }, { kind: 'key', action: 'up', key, code, keyCode, modifiers });
  }

  async leave(): Promise<void> {
    this.abort.abort();
    await this.done;
  }
}
