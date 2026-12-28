'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import type { NativeBrowserHandle } from '@/hooks/use-native-browser';
import type { DesktopBrowserAsk } from '@/lib/client/desktop-browser';
import { useCover } from './native-cover';
import { PageBox } from './page-box';

/** How long the page waits for its picture before it steps aside without one. */
const PICTURE_MS = 450;

/**
 * Where a real page goes in the desktop app's window. This only keeps the
 * space and says where it is. The page itself is drawn above it by the app,
 * so whatever Ri needs to show here first asks the page to step aside.
 */
export function NativePage({ view, hidden, children }: {
  view: NativeBrowserHandle;
  /** Something of Ri's is here in place of a page: a new tab, or why one didn't open. */
  hidden: boolean;
  children?: ReactNode;
}) {
  const { act, ask } = view;
  const id = useId();
  const space = useRef<HTMLDivElement>(null);
  const sent = useRef('');
  const [picture, setPicture] = useState<string | null>(null);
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
  const covered = !hidden && (cover.covered || !!ask);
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
        setPicture(taken);
        // Two frames: one to put it in, one to have it on the screen.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      if (!over) setAside(true);
    }, () => { if (!over) setAside(true); });
    return () => { over = true; clearTimeout(timer); };
  }, [covered, act]);

  // The keyboard moving in or out of the bar decides whose shortcuts apply.
  useEffect(() => {
    const later = () => { requestAnimationFrame(place); };
    document.addEventListener('focusin', later);
    document.addEventListener('focusout', later);
    return () => { document.removeEventListener('focusin', later); document.removeEventListener('focusout', later); };
  }, [place]);
  useEffect(() => () => { sent.current = ''; void act({ type: 'place', view: id, rect: null, covered: false, engaged: false }).catch(() => {}); }, [act, id]);

  return (
    <div ref={space} className="ri-browser-page" data-native-page>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {picture && !hidden && <img src={picture} alt="" className="absolute inset-x-0 top-0 w-full" />}
      {children}
      {ask && <PageAsk key={ask.id} ask={ask} onAnswer={(allow, sign) => void act({ type: 'answer', ask: ask.id, allow, ...sign })} />}
    </div>
  );
}

/** Something the page wants from this computer or from them. It waits for an answer. */
function PageAsk({ ask, onAnswer }: { ask: DesktopBrowserAsk; onAnswer: (allow: boolean, sign?: { username: string; password: string }) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const site = ask.site || 'This page';
  if (ask.kind === 'password') {
    return (
      <PageBox label={`${site} wants a name and password`} onAccept={() => onAnswer(true, { username, password })} onCancel={() => onAnswer(false)}
        actions={<><Button type="button" size="md" onClick={() => onAnswer(false)}>Cancel</Button><Button type="submit" size="md" variant="primary">Sign in</Button></>}>
        <p className="text-sm font-medium">Sign in to {site}</p>
        {ask.realm && <p className="line-clamp-2 text-sm text-muted-foreground">{ask.realm}</p>}
        <Field autoFocus aria-label="Username" placeholder="Username" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} />
        <Field type="password" aria-label="Password" placeholder="Password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
      </PageBox>
    );
  }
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
