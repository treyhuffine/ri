'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/system/button';
import type { NativeBrowserHandle } from '@/hooks/use-native-browser';
import type { DesktopBrowserAsk } from '@/lib/client/desktop-browser';
import { BrowserPicker } from './browser-picker';
import type { Picking } from './browser-page';
import { useCover } from './native-cover';
import { PageBox, PasswordBox } from './page-box';
import type { PageRecording } from './page-recording';
import { RECORDING_WIDTH } from '@/lib/browser/page-recorder';

/** How long the page waits for its picture before it steps aside without one. */
const PICTURE_MS = 450;
/** Between two pictures of a recording. Each is asked of the app. */
const RECORDING_MS = 80;

/**
 * Where a real page goes in the desktop app's window. This only keeps the
 * space and says where it is. The page itself is drawn above it by the app,
 * so whatever Ri needs to show here first asks the page to step aside.
 */
export function NativePage({ view, hidden, picking, recording, children }: {
  view: NativeBrowserHandle;
  /** Something of Ri's is here in place of a page: a new tab, or why one didn't open. */
  hidden: boolean;
  picking: Picking | null;
  recording: PageRecording | null;
  children?: ReactNode;
}) {
  const { act, ask } = view;
  const id = useId();
  const space = useRef<HTMLDivElement>(null);
  const sent = useRef('');
  const [picture, setPicture] = useState<{ image: HTMLImageElement; page: { width: number; height: number } } | null>(null);
  /** The page has stepped aside. It waits for its picture, so a menu never opens over an empty space. */
  const [aside, setAside] = useState(false);
  const below = useRef(0);

  const place = useCallback(() => {
    const element = space.current;
    const box = element?.getBoundingClientRect();
    const rect = box && box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: Math.max(0, box.height - below.current) } : null;
    const engaged = !!element?.closest('.ri-browser')?.contains(document.activeElement) && document.activeElement !== document.body;
    const next = { type: 'place' as const, view: id, rect, covered: hidden || aside, engaged };
    const key = JSON.stringify(next);
    if (key === sent.current) return;
    sent.current = key;
    void act(next).catch(() => { sent.current = ''; });
  }, [act, id, hidden, aside]);
  const cover = useCover(space, place);
  const covered = !hidden && (cover.covered || !!ask || !!picking);
  // Whenever it's true with nothing over the page, not only as that changes: a wait can still end in the moment before its cleanup runs.
  if (!covered && aside) setAside(false);
  useEffect(() => { below.current = cover.below; place(); }, [cover.below, place]);

  useEffect(() => {
    if (!covered) return;
    let over = false;
    const timer = setTimeout(() => { if (!over) setAside(true); }, PICTURE_MS);
    void act({ type: 'picture' }).then(async taken => {
      if (over) return;
      if (typeof taken === 'string') {
        const image = new Image();
        image.src = taken;
        await image.decode().catch(() => {});
        if (over) return;
        const width = space.current?.clientWidth ?? 0;
        setPicture(image.naturalWidth && width ? { image, page: { width, height: (image.naturalHeight / image.naturalWidth) * width } } : null);
        // Two frames: one to put it in, one to have it on the screen.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      if (!over) setAside(true);
    }, () => { if (!over) setAside(true); });
    return () => { over = true; clearTimeout(timer); };
  }, [covered, act]);

  useEffect(() => {
    if (!recording) return;
    let over = false;
    const stop = window.riDesktop!.browser!.onEvent(event => { if (event.type === 'pointer') recording.point(event.x, event.y, event.click, 'person'); });
    void act({ type: 'follow-pointer', on: true });
    void (async () => {
      while (!over) {
        const next = new Promise(resolve => setTimeout(resolve, RECORDING_MS));
        // Nothing while something of Ri's is over the page, and then it's as it was.
        const taken = await act({ type: 'picture', width: RECORDING_WIDTH }).catch(() => null);
        if (typeof taken === 'string' && !over) {
          const image = new Image();
          image.src = taken;
          if (await image.decode().then(() => !over, () => false)) recording.show(image, image.naturalWidth, image.naturalHeight, space.current?.clientWidth || image.naturalWidth);
        }
        await next;
      }
    })();
    return () => { over = true; stop(); void act({ type: 'follow-pointer', on: false }); };
  }, [recording, act]);

  // The keyboard moving in or out of the bar decides whose shortcuts apply.
  useEffect(() => {
    const later = () => { requestAnimationFrame(place); };
    document.addEventListener('focusin', later);
    document.addEventListener('focusout', later);
    return () => { document.removeEventListener('focusin', later); document.removeEventListener('focusout', later); };
  }, [place]);
  useEffect(() => () => { sent.current = ''; void act({ type: 'place', view: id, rect: null, covered: false, engaged: false }).catch(() => {}); }, [act, id]);

  const front = view.state?.tabs.find(tab => tab.id === view.state?.activeTabId);
  return (
    <div ref={space} className="ri-browser-page" data-native-page>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {picture && !hidden && <img src={picture.image.src} alt="" className="absolute inset-x-0 top-0 w-full" />}
      {children}
      {picking && aside && <PickHere key={front?.id} view={view} picture={picture} picking={picking} url={front?.url ?? ''} title={front?.title ?? ''} />}
      {ask && <PageAsk key={ask.id} ask={ask} onAnswer={(allow, sign) => void act({ type: 'answer', ask: ask.id, allow, ...sign })} />}
    </div>
  );
}

/** Pointing at the still picture that's in the page's place. */
function PickHere({ view, picture, ...picking }: { view: NativeBrowserHandle; picture: { image: HTMLImageElement; page: { width: number; height: number } } | null; picking: Picking; url: string; title: string }) {
  const page = picture?.page ?? { width: 1, height: 1 };
  return (
    <BrowserPicker view={view} url={picking.url} title={picking.title} page={{ width: page.width / view.zoom, height: page.height / view.zoom }} scale={view.zoom} left={0} {...picking.picking}
      still={() => Promise.resolve(picture && { source: picture.image, width: picture.image.naturalWidth, height: picture.image.naturalHeight })} />
  );
}

/** Something the page wants from this computer or from them. It waits for an answer. */
function PageAsk({ ask, onAnswer }: { ask: DesktopBrowserAsk; onAnswer: (allow: boolean, sign?: { username: string; password: string }) => void }) {
  const site = ask.site || 'This page';
  if (ask.kind === 'password') return <PasswordBox site={site} realm={ask.realm} onSignIn={as => onAnswer(true, as)} onCancel={() => onAnswer(false)} />;
  const [title, detail, yes, no] = ask.kind === 'app'
    ? [`Open ${ask.app}?`, `${site} wants to open it on this computer.`, `Open ${ask.app}`, 'Cancel']
    : ask.wants === 'clipboard'
      ? [`${site} wants to read what you copied`, 'It can then paste for you. You can stop it later under More.', 'Allow', 'Don\'t allow']
      : [`${site} wants to use your ${ask.wants}`, 'You can stop it later under More.', 'Allow', 'Don\'t allow'];
  return (
    <PageBox label={title} onAccept={() => onAnswer(true)} onCancel={() => onAnswer(false)}
      actions={<><Button type="button" size="md" onClick={() => onAnswer(false)}>{no}</Button><Button type="submit" size="md" variant="primary" autoFocus>{yes}</Button></>}>
      <p className="text-sm font-medium">{title}</p>
      <p className="text-sm text-muted-foreground">{detail}</p>
    </PageBox>
  );
}
