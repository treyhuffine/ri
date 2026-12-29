'use client';

import { useEffect, useRef, useState } from 'react';
import { SquareDashedMousePointer, X } from 'lucide-react';
import { toast } from 'sonner';
import { IconButton } from '@/components/system/icon-button';
import type { BrowserHandle } from '@/hooks/use-browser-view';
import { apiErrorText } from '@/lib/api/client';
import { uploadAttachment } from '@/lib/attachments/client';
import { pickedArea, pickedItem, pickedPage, type PageArea, type PageItem, type PageItems } from '@/lib/browser/page-items';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';
import { Notice } from './browser-notice';

/** Before this, a drag is a click with an unsteady hand. */
const DRAG_PX = 8;
/** How much of the page around it goes in the picture, so it's clear where it is. */
const AROUND = { width: 800, height: 600, edge: 48 };

/** The page as it looked when they started, in the picture's own pixels. */
export interface PageStill { source: CanvasImageSource; width: number; height: number }

/**
 * Pointing at something on the page. The page holds still meanwhile, a click
 * takes the thing under it and a drag takes an area, and what they took goes
 * to the chat as a picture and words.
 */
export function BrowserPicker({ view, url, title, page, scale, left, hint, still, onPick, onCancel }: {
  view: Pick<BrowserHandle, 'items' | 'describe'>;
  url: string;
  title: string;
  /** The page's own size, and how it's drawn here. */
  page: { width: number; height: number };
  scale: number;
  left: number;
  /** Say what to do over the page, when there's no row for it. */
  hint: boolean;
  /** Hold the page still, and give its picture. */
  still: () => Promise<PageStill | null>;
  onPick: (parts: AppDraftPart[]) => void;
  onCancel: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const latest = useRef({ still, onPick, onCancel });
  useEffect(() => { latest.current = { still, onPick, onCancel }; });
  const looked = useRef<Promise<{ picture: PageStill; found: PageItems } | null> | null>(null);
  const [found, setFound] = useState<PageItems | null>(null);
  const [at, setAt] = useState<Point | null>(null);
  const [from, setFrom] = useState<Point | null>(null);
  const [taking, setTaking] = useState<PageArea | null>(null);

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
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      latest.current.onCancel();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const point = (event: React.PointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left - left) / scale, y: (event.clientY - box.top) / scale, low: event.pointerType !== 'touch' && box.bottom - event.clientY < 88 };
  };
  const area = from && at && Math.hypot(at.x - from.x, at.y - from.y) * scale >= DRAG_PX ? between(from, at, page) : null;
  const over = !area && at && found ? itemAt(found, at) : null;
  const whole = { x: 0, y: 0, ...page };
  const outlined = taking ?? area ?? over?.item ?? (at && found ? whole : null);

  const take = async (at: Point, area: PageArea | null) => {
    setTaking(area ?? over?.item ?? whole);
    try {
      const looking = await looked.current;
      if (!looking) throw new Error('This page can\'t be shown to the chat right now.');
      const { picture, found } = looking;
      const hit = area ? null : itemAt(found, at);
      setTaking(area ?? hit?.item ?? whole);
      const picked = area ? pickedArea(found, area) : hit ? pickedItem(found, hit.item, await view.describe(hit.index)) : pickedPage(found);
      const image = await pictureOf(picture, page, area ?? hit?.item ?? null);
      const attachment = await uploadAttachment(new File([image], `${picked.title.replace(/[\\/:*?"<>|.\s]+/g, ' ').trim() || 'Page'}.png`, { type: 'image/png' }));
      latest.current.onPick([{ type: 'file', attachment }, { type: 'snippet', ...picked }]);
    } catch (cause) { toast.error(apiErrorText(cause)); latest.current.onCancel(); }
  };

  return (
    <div ref={layer} data-over-page tabIndex={-1} role="application" aria-label="Pick something on the page" aria-busy={!!taking} className="ri-browser-picker"
      onPointerDown={event => { if (event.button || taking) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setFrom(point(event)); setAt(point(event)); }}
      onPointerMove={event => { if (!taking) setAt(point(event)); }}
      onPointerLeave={() => { if (!from && !taking) setAt(null); }}
      onPointerCancel={() => { setFrom(null); setAt(null); }}
      onPointerUp={event => { if (!from || taking) return; setFrom(null); void take(point(event), area); }}>
      {outlined && (
        <span aria-hidden data-outline={outlined.width === page.width && outlined.height === page.height ? 'page' : 'part'} className="ri-browser-outline" style={{ left: left + outlined.x * scale, top: outlined.y * scale, width: outlined.width * scale, height: outlined.height * scale }}>
          {!area && !taking && over?.item.label && <span className="ri-browser-outline__name" data-inside={outlined.y * scale < 22 || undefined}>{over.item.label}</span>}
        </span>
      )}
      {hint && !(at?.low && !taking) && <div className="ri-browser-notice-space absolute inset-x-3 bottom-4"><PickNotice taking={!!taking} /></div>}
    </div>
  );
}

/** What to do now. */
export function PickNotice({ taking = false, onCancel }: { taking?: boolean; onCancel?: () => void }) {
  return (
    <Notice icon={<SquareDashedMousePointer size={14} />} action={onCancel && <IconButton label="Cancel" onClick={onCancel}><X /></IconButton>}>
      {taking ? 'Adding it to the chat' : 'Click something, or drag over an area'}
    </Notice>
  );
}

interface Point { x: number; y: number; /** Near the bottom, where the notice is. */ low: boolean }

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

async function pictureOf(picture: PageStill, page: { width: number; height: number }, mark: PageArea | null): Promise<Blob> {
  const sharp = picture.width / page.width;
  const crop = cropAround(page, mark);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(crop.width * sharp); canvas.height = Math.round(crop.height * sharp);
  const context = canvas.getContext('2d')!;
  context.drawImage(picture.source, crop.x * sharp, crop.y * sharp, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
  if (mark) {
    // A white line under the blue one, so it shows on a page of any color.
    for (const [color, line] of [['#fff', 5], ['#1a6fd4', 2.5]] as const) {
      context.strokeStyle = color; context.lineWidth = line * sharp;
      context.strokeRect((mark.x - crop.x - 2) * sharp, (mark.y - crop.y - 2) * sharp, (mark.width + 4) * sharp, (mark.height + 4) * sharp);
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('The picture could not be made.')); }, 'image/png'));
}
