'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Pencil, SquareDashedMousePointer, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import type { BrowserHandle } from '@/hooks/use-browser-view';
import { apiErrorText } from '@/lib/api/client';
import { uploadAttachment } from '@/lib/attachments/client';
import { pickedArea, pickedDrawing, pickedItem, pickedPage, type PageArea, type PageItem, type PageItems, type PickedItem } from '@/lib/browser/page-items';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';

/** Before this, a drag is a click with an unsteady hand. */
const DRAG_PX = 8;
/** How much of the page around it goes in the picture, so it's clear where it is. */
const AROUND = { width: 800, height: 600, edge: 48 };

/** A line they drew, in the page's own pixels. */
export type Stroke = Array<{ x: number; y: number }>;
const STROKE = 4;

export interface Picking {
  /** What they've drawn so far. Null while a click or a drag takes something instead. */
  strokes: Stroke[] | null;
  onStroke: (stroke: Stroke) => void;
  onUndo: () => void;
  /** Adds the drawing. It's the page's picture that has to be there, so that part is here. */
  add: RefObject<(() => void) | null>;
  /** While something's on its way to the chat: Cancel stops it getting there. */
  sending: RefObject<AbortController | null>;
  /** On its way to the chat. False when it didn't get there and they can try again. */
  onTaking: (taking: boolean) => void;
  onPick: (parts: AppDraftPart[]) => void;
  onCancel: () => void;
}

/** The page as it looked when they started, in the picture's own pixels. */
export interface PageStill { source: CanvasImageSource; width: number; height: number }

/**
 * Pointing at something on the page. The page holds still meanwhile, a click
 * takes the thing under it and a drag takes an area, or they draw on it, and
 * what they took goes to the chat as a picture and words.
 */
