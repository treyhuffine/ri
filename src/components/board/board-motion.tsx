'use client';

import { Component, createRef, type ReactNode, type RefObject } from 'react';

/** More cards than this changing at once (back from lunch, older chats shown) is a new board, not something to follow. */
const MANY = 4;
const TRAVEL_MS = 340;
const SETTLE_MS = 240;
const LEAVE_MS = 160;
const EASE = 'cubic-bezier(0.22, 0.8, 0.24, 1)';
const SHIFT = 'board-shift';

interface Props {
  board: RefObject<HTMLElement | null>;
  /** Which card is in which column, in order. The board moves when it changes. */
  layout: string;
  /** What's being looked at: a phone's column, older chats. A change of that redraws in place. */
  view: string;
  /** Still loading, so nothing has moved yet: it's only arriving. */
  still: boolean;
  children: ReactNode;
}

/** Where a card, or anything else that takes up room in a column, is. */
interface Place {
  node: HTMLElement;
  rect: DOMRect;
  column: string;
  /** The part of its column that's on screen. */
  view: DOMRect;
  /** A card inside a stack: the stack's place, which carries it. */
  stack: string | null;
  /** In a closed stack, which stands in for it. */
  folded: boolean;
}

/**
 * The motion of Home's Board (docs/home-tabs.md). A card that changes column
 * travels there, and the ones around it close the gap and make room, so where
 * it went is something you see instead of look for. A card new to the board
 * fades in where it is, and one that leaves it fades out.
 *
 * A column scrolls, which clips whatever leaves it, so what travels is a copy
 * over the board while the card itself waits, unseen, where it lands. Nothing
 * here changes what's on the board or when: take it out and the same cards are
 * in the same places. It's a class for `getSnapshotBeforeUpdate`, the only
 * moment React gives to read where things are before it moves them.
 */
export class BoardMotion extends Component<Props> {
  private readonly layer = createRef<HTMLDivElement>();
  /** Where everything was at the last frame drawn, while the next is on its way. */
  private was: Map<string, Place> | null = null;

  getSnapshotBeforeUpdate(before: Props): Map<string, Place> | null {
    const { board, layout, view, still } = this.props;
    // One change can take several commits (the chats, then which are running), and only where they end up is drawn.
    if (this.was || before.layout === layout || before.view !== view || before.still || still || !board.current) return null;
    if (document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    return places(board.current);
  }

  componentDidUpdate(_props: Props, _state: unknown, before: Map<string, Place> | null) {
    if (!before) return;
    this.was = before;
    requestAnimationFrame(() => {
      this.was = null;
      const board = this.props.board.current;
      const layer = this.layer.current;
      if (board && layer) move(board, layer, before);
    });
  }

  render() {
    return <>
      {this.props.children}
      <div ref={this.layer} data-board-motion aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden" />
    </>;
  }
}

function places(board: HTMLElement): Map<string, Place> {
  const found = new Map<string, Place>();
  for (const list of board.querySelectorAll<HTMLElement>('[data-board-list]')) {
    const column = list.dataset.boardList!;
    const view = list.getBoundingClientRect();
    for (const node of list.querySelectorAll<HTMLElement>('[data-board-card], [data-started-stack], [data-board-older]')) {
      const rect = node.getBoundingClientRect();
      const inside = node.parentElement?.closest<HTMLElement>('[data-started-stack]');
      const stack = inside ? stackKey(column, inside) : null;
      const card = node.dataset.boardCard;
      if (card) { found.set(cardKey(card), { node, rect, column, view, stack, folded: false }); continue; }
      if (!node.dataset.startedStack) { found.set(`older:${column}`, { node, rect, column, view, stack, folded: false }); continue; }
      found.set(stackKey(column, node), { node, rect, column, view, stack, folded: false });
      for (const key of node.dataset.stackCards?.split(' ') ?? []) {
        if (!found.has(cardKey(key))) found.set(cardKey(key), { node, rect, column, view, stack: null, folded: true });
      }
    }
  }
  return found;
}

const cardKey = (key: string) => `card:${key}`;
const stackKey = (column: string, node: HTMLElement) => `stack:${column}:${node.dataset.startedStack}`;
const onScreen = ({ rect, view }: Place) => rect.bottom > view.top + 8 && rect.top < view.bottom - 8;

function move(board: HTMLElement, layer: HTMLElement, before: Map<string, Place>) {
  // One still settling from the last change is read where it's headed, having been read where it was.
  for (const animation of board.getAnimations({ subtree: true })) if (animation.id === SHIFT) animation.cancel();
  const after = places(board);
  const cards = (from: Map<string, Place>, missing: Map<string, Place>) => [...from].filter(([key]) => key.startsWith('card:') && !missing.has(key)).map(([, place]) => place);
  const left = cards(before, after);
  const came = cards(after, before);
  const moved = [...after].flatMap(([key, to]) => {
    const from = before.get(key);
    return from && from.column !== to.column ? [{ from, to }] : [];
  });
  if (left.length + came.length + moved.length > MANY) return;

  for (const from of left) leave(layer, from);
  for (const to of came) arrive(to);
  for (const { from, to } of moved) travel(layer, from, to);
  const shift = (key: string) => {
    const [from, to] = [before.get(key), after.get(key)];
    return from && to && from.column === to.column && !from.folded && !to.folded && (onScreen(from) || onScreen(to)) ? from.rect.top - to.rect.top : 0;
  };
  for (const [key, { node, stack }] of after) {
    const by = shift(key) - (stack ? shift(stack) : 0);
    if (Math.abs(by) >= 1) node.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { id: SHIFT, duration: SETTLE_MS, easing: EASE });
  }
}

