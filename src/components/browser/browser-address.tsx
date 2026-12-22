'use client';

import { useId, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Clock, Globe, LockKeyhole, Search } from 'lucide-react';
import { ActionPrimitive } from '@/components/ui/button';
import type { BrowserViewTarget } from '@/lib/browser/viewer-contract';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';

export const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

function parts(url: string): { host: string; rest: string; secure: boolean } {
  try {
    const { protocol, host, pathname, search, hash } = new URL(url);
    let rest = pathname + search + hash;
    try { rest = decodeURI(rest); } catch { /* shown as it is */ }
    // A page saved on this computer goes by its name.
    if (protocol === 'file:') return { host: decodeURI(pathname).split('/').at(-1)!, rest: '', secure: false };
    return { host: host.replace(/^www\./, ''), rest: rest === '/' ? '' : rest, secure: protocol === 'https:' };
  } catch { return { host: url, rest: '', secure: false }; }
}

interface AddressProps {
  url: string;
  target: BrowserViewTarget;
  touch?: boolean;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  onGo: (address: string) => void;
  /** Where the suggestions go, on a phone. Otherwise they open under the field. */
  inline?: boolean;
}

/** Where the page is, and a field for somewhere else once it's clicked. */
export function BrowserAddress(props: AddressProps) {
  const { url, touch, editing, onEditing } = props;
  if (editing) return <AddressField {...props} />;
  const { host, rest, secure } = parts(url);
  return (
    <ActionPrimitive className={cn('ri-browser-address', touch && 'ri-browser-address--touch')} aria-label={url ? `Address: ${shortUrl(url)}` : 'Search or enter an address'} onClick={() => onEditing(true)}>
      {url ? (secure ? <LockKeyhole aria-hidden /> : <Globe aria-hidden />) : <Search aria-hidden />}
      {url ? <span className="truncate leading-normal">{host}<span className="text-muted-foreground">{touch ? '' : rest}</span></span>
        : <span className="truncate text-muted-foreground">Search or enter an address</span>}
    </ActionPrimitive>
  );
}

function AddressField({ url, target, touch, onEditing, onGo, inline }: AddressProps) {
  const [text, setText] = useState(url);
  const [picked, setPicked] = useState(0);
  const list = useId();
  // What's already there isn't a search. Opening the field shows where they've been.
  const query = text === url ? '' : text.trim();
  const { data } = useQuery(trpc.browserView.history.queryOptions({ ...target, query, limit: inline ? 20 : 7 }, { placeholderData: keepPreviousData, staleTime: 0 }));
  // A new tab lists them on its own page.
  const pages = !url && !query && !inline ? [] : (data ?? []).filter(page => page.url !== url);
  const rows = [
    ...(query ? [{ key: 'typed', address: query, title: query, detail: looksLikeAddress(query) ? 'Open' : 'Search Google', icon: looksLikeAddress(query) ? Globe : Search }] : []),
    ...pages.map(page => ({ key: page.url, address: page.url, title: page.title || shortUrl(page.url), detail: page.title ? shortUrl(page.url) : '', icon: Clock })),
  ];
  // Enter on what's there loads it again, which only a web address can be asked to do from here.
  const go = (address: string) => { onEditing(false); if (address.trim() && !(address === url && /^file:/i.test(url))) onGo(address); };
  const at = Math.min(picked, rows.length - 1);
  return (
    <div className={cn('relative flex w-full min-w-0 justify-center', inline && 'h-full flex-col justify-start gap-2')}
      onBlur={event => { if (!inline && !event.currentTarget.contains(event.relatedTarget)) onEditing(false); }}>
      <div className={cn('ri-browser-address ri-browser-address--editing', touch && 'ri-browser-address--touch', inline && 'max-w-none')}>
        <input
          autoFocus
          onFocus={event => event.currentTarget.select()}
          role="combobox" aria-label="Search or enter an address" aria-expanded={rows.length > 0} aria-controls={list} aria-activedescendant={rows[at] ? `${list}-${at}` : undefined}
          placeholder="Search or enter an address" value={text} inputMode="url" enterKeyHint="go" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onChange={event => { setText(event.target.value); setPicked(0); }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') { event.preventDefault(); onEditing(false); }
            else if (event.key === 'Enter') { event.preventDefault(); go(query || picked ? rows[at]?.address ?? text : text); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (rows.length) setPicked((at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
            }
          }}
        />
      </div>
      {rows.length > 0 && (
        <div id={list} role="listbox" aria-label="Suggestions" className={inline ? 'min-h-0 flex-1 overflow-y-auto' : 'ri-overlay ri-overlay-inset--xs absolute top-[calc(100%+6px)] z-30 w-full min-w-64 max-w-[520px]'}>
          {rows.map(({ key, address, title, detail, icon: Icon }, index) => (
            <ActionPrimitive key={key} id={`${list}-${index}`} role="option" aria-selected={index === at} tabIndex={-1} className={cn('ri-browser-suggestion', touch && 'ri-browser-suggestion--touch')}
              onPointerMove={() => setPicked(index)} onPointerDown={event => event.preventDefault()} onClick={() => go(address)}>
              <Icon size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{title}{detail && <span className="text-muted-foreground"> {detail}</span>}</span>
            </ActionPrimitive>
          ))}
        </div>
      )}
    </div>
  );
}

/** Only for the hint beside what's typed. The Home decides (`browserAddress`). */
const looksLikeAddress = (text: string) => !/\s/.test(text) && (/^https?:\/\//i.test(text) || /^(localhost|[^/?#]+\.[^/?#.]{2,}|\d+(\.\d+){3})(:\d+)?([/?#]|$)/i.test(text));
