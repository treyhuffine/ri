'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Button } from '@/components/system/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/system/menu';
import { Field } from '@/components/system/field';
import type { BrowserViewHandle } from '@/hooks/use-browser-view';
import type { BrowserViewDialog, BrowserViewFrame, BrowserViewList, BrowserViewSpot } from '@/lib/browser/viewer-contract';
import { cn } from '@/lib/utils';
import { fit } from './page-input';
import { PagePainter } from './page-painter';
import { usePageKeyboard } from './use-page-keyboard';
import { usePagePointer } from './use-page-pointer';

export interface BrowserPageHandle {
  draw: (frame: BrowserViewFrame) => Promise<void>;
  /** Give the page the keyboard, from a click or tap. */
  focus: () => void;
}

/** How old the places on a page may get while it keeps moving. */
const SPOTS_MS = 1_000;

/** The page itself: its picture, and everything the person does on it. */
export function BrowserPage({ view, space, zoom, touch, blank, onAddress, onTyping, children, ref }: {
  view: BrowserViewHandle;
  space: { width: number; height: number } | null;
  zoom: number;
  touch: boolean;
  /** A new tab shows its own start page over the picture. */
  blank: boolean;
  onAddress: () => void;
  onTyping: (typing: boolean) => void;
  children?: React.ReactNode;
  ref: Ref<BrowserPageHandle>;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const painter = useRef<PagePainter | null>(null);
  const spots = useRef<BrowserViewSpot[]>([]);
  const look = useRef<ReturnType<typeof setTimeout> | null>(null);
  const looking = useRef(false);
  const reread = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [page, setPage] = useState<{ tabId: string; width: number; height: number } | null>(null);
  const [list, setList] = useState<{ spot: BrowserViewSpot; choices: BrowserViewList } | null>(null);
  const { state, capture, spots: readSpots, send } = view;
  const { scale, left } = space && page ? fit(space, page, zoom) : { scale: 1, left: 0 };
  const watching = state?.control.state === 'agent' || state?.control.state === 'taking';

  /** Once the page settles, look again at full resolution, and at where things are on it. */
  const settle = useCallback(function settle() {
    // One at a time. It can wait for an agent, and what changes meanwhile is looked at after.
    if (looking.current) return;
    const at = painter.current?.settling.at ?? null;
    if (look.current) clearTimeout(look.current);
    look.current = at === null ? null : setTimeout(() => {
      look.current = null;
      looking.current = true;
      painter.current?.settling.taken();
      void capture().then(async (shot) => {
        if (!shot) return;
        if (reread.current) clearTimeout(reread.current);
        reread.current = null;
        spots.current = shot.spots;
        await painter.current?.sharpen(shot);
      }).catch(() => { /* the ordinary picture is still there */ }).finally(() => { looking.current = false; settle(); });
    }, Math.max(0, at - performance.now()));
  }, [capture]);
  /** A page that never stops, like one with a video, still has fields and dropdowns to use. */
  const keepSpots = useCallback(() => {
    if (painter.current?.settling.at == null) return;
    reread.current ??= setTimeout(() => {
      reread.current = null;
      void readSpots().then(found => { if (found) spots.current = found; });
    }, SPOTS_MS);
  }, [readSpots]);
  useEffect(() => () => { for (const timer of [look, reread]) { if (timer.current) clearTimeout(timer.current); timer.current = null; } }, []);

  const draw = useCallback(async (frame: BrowserViewFrame) => {
    if (!canvas.current) return;
    painter.current ??= new PagePainter(canvas.current);
    await painter.current.draw(frame);
    setPage(was => (was?.tabId === frame.tabId && was.width === frame.width && was.height === frame.height ? was : { tabId: frame.tabId, width: frame.width, height: frame.height }));
    settle();
    keepSpots();
  }, [settle, keepSpots]);
  useImperativeHandle(ref, () => ({ draw, focus: () => keys.current?.focus({ preventScroll: true }) }), [draw]);
  // Where things are belongs to the page they were read from.
  const tabId = state?.activeTabId;
  useEffect(() => { spots.current = []; }, [tabId]);

  const act = useCallback<typeof send>((...events) => {
    painter.current?.settling.acted();
    send(...events);
  }, [send]);
  const placeKeyboard = useCallback((at: { x: number; y: number } | null) => {
    const element = keys.current;
    if (!element) return;
    if (!at) return element.blur();
    // Beside what they tapped, so a phone keeps it in sight above the keyboard and an accent menu opens there.
    element.style.left = `${Math.max(0, at.x)}px`;
    element.style.top = `${Math.max(0, at.y - 11)}px`;
    element.focus({ preventScroll: true });
  }, []);
  const openList = (spot: BrowserViewSpot) => {
    const at = { x: Math.round(spot.x + spot.width / 2), y: Math.round(spot.y + spot.height / 2) };
    void view.list(at.x, at.y).then(choices => {
      if (choices?.options.length) setList({ spot, choices });
      // It moved, or an agent has the page. An ordinary click is what they meant, or gets them told.
      else if (!choices) act({ kind: 'mouse', action: 'down', ...at, button: 'left', clicks: 1, modifiers: 0 }, { kind: 'mouse', action: 'up', ...at, button: 'left', clicks: 1, modifiers: 0 });
    });
  };
  usePageKeyboard(keys, { view: { ...view, send: act }, touch, onAddress });
  usePagePointer(surface, { send: act, scale, left, spots: () => spots.current, touch, onKeyboard: placeKeyboard, onList: openList });

  const name = state?.tabs.find(tab => tab.id === tabId)?.title;
  return (
    <div ref={surface} className={cn('ri-browser-page touch-none select-none', watching && 'ri-browser-page--watching')} data-browser-page={state?.page}>
      <canvas ref={canvas} role="img" aria-label={name ? `The page: ${name}` : 'The page'} className={cn((!page || blank) && 'invisible')}
        style={page ? { width: page.width, height: page.height, left, transform: scale === 1 ? undefined : `scale(${scale})` } : undefined} />
      <textarea ref={keys} className="ri-browser-keys" aria-label="Type on the page" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} tabIndex={blank ? -1 : 0}
        onFocus={() => onTyping(true)} onBlur={() => onTyping(false)} />
      {list && (
        <PageList key={`${list.spot.x},${list.spot.y}`} choices={list.choices}
          at={{ left: left + list.spot.x * scale, top: list.spot.y * scale, width: list.spot.width * scale, height: list.spot.height * scale }}
          onChoose={index => { painter.current?.settling.acted(); view.choose(list.spot.x + list.spot.width / 2, list.spot.y + list.spot.height / 2, index); }}
          onClose={() => { setList(null); if (!touch) keys.current?.focus({ preventScroll: true }); }} />
      )}
      {children}
      {state?.dialog && <PageDialog key={state.dialog.message} dialog={state.dialog} onAnswer={(accept, text) => { void view.run({ kind: 'answer', accept, text }); if (!touch) keys.current?.focus({ preventScroll: true }); }} />}
    </div>
  );
}

