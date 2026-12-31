'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { MousePointer2 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/system/menu';
import { Field } from '@/components/system/field';
import type { BrowserViewHandle } from '@/hooks/use-browser-view';
import type { BrowserViewDialog, BrowserViewFrame, BrowserViewList, BrowserViewPicture, BrowserViewPoint, BrowserViewPointer, BrowserViewSpot, BrowserViewVideo } from '@/lib/browser/viewer-contract';
import { cn } from '@/lib/utils';
import { FileRequest, SendingFiles, useSendFiles } from './browser-files';
import { BrowserPicker, type PageStill, type Picking } from './browser-picker';
import { PageBox, PasswordBox } from './page-box';
import type { PageRecording } from './page-recording';
import { fit } from './page-input';
import { PagePainter } from './page-painter';
import { usePageKeyboard } from './use-page-keyboard';
import { usePagePointer } from './use-page-pointer';

export interface BrowserPageHandle {
  draw: (frame: BrowserViewFrame | BrowserViewVideo) => Promise<void>;
  /** Give the page the keyboard, from a click or tap. */
  focus: () => void;
}

/** Where an agent is on the page. Each time it goes somewhere is a step. */
export interface AgentPointerAt extends BrowserViewPointer { step: number }

/** How long to wait for a sharp picture to pick from. The ordinary one is there meanwhile. */
const SHARP_MS = 1_200;
/** How old the places on a page may get while it keeps moving. */
const SPOTS_MS = 1_000;