/** A new card, where it is. */
function arrive({ node, folded, ...place }: Place) {
  if (folded || !onScreen({ node, folded, ...place })) return;
  node.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: SETTLE_MS, easing: EASE });
}

/** One that has left the board, fading where it was. */
function leave(layer: HTMLElement, from: Place) {
  if (from.folded || !onScreen(from)) return;
  const { rect, view } = from;
  const ghost = overlay(layer, rect);
  // Only as much of it as its column was showing.
  ghost.style.clipPath = `inset(${Math.max(view.top - rect.top, 0)}px -4px ${Math.max(rect.bottom - view.bottom, 0)}px)`;
  ghost.append(copy(from.node));
  finish(ghost, ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' }));
}

function travel(layer: HTMLElement, from: Place, to: Place) {
  if (!onScreen(from)) { arrive(to); return; }
  // Out of sight in its new column, or in a closed stack there, it goes as far as can be seen and fades.
  const lands = !to.folded && onScreen(to);
  const top = Math.min(Math.max(to.rect.top, to.view.top), to.view.bottom - from.rect.height);
  const ghost = overlay(layer, from.rect, to.rect.width);
  ghost.style.filter = 'drop-shadow(0 6px 14px rgb(0 0 0 / 0.14))';
  const timing = { duration: TRAVEL_MS, easing: EASE, fill: 'forwards' as const };
  if (!from.folded) {
    const was = copy(from.node);
    ghost.append(was);
    // It stays solid under the new words until they are.
    if (lands) was.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0, offset: 0.45 }, { opacity: 0, offset: 1 }], { duration: TRAVEL_MS, fill: 'forwards' });
  }
  if (lands) {
    const is = copy(to.node);
    is.style.cssText += 'position:absolute;inset:0 0 auto;';
    ghost.append(is);
    if (!from.folded) is.animate([{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 1 }], { duration: TRAVEL_MS, fill: 'forwards' });
    to.node.animate([{ opacity: 0 }, { opacity: 0 }], { duration: TRAVEL_MS });
  } else {
    ghost.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 0, offset: 1 }], { duration: TRAVEL_MS, fill: 'forwards' });
  }
  const by = `translate(${to.rect.left - from.rect.left}px, ${top - from.rect.top}px)`;
  finish(ghost, ghost.animate([{ transform: 'none' }, { transform: by }], timing));
}

/** A place over the board, at `rect`, for a copy of a card. */
function overlay(layer: HTMLElement, rect: DOMRect, width = rect.width): HTMLElement {
  const origin = layer.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.inert = true;
  ghost.style.cssText = `position:absolute;left:${rect.left - origin.left}px;top:${rect.top - origin.top}px;width:${width}px`;
  layer.append(ghost);
  return ghost;
}

/** A card to look at: nothing in it answers to a name the real one has. */
function copy(node: HTMLElement): HTMLElement {
  const clone = node.cloneNode(true) as HTMLElement;
  for (const part of [clone, ...clone.querySelectorAll('[id], [data-board-card]')]) {
    part.removeAttribute('id');
    part.removeAttribute('data-board-card');
  }
  return clone;
}

function finish(ghost: HTMLElement, animation: Animation) {
  const remove = () => ghost.remove();
  animation.finished.then(remove, remove);
}
