'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { BrowserViewInput, BrowserViewPicture, BrowserViewPoint, BrowserViewSpot } from '@/lib/browser/viewer-contract';
import { ClickCounter, modifiersOf } from './page-input';

const BUTTONS = ['left', 'middle', 'right'] as const;
/** A finger moves a little even when it means to tap. */
const TAP_PX = 8;
const MAX_WHEEL = 10_000;

interface Page {
  send: (...events: BrowserViewInput[]) => void;
  /** The picture under the pointer. Until there is one, there's nothing to click. */
  picture: BrowserViewPicture | null;
  /** Page pixels per screen pixel, and where the picture starts. */
  scale: number;
  left: number;
  spots: () => BrowserViewSpot[];
  touch: boolean;
  /** Put the keyboard at this point of the space, or take it away. */
  onKeyboard: (at: { x: number; y: number } | null) => void;
  /** They clicked a dropdown, at this point of the page. */
  onList: (spot: BrowserViewSpot, at: BrowserViewPoint) => void;
}

/** A mouse, a trackpad or a finger on the picture, as the same thing on the page. */
export function usePagePointer(surfaceRef: RefObject<HTMLElement | null>, page: Page): void {
  const latest = useRef(page);
  useEffect(() => { latest.current = page; });

  useEffect(() => {
    const element = surfaceRef.current;
    if (!element) return;
    const clicks = new ClickCounter();
    const pressed = new Map<string, { clicks: number }>();
    let finger: { id: number; x: number; y: number; at: number; moved: boolean; vx: number; vy: number } | null = null;
    let glide: number | null = null;

    const space = (event: { clientX: number; clientY: number }) => {
      const box = element.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const point = (event: { clientX: number; clientY: number }) => {
      const at = space(event);
      const { scale, left } = latest.current;
      return { x: Math.round((at.x - left) / scale), y: Math.round(at.y / scale) };
    };
    const spotAt = (x: number, y: number) => latest.current.spots()
      .filter(spot => x >= spot.x && y >= spot.y && x <= spot.x + spot.width && y <= spot.y + spot.height)
      // The innermost: a field inside a clickable row is still a field.
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];
    const stopGlide = () => { if (glide !== null) cancelAnimationFrame(glide); glide = null; };

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-over-page]')) return;
      stopGlide();
      if (event.pointerType === 'touch') {
        if (finger) return;
        finger = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, moved: false, vx: 0, vy: 0 };
        element.setPointerCapture(event.pointerId);
        return;
      }
      const button = BUTTONS[event.button];
      if (!button) return;
      // Keeps the field's focus, which is what has the keyboard.
      event.preventDefault();
      const { send, onKeyboard, onList, picture: on } = latest.current;
      if (!on) return;
      const at = { ...point(event), on };
      onKeyboard(space(event));
      const spot = spotAt(at.x, at.y);
      if (button === 'left' && spot?.kind === 'list') return onList(spot, at);
      element.setPointerCapture(event.pointerId);
      const count = clicks.press(event.timeStamp, at.x, at.y, button);
      pressed.set(button, { clicks: count });
      send({ kind: 'mouse', action: 'down', ...at, button, clicks: count, modifiers: modifiersOf(event) });
    };
    const onPointerMove = (event: PointerEvent) => {
      const { send, scale, picture: on } = latest.current;
      if (event.pointerType === 'touch') {
        if (!finger || finger.id !== event.pointerId) return;
        const dx = finger.x - event.clientX, dy = finger.y - event.clientY;
        if (!finger.moved && Math.hypot(dx, dy) < TAP_PX) return;
        const passed = Math.max(1, event.timeStamp - finger.at);
        finger = { id: finger.id, x: event.clientX, y: event.clientY, at: event.timeStamp, moved: true, vx: 0.6 * (dx / passed) + 0.4 * finger.vx, vy: 0.6 * (dy / passed) + 0.4 * finger.vy };
        send({ kind: 'wheel', ...point(event), dx: dx / scale, dy: dy / scale, modifiers: 0 });
        return;
      }
      if (!on) return;
      const at = { ...point(event), on };
      const spot = pressed.size ? undefined : spotAt(at.x, at.y);
      if (!pressed.size) element.style.cursor = spot?.kind === 'field' ? 'text' : spot ? 'pointer' : 'default';
      send({ kind: 'mouse', action: 'move', ...at, modifiers: modifiersOf(event) });
    };
    const lift = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        if (finger?.id !== event.pointerId) return;
        const { moved, vx, vy, at } = finger;
        finger = null;
        if (moved && event.type === 'pointerup' && event.timeStamp - at < 60) coast(point(event), vx, vy);
        return;
      }
      const button = BUTTONS[event.button];
      const press = button && pressed.get(button);
      const { send, picture: on } = latest.current;
      if (!press || !on) return;
      pressed.delete(button);
      send({ kind: 'mouse', action: 'up', ...point(event), on, button, clicks: press.clicks, modifiers: modifiersOf(event) });
    };
    /** A flick carries on after the finger leaves, as it does everywhere else on a phone. */
    const coast = (at: { x: number; y: number }, vx: number, vy: number) => {
      let last = performance.now();
      const step = (now: number) => {
        const passed = Math.min(50, now - last);
        last = now;
        const { send, scale } = latest.current;
        send({ kind: 'wheel', ...at, dx: (vx * passed) / scale, dy: (vy * passed) / scale, modifiers: 0 });
        const slower = Math.exp(-passed / 325);
        vx *= slower; vy *= slower;
        glide = Math.hypot(vx, vy) > 0.05 ? requestAnimationFrame(step) : null;
      };
      if (Math.hypot(vx, vy) > 0.2) glide = requestAnimationFrame(step);
    };
    // A tap. Only a click lets a phone open its keyboard, so both happen here.
    const onClick = (event: MouseEvent) => {
      if ((event as PointerEvent).pointerType !== 'touch' || (event.target instanceof Element && event.target.closest('[data-over-page]'))) return;
      const { send, onKeyboard, onList, picture: on } = latest.current;
      if (!on) return;
      const at = { ...point(event), on };
      const spot = spotAt(at.x, at.y);
      if (spot?.kind === 'list') { onKeyboard(null); return onList(spot, at); }
      onKeyboard(spot?.kind === 'field' ? space(event) : null);
      const count = clicks.press(event.timeStamp, at.x, at.y, 'left');
      const mouse = { kind: 'mouse' as const, ...at, modifiers: 0 };
      send({ ...mouse, action: 'move' }, { ...mouse, action: 'down', button: 'left', clicks: count }, { ...mouse, action: 'up', button: 'left', clicks: count });
    };
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-over-page]')) return;
      event.preventDefault();
      const { send, scale } = latest.current;
      const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? element.clientHeight : 1;
      const clamp = (value: number) => Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, (value * unit) / scale));
      send({ kind: 'wheel', ...point(event), dx: clamp(event.deltaX), dy: clamp(event.deltaY), modifiers: modifiersOf(event) });
    };
    const onContextMenu = (event: MouseEvent) => event.preventDefault();

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointermove', onPointerMove);
    element.addEventListener('pointerup', lift);
    element.addEventListener('pointercancel', lift);
    element.addEventListener('click', onClick);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onContextMenu);
    return () => {
      stopGlide();
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', lift);
      element.removeEventListener('pointercancel', lift);
      element.removeEventListener('click', onClick);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('contextmenu', onContextMenu);
    };
  }, [surfaceRef]);
}