/** The page itself: its picture, and everything the person does on it. */
export function BrowserPage({ view, space, zoom, touch, blank, pointer, picking, recording, onAddress, onFind, onTyping, children, ref }: {
  view: BrowserViewHandle;
  space: { width: number; height: number } | null;
  zoom: number;
  touch: boolean;
  /** A new tab shows its own start page over the picture. */
  blank: boolean;
  pointer: AgentPointerAt | null;
  picking: Picking | null;
  recording: PageRecording | null;
  onAddress: () => void;
  onFind: () => void;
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
  /** The picture stands still while they pick from it. What comes meanwhile waits until this resolves, and the Home sends no more than a few. */
  const held = useRef<{ over: Promise<void>; end: () => void } | null>(null);
  const picksNow = useRef(false);
  /** Whatever a recording needs told once there's a new picture. */
  const drawn = useRef(() => {});
  const [page, setPage] = useState<BrowserViewPicture | null>(null);
  const [list, setList] = useState<{ spot: BrowserViewSpot; choices: BrowserViewList } | null>(null);
  const { state, capture, spots: readSpots, send } = view;
  const { scale, left } = space && page ? fit(space, page, zoom) : { scale: 1, left: 0 };
  const files = useSendFiles(view);
  const [over, setOver] = useState(false);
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
      const soft = painter.current?.takeSoft();
      void capture(soft?.area).then(async (shot) => {
        if (!shot || held.current) return soft?.keep();
        if (reread.current) clearTimeout(reread.current);
        reread.current = null;
        spots.current = shot.spots;
        if (!await painter.current?.sharpen(shot)) soft?.keep();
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

  useEffect(() => () => { painter.current?.close(); painter.current = null; }, []);

  const draw = useCallback(async (frame: BrowserViewFrame | BrowserViewVideo) => {
    while (held.current) await held.current.over;
    if (!canvas.current) return;
    painter.current ??= new PagePainter(canvas.current);
    await painter.current.draw(frame);
    drawn.current();
    setPage(was => (was?.tabId === frame.tabId && was.width === frame.width && was.height === frame.height ? was : { tabId: frame.tabId, width: frame.width, height: frame.height }));
    settle();
    keepSpots();
  }, [settle, keepSpots]);
  const hold = useCallback(async (): Promise<PageStill | null> => {
    // Also while a closer look is on its way, since that one won't be drawn once the page stands still. What's here may be from before the page loaded.
    if (painter.current?.settling.at != null || looking.current) {
      const sharp = capture().then(async shot => { if (shot && !held.current) await painter.current?.sharpen(shot); }, () => {});
      await Promise.race([sharp, new Promise(resolve => setTimeout(resolve, SHARP_MS))]);
    }
    if (!canvas.current || !painter.current) return null;
    await painter.current.drawn();
    // They changed their mind before it stood still.
    if (!picksNow.current) return null;
    let end = () => {};
    held.current = { over: new Promise(resolve => { end = resolve; }), end };
    return { source: canvas.current, width: canvas.current.width, height: canvas.current.height };
  }, [capture]);
  const isPicking = !!picking;
  useEffect(() => {
    if (!isPicking) return;
    picksNow.current = true;
    return () => {
      picksNow.current = false;
      const was = held.current;
      held.current = null;
      was?.end();
    };
  }, [isPicking]);
  useImperativeHandle(ref, () => ({ draw, focus: () => keys.current?.focus({ preventScroll: true }) }), [draw]);
  useEffect(() => {
    const sharp = Math.min(2, window.devicePixelRatio);
    drawn.current = () => { if (recording && page && canvas.current) recording.show(canvas.current, page.width * sharp, page.height * sharp, page.width); };
    drawn.current();
  }, [recording, page]);
  useEffect(() => { if (recording && pointer) recording.point(pointer.x, pointer.y, pointer.click, 'agent'); }, [recording, pointer]);
  // Where things are belongs to the page they were read from.
  const tabId = state?.activeTabId;
  useEffect(() => { spots.current = []; }, [tabId]);

  const act = useCallback<typeof send>((...events) => {
    painter.current?.settling.acted();
    if (recording) for (const event of events) if (event.kind === 'mouse' && event.action !== 'up') recording.point(event.x, event.y, event.action === 'down', 'person');
    send(...events);
  }, [send, recording]);
  const placeKeyboard = useCallback((at: { x: number; y: number } | null) => {
    const element = keys.current;
    if (!element) return;
    if (!at) return element.blur();
    // Beside what they tapped, so a phone keeps it in sight above the keyboard and an accent menu opens there.
    element.style.left = `${Math.max(0, at.x)}px`;
    element.style.top = `${Math.max(0, at.y - 11)}px`;
    element.focus({ preventScroll: true });
  }, []);
  const openList = (spot: BrowserViewSpot, at: BrowserViewPoint) => {
    void view.list(at).then(choices => {
      if (choices?.options.length) setList({ spot, choices });
      // The page moved on, or an agent has it. An ordinary click is what they meant, or gets them told.
      else if (!choices) act({ kind: 'mouse', action: 'down', ...at, button: 'left', clicks: 1, modifiers: 0 }, { kind: 'mouse', action: 'up', ...at, button: 'left', clicks: 1, modifiers: 0 });
    });
  };
  usePageKeyboard(keys, { view: { ...view, send: act }, touch, onAddress, onFind });
  usePagePointer(surface, { send: act, picture: page, scale, left, spots: () => spots.current, touch, onKeyboard: placeKeyboard, onList: openList });

  const wanted = state?.chooser && state.chooser.id !== files.answered ? state.chooser : null;
  const giving = !!files.sending || !!wanted;
  // Once they've picked, or changed their mind, what they type goes to the page again. Not if they've moved on to something else.
  useEffect(() => {
    const typing = keys.current;
    if (!giving || touch) return;
    return () => { if (document.activeElement === document.body) typing?.focus({ preventScroll: true }); };
  }, [giving, touch]);

  const front = state?.tabs.find(tab => tab.id === tabId);
  const name = front?.title;
  return (
    <div ref={surface} className={cn('ri-browser-page touch-none select-none', watching && 'ri-browser-page--watching')} data-browser-page={state?.page}
      onDragOver={event => { if (blank || !event.dataTransfer.types.includes('Files')) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; setOver(true); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={event => {
        setOver(false);
        const dropped = [...event.dataTransfer.files];
        if (blank || !page || !dropped.length) return;
        event.preventDefault(); event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        files.drop(dropped, { x: Math.round((event.clientX - box.left - left) / scale), y: Math.round((event.clientY - box.top) / scale), on: page });
      }}>
      <canvas ref={canvas} role="img" aria-label={name ? `The page: ${name}` : 'The page'} className={cn((!page || blank) && 'invisible')}
        style={page ? { width: page.width, height: page.height, left, transform: scale === 1 ? undefined : `scale(${scale})` } : undefined} />
      <textarea ref={keys} className="ri-browser-keys" aria-label="Type on the page" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} tabIndex={blank ? -1 : 0}
        onFocus={() => onTyping(true)} onBlur={() => onTyping(false)} />
      {list && (
        <PageList key={list.choices.id} choices={list.choices}
          at={{ left: left + list.spot.x * scale, top: list.spot.y * scale, width: list.spot.width * scale, height: list.spot.height * scale }}
          onChoose={index => { painter.current?.settling.acted(); view.choose(list.choices.id, index); }}
          onClose={() => { setList(null); if (!touch) keys.current?.focus({ preventScroll: true }); }} />
      )}
      {pointer && page && !blank && !picking && <AgentPointer at={pointer} left={left + pointer.x * scale} top={pointer.y * scale} />}
      {children}
      {picking && page && <BrowserPicker key={page.tabId} view={view} url={front?.url ?? ''} title={front?.title ?? ''} page={page} scale={scale} left={left} still={hold} {...picking} />}
      {over && <div className="ri-browser-drop" aria-hidden />}
      {files.sending ? <SendingFiles sending={files.sending} />
        : wanted && <FileRequest key={wanted.id} chooser={wanted} onFiles={picked => files.give(wanted.id, picked)} onCancel={() => files.refuse(wanted.id)} />}
      {state?.signIn && !watching && <PasswordBox key={state.signIn.id} site={state.signIn.site} realm={state.signIn.realm} onSignIn={as => { void view.run({ kind: 'sign-in', box: state.signIn!.id, ...as }); if (!touch) keys.current?.focus({ preventScroll: true }); }} />}
      {state?.dialog && <PageDialog key={state.dialog.id} dialog={state.dialog} onAnswer={(accept, text) => { void view.run({ kind: 'answer', dialog: state.dialog!.id, accept, text }); if (!touch) keys.current?.focus({ preventScroll: true }); }} />}
    </div>
  );
}

/** The agent's pointer. It glides to each place, and rests there until the next. */
function AgentPointer({ at, left, top }: { at: AgentPointerAt; left: number; top: number }) {
  return (
    <span aria-hidden data-agent-pointer className="ri-browser-pointer" style={{ transform: `translate(${left}px, ${top}px)` }}>
      {at.click && <span key={`ring-${at.step}`} className="ri-browser-pointer__ring" />}
      <MousePointer2 key={at.step} className="ri-browser-pointer__arrow" />
    </span>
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

/** As long as the second press of a double click can take. */
const DOUBLE_MS = 500;

/** A box the page opened. It waits for an answer, and so does the page. */
function PageDialog({ dialog, onAnswer }: { dialog: BrowserViewDialog; onAnswer: (accept: boolean, text?: string) => void }) {
  const [text, setText] = useState(dialog.defaultValue);
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = performance.now(); }, []);
  // The page can ask the next thing right under a double click on OK, or a held Return. That wasn't an answer to this.
  const answer = (accept: boolean) => { if (performance.now() - shownAt.current >= DOUBLE_MS) onAnswer(accept, accept && dialog.type === 'prompt' ? text : undefined); };
  return (
    <PageBox label={`${dialog.site || 'This page'} says`} onAccept={() => answer(true)} onCancel={() => answer(false)} actions={<>
      {dialog.type !== 'alert' && <Button type="button" size="md" onClick={() => answer(false)}>Cancel</Button>}
      <Button type="submit" size="md" variant="primary" autoFocus={dialog.type !== 'prompt'}>OK</Button>
    </>}>
      <p className="text-xs text-muted-foreground">{dialog.site || 'This page'} says</p>
      <p className="max-h-48 overflow-y-auto text-sm whitespace-pre-wrap break-words">{dialog.message}</p>
      {dialog.type === 'prompt' && <Field autoFocus aria-label={dialog.message} value={text} onChange={event => setText(event.target.value)} />}
    </PageBox>
  );
}
