/**
 * Tabs whose site hasn't answered yet.
 *
 * Playwright connects only once every tab has shown its first page. So one
 * site that never answers, such as one behind a VPN that's off, would keep a
 * person out of all of their tabs. A tab still waiting is given an empty page
 * at its own address, which keeps its place and its history, and asks its site
 * again once the connection is made.
 */
import WebSocket from 'ws';

/** Most sites have answered by now. One that hasn't only has to be asked again. */
const WAIT_MS = 2_000;
const ANSWER_MS = 1_000;
const LOOK_MS = 250;

interface Devtools {
  send: (method: string, params?: object, sessionId?: string) => Promise<Answer>;
  /** `''` is the browser itself. */
  on: (sessionId: string, listener: (method: string, params: Answer) => void) => void;
  close: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- DevTools answers with whatever the command does.
type Answer = any;

/** DevTools without Playwright, which can't connect while a tab waits. */
export async function openDevtools(endpoint: string): Promise<Devtools> {
  const socket = new WebSocket(endpoint, { handshakeTimeout: ANSWER_MS });
  const waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>();
  const listeners = new Map<string, (method: string, params: Answer) => void>();
  let last = 0;
  const lost = () => {
    for (const { reject } of waiting.values()) reject(new Error('The browser went away'));
    waiting.clear();
  };
  socket.on('message', (data) => {
    const { id, result, error, method, params, sessionId } = JSON.parse(String(data));
    if (id === undefined) return listeners.get(sessionId ?? '')?.(method, params);
    const asked = waiting.get(id);
    waiting.delete(id);
    if (error) asked?.reject(new Error(error.message));
    else asked?.resolve(result);
  });
  socket.on('close', lost);
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.on('error', reject);
  });
  return {
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => { if (error) reject(error); });
    }),
    on: (sessionId, listener) => { listeners.set(sessionId, listener); },
    close: () => socket.close(),
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer in time')), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Get every waiting tab out of the way. A browser that just started may still be
 * bringing tabs back, so this goes on until what it returns is called: once
 * connected, when they load their sites after all.
 */
export async function holdWaitingTabs(endpoint: string, justStarted: boolean): Promise<() => void> {
  const browser = await openDevtools(endpoint).catch(() => null);
  if (!browser) return () => {};
  const tabs = new Map<string, Promise<(() => void) | null>>();
  let connected = false;
  const hold = ({ targetId, type }: { targetId: string; type: string }) => {
    if (type === 'page' && !tabs.has(targetId)) tabs.set(targetId, holdIfWaiting(browser, targetId, justStarted, () => connected).catch(() => null));
  };
  browser.on('', (method, params) => { if (method === 'Target.targetCreated') hold(params.targetInfo); });
  await within(browser.send('Target.setDiscoverTargets', { discover: true }), ANSWER_MS).catch(() => {});
  await Promise.all(tabs.values());
  return () => {
    connected = true;
    void Promise.all(tabs.values()).then((held) => {
      for (const askAgain of held) askAgain?.();
      browser.close();
    });
  };
}

async function holdIfWaiting(browser: Devtools, targetId: string, justStarted: boolean, isOver: () => boolean): Promise<(() => void) | null> {
  const { sessionId } = await within(browser.send('Target.attachToTarget', { targetId, flatten: true }), ANSWER_MS);
  const send = (method: string, params?: object) => browser.send(method, params, sessionId);
  // Until its first page is there, a tab either has no address of its own or says nothing at all.
  const look = () => within(send('Page.getFrameTree'), LOOK_MS).then(
    ({ frameTree }) => (['', ':'].includes(frameTree.frame.url) ? 'waiting' : 'there'),
    () => 'silent',
  );
  // On Linux, tabs behind the front one don't begin to load until something wants them.
  if (justStarted) void send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  for (const until = Date.now() + WAIT_MS; !isOver(); await pause(50)) {
    const tab = await look();
    if (tab === 'there') return null;
    if (Date.now() < until) continue;
    // A busy page is silent too, and in a browser that was already open it may hold something of theirs.
    if (isOver() || (tab === 'silent' && !justStarted)) return null;
    const { targetInfo } = await within(send('Target.getTargetInfo', { targetId }), ANSWER_MS);
    const { currentIndex, entries } = await within(send('Page.getNavigationHistory'), ANSWER_MS);
    browser.on(sessionId, (method, params) => {
      if (method !== 'Fetch.requestPaused') return;
      void send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }, { name: 'cache-control', value: 'no-store' }] }).catch(() => {});
    });
    // A site's own worker would answer first.
    void send('Network.enable').catch(() => {});
    void send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
    await within(send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] }), ANSWER_MS);
    // A tab a page just opened has nothing in its history to load again.
    const known = entries[currentIndex]?.url === targetInfo.url;
    await within(known ? send('Page.reload') : send('Page.navigate', { url: targetInfo.url }), ANSWER_MS).catch(() => {});
    for (const answered = Date.now() + ANSWER_MS; await look() !== 'there' && Date.now() < answered;) await pause(20);
    await within(send('Fetch.disable'), ANSWER_MS);
    return () => {
      void send('Network.setBypassServiceWorker', { bypass: false }).catch(() => {});
      void send('Page.reload').catch(() => {});
    };
  }
  return null;
}