/** A dropdown's choices. The browser draws those outside the page, so no picture has them. */
function PageList({ choices, at, onChoose, onClose }: { choices: BrowserViewList; at: { left: number; top: number; width: number; height: number }; onChoose: (index: number) => void; onClose: () => void }) {
  const groups = choices.options.reduce<Array<{ group: string | null; options: BrowserViewList['options'] }>>((all, option) => {
    if (all.at(-1)?.group === option.group && all.length) all.at(-1)!.options.push(option);
    else all.push({ group: option.group, options: [option] });
    return all;
  }, []);
  return (
    <DropdownMenu open onOpenChange={open => { if (!open) onClose(); }}>
      <DropdownMenuTrigger asChild><span aria-hidden tabIndex={-1} className="pointer-events-none absolute" style={at} /></DropdownMenuTrigger>
      <DropdownMenuContent data-over-page align="start" className="max-h-80" onCloseAutoFocus={event => event.preventDefault()}>
        <DropdownMenuRadioGroup value={String(choices.selected)} onValueChange={value => onChoose(Number(value))}>
          {groups.map(({ group, options }, index) => (
            <div key={index} role="group" aria-label={group ?? undefined}>
              {group && <DropdownMenuLabel>{group}</DropdownMenuLabel>}
              {options.map(option => <DropdownMenuRadioItem key={option.index} value={String(option.index)} disabled={option.disabled}>{option.label || '\u00a0'}</DropdownMenuRadioItem>)}
            </div>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A box the page opened. It waits for an answer, and so does the page. */
function PageDialog({ dialog, onAnswer }: { dialog: BrowserViewDialog; onAnswer: (accept: boolean, text?: string) => void }) {
  const [text, setText] = useState(dialog.defaultValue);
  const accept = () => onAnswer(true, dialog.type === 'prompt' ? text : undefined);
  return (
    <div data-over-page className="absolute inset-0 z-20 flex items-start justify-center bg-black/20 p-4 pt-10">
      <form role="alertdialog" aria-modal="true" aria-label={`${dialog.site || 'This page'} says`} className="ri-overlay ri-overlay--dialog flex w-full max-w-sm select-text flex-col gap-3 p-4"
        onSubmit={event => { event.preventDefault(); accept(); }}
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onAnswer(false); } }}>
        <p className="text-xs text-muted-foreground">{dialog.site || 'This page'} says</p>
        <p className="max-h-48 overflow-y-auto text-sm whitespace-pre-wrap break-words">{dialog.message}</p>
        {dialog.type === 'prompt' && <Field autoFocus aria-label={dialog.message} value={text} onChange={event => setText(event.target.value)} />}
        <div className="flex justify-end gap-2">
          {dialog.type !== 'alert' && <Button type="button" size="md" onClick={() => onAnswer(false)}>Cancel</Button>}
          <Button type="submit" size="md" variant="primary" autoFocus={dialog.type !== 'prompt'}>OK</Button>
        </div>
      </form>
    </div>
  );
}