export function BrowserPicker({ view, url, title, page, scale, left, still, strokes, onStroke, onUndo, add, sending, onTaking, onPick, onCancel }: Picking & {
  view: Pick<BrowserHandle, 'items' | 'describe'>;
  url: string;
  title: string;
  /** The page's own size, and how it's drawn here. */
  page: { width: number; height: number };
  scale: number;
  left: number;
  /** Hold the page still, and give its picture. */
  still: () => Promise<PageStill | null>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const latest = useRef({ still, onPick, onCancel, onUndo });
  useEffect(() => { latest.current = { still, onPick, onCancel, onUndo }; });
  const looked = useRef<Promise<{ picture: PageStill; found: PageItems } | null> | null>(null);
  const [found, setFound] = useState<PageItems | null>(null);
  const [at, setAt] = useState<Point | null>(null);
  const [from, setFrom] = useState<Point | null>(null);
  const [taking, setTaking] = useState<PageArea | null>(null);
  const [line, setLine] = useState<Stroke | null>(null);

  const start = useRef(async () => {
    const picture = await latest.current.still();
    if (!picture) return null;
    const found = await view.items() ?? { url, title, ...page, items: [] };
    setFound(found);
    return { picture, found };
  });
  useEffect(() => {
    layer.current?.focus({ preventScroll: true });
    looked.current ??= start.current().catch(() => null);
    const onKey = (event: KeyboardEvent) => {
      const undo = matchesHotkey(event, HOTKEYS.browserUndoStroke);
      if (!undo && !matchesHotkey(event, HOTKEYS.browserPickCancel)) return;
      event.preventDefault(); event.stopPropagation();
      latest.current[undo ? 'onUndo' : 'onCancel']();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const pointIn = (box: DOMRect, { clientX, clientY }: { clientX: number; clientY: number }): Point => ({ x: (clientX - box.left - left) / scale, y: (clientY - box.top) / scale });
  const point = (event: React.PointerEvent) => pointIn(event.currentTarget.getBoundingClientRect(), event);
  const drawing = strokes !== null;
  const area = from && at && Math.hypot(at.x - from.x, at.y - from.y) * scale >= DRAG_PX ? between(from, at, page) : null;
  const over = !area && !drawing && at && found ? itemAt(found, at) : null;
  const whole = { x: 0, y: 0, ...page };
  const outlined = drawing ? null : taking ?? area ?? over?.item ?? (at && found ? whole : null);

  const send = async (outline: PageArea, what: (looking: { picture: PageStill; found: PageItems }) => Promise<[PickedItem, Blob]>) => {
    const { signal } = sending.current = new AbortController();
    setTaking(outline);
    onTaking(true);
    try {
      const looking = await looked.current;
      if (!looking) throw new Error('This page can\'t be shown to the chat right now.');
      const [picked, image] = await what(looking);
      const attachment = await uploadAttachment(new File([image], `${picked.title.replace(/[\\/:*?"<>|.\s]+/g, ' ').trim() || 'Page'}.png`, { type: 'image/png' }));
      if (!signal.aborted) latest.current.onPick([{ type: 'snippet', ...picked, files: [attachment] }]);
    } catch (cause) {
      if (signal.aborted) return;
      toast.error(apiErrorText(cause));
      if (!drawing) return latest.current.onCancel();
      // A click is quickly made again. What they drew isn't.
      setTaking(null);
      onTaking(false);
    }
  };
  const take = (at: Point, area: PageArea | null) => send(area ?? over?.item ?? whole, async ({ picture, found }) => {
    const hit = area ? null : itemAt(found, at);
    setTaking(area ?? hit?.item ?? whole);
    return [
      area ? pickedArea(found, area) : hit ? pickedItem(found, hit.item, await view.describe(hit.index)) : pickedPage(found),
      await pictureOf(picture, page, { outline: area ?? hit?.item ?? null }),
    ];
  });
  useEffect(() => {
    add.current = () => { if (strokes?.length && !taking) void send(whole, async ({ picture, found }) => [pickedDrawing(found, strokes), await pictureOf(picture, page, { strokes })]); };
    return () => { add.current = null; };
  });
  const draw = (event: React.PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    // A fast hand moves further between two frames than looks round.
    const passed = (event.nativeEvent.getCoalescedEvents?.() ?? []).map(event => pointIn(box, event));
    setLine(line => {
      if (!line) return line;
      const longer = [...line];
      for (const next of [...passed, pointIn(box, event)]) { const last = longer[longer.length - 1]; if (Math.hypot(next.x - last.x, next.y - last.y) >= 1.5) longer.push(next); }
      return longer;
    });
  };

  return (
    <div ref={layer} data-over-page tabIndex={-1} role="application" aria-label="Pick something on the page" aria-busy={!!taking} className="ri-browser-picker"
      data-drawing={drawing || undefined}
      onPointerDown={event => { if (event.button || taking || !event.isPrimary) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const start = point(event); if (drawing) return setLine([start]); setFrom(start); setAt(start); }}
      onPointerMove={event => { if (taking || !event.isPrimary) return; if (drawing) return draw(event); setAt(point(event)); }}
      onPointerLeave={() => { if (!from && !taking) setAt(null); }}
      onPointerCancel={() => { setFrom(null); setAt(null); setLine(null); }}
      onPointerUp={event => { if (taking) return; if (line) { setLine(null); onStroke(line); return; } if (!from) return; setFrom(null); void take(point(event), area); }}>
      {drawing && (
        <svg aria-hidden className="ri-browser-ink" style={{ transform: `translateX(${left}px) scale(${scale})` }}>
          {[...strokes, ...(line ? [line] : [])].flatMap((stroke, index) => INK.map(([color, width]) => <path key={`${index} ${color}`} d={strokePath(stroke)} stroke={color} strokeWidth={width} />))}
        </svg>
      )}
      {outlined && (
        <span aria-hidden data-outline={outlined.width === page.width && outlined.height === page.height ? 'page' : 'part'} className="ri-browser-outline" style={{ left: left + outlined.x * scale, top: outlined.y * scale, width: outlined.width * scale, height: outlined.height * scale }}>
          {!area && !taking && over?.item.label && <span className="ri-browser-outline__name" data-inside={outlined.y * scale < 22 || undefined}>{over.item.label}</span>}
        </span>
      )}
    </div>
  );
}

/** What to do now, in the row where the address was. The page stays as it is, with nothing over it. */
export function PickBar({ strokes, taking, touch, onDraw, onUndo, onAdd, onCancel }: {
  strokes: Stroke[] | null; taking: boolean; touch: boolean;
  onDraw: () => void; onUndo: () => void; onAdd: () => void; onCancel: () => void;
}) {
  const size = touch ? 'touch' as const : undefined;
  return (
    <div role="toolbar" aria-label="Pick something for the chat" className="flex min-w-0 flex-1 items-center gap-1">
      <span role="status" className="flex min-w-0 flex-1 items-center gap-2 px-2 text-[13px]">
        {strokes ? <Pencil size={14} className="shrink-0 text-muted-foreground" /> : <SquareDashedMousePointer size={14} className="shrink-0 text-muted-foreground" />}
        <span className="truncate">{taking ? 'Adding it to the chat' : strokes ? 'Draw on the page' : touch ? 'Tap something, or drag' : 'Click something, or drag over an area'}</span>
      </span>
      {strokes ? <>
        <IconButton size={size} label="Undo" tipSide="top" shortcut={HOTKEYS.browserUndoStroke.label} disabled={taking || !strokes.length} onClick={onUndo}><Undo2 /></IconButton>
        <Button size={size} variant="primary" disabled={taking || !strokes.length} onClick={onAdd}>Add to chat</Button>
      </> : <Button size={size} variant="ghost" disabled={taking} onClick={onDraw}><Pencil />Draw</Button>}
      <IconButton size={size} label="Cancel" tipSide="top" shortcut={HOTKEYS.browserPickCancel.label} onClick={onCancel}><X /></IconButton>
    </div>
  );
}

interface Point { x: number; y: number }

/** The smallest thing there. Whatever it's part of is around it. */
function itemAt({ items }: PageItems, { x, y }: Point): { item: PageItem; index: number } | null {
  let best: { item: PageItem; index: number } | null = null;
  for (const [index, item] of items.entries()) {
    if (x < item.x || y < item.y || x > item.x + item.width || y > item.y + item.height) continue;
    if (!best || item.width * item.height <= best.item.width * best.item.height) best = { item, index };
  }
  return best;
}

function between(a: Point, b: Point, page: { width: number; height: number }): PageArea {
  const within = (value: number, most: number) => Math.round(Math.max(0, Math.min(most, value)));
  const x = within(Math.min(a.x, b.x), page.width), y = within(Math.min(a.y, b.y), page.height);
  return { x, y, width: Math.max(1, within(Math.max(a.x, b.x), page.width) - x), height: Math.max(1, within(Math.max(a.y, b.y), page.height) - y) };
}

/** What they picked, outlined, with enough around it to see where it is. The whole page when it's nothing in particular. */
export function cropAround(page: { width: number; height: number }, mark: PageArea | null): PageArea {
  if (!mark) return { x: 0, y: 0, ...page };
  const along = (start: number, length: number, least: number, most: number) => {
    const size = Math.min(most, Math.max(least, length + 2 * AROUND.edge));
    return [Math.max(0, Math.min(most - size, start + (length - size) / 2)), size];
  };
  const [x, width] = along(mark.x, mark.width, AROUND.width, page.width);
  const [y, height] = along(mark.y, mark.height, AROUND.height, page.height);
  return { x, y, width, height };
}

/** A white line under the blue one, so it shows on a page of any color. */
const INK = [['#fff', STROKE + 3], ['#1a6fd4', STROKE]] as const;

/** Through the middle between every two points, which rounds the corners a hand doesn't mean. */
export function strokePath([first, ...rest]: Stroke): string {
  const last = rest.at(-1);
  // A dot is a line that goes nowhere, with round ends.
  if (!last) return `M${first.x} ${first.y}h.01`;
  const curves = rest.slice(0, -1).map((point, index) => `Q${point.x} ${point.y} ${(point.x + rest[index + 1].x) / 2} ${(point.y + rest[index + 1].y) / 2}`);
  return `M${first.x} ${first.y}${curves.join('')}L${last.x} ${last.y}`;
}

const around = (strokes: Stroke[]): PageArea => {
  const xs = strokes.flat().map(({ x }) => x), ys = strokes.flat().map(({ y }) => y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};

async function pictureOf(picture: PageStill, page: { width: number; height: number }, { outline = null, strokes = [] }: { outline?: PageArea | null; strokes?: Stroke[] }): Promise<Blob> {
  const sharp = picture.width / page.width;
  const crop = cropAround(page, strokes.length ? around(strokes) : outline);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(crop.width * sharp); canvas.height = Math.round(crop.height * sharp);
  const context = canvas.getContext('2d')!;
  context.drawImage(picture.source, crop.x * sharp, crop.y * sharp, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
  context.setTransform(sharp, 0, 0, sharp, -crop.x * sharp, -crop.y * sharp);
  if (outline) {
    for (const [color, line] of [['#fff', 5], ['#1a6fd4', 2.5]] as const) {
      context.strokeStyle = color; context.lineWidth = line;
      context.strokeRect(outline.x - 2, outline.y - 2, outline.width + 4, outline.height + 4);
    }
  }
  context.lineCap = context.lineJoin = 'round';
  for (const stroke of strokes) {
    for (const [color, width] of INK) { context.strokeStyle = color; context.lineWidth = width; context.stroke(new Path2D(strokePath(stroke))); }
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('The picture could not be made.')); }, 'image/png'));
}
