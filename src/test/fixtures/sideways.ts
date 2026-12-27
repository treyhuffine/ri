import type { Page } from 'playwright-core';

/** The two texts that break a layout: one that goes on, and one with nowhere to wrap. */
export const LONG_WORDS = 'Compare the spring seed list with last year, then price the beds for Lisbon, Porto, Faro and Braga, and send the printer a final copy before Thursday';
export const LONG_PATH = '/Users/sam/code/garden-planner/packages/planting-calendar/src/components/a_file_name_with_no_place_to_wrap_at_all_in_it.browser.test.tsx';

/**
 * What sticks out of a column, by name, or an empty list when it all fits
 * (docs/sideways-scrolling.md). Measures what a person would see rather than
 * `scrollWidth`, which reads as fitting once anything above has clipped it.
 *
 * Two things may be wider than the column, because each still gives the reader
 * all of it or says there's more: a box that scrolls sideways itself (code, a
 * table), and text cut with an ellipsis. Anything else past an edge is reported,
 * and so is text or a control that a box with hidden overflow cuts off without
 * saying so.
 *
 * Text that may wrap anywhere fits any box, down to a letter a line, so a short
 * word broken in two is reported as well. So is one an ellipsis cuts for want of
 * less than a pixel: that turns "Edit" into "E…", and what's beside it should
 * have given it up (`gives-way`).
 */
export function sticksOut(page: Page, column: string): Promise<string[]> {
  return page.evaluate(async (selector) => {
    // A chevron halfway round is wider than one at rest. A spinner never ends.
    await Promise.all(document.getAnimations().filter((one) => one.effect?.getComputedTiming().endTime !== Infinity).map((one) => one.finished.catch(() => {})));
    const root = document.querySelector(selector);
    if (!root) throw new Error(`Nothing matches ${selector}`);
    const found: string[] = [];
    type Edges = { left: number; right: number };
    const past = (box: Edges, edges: Edges) => box.right > edges.right + 1 || box.left < edges.left - 1;
    const by = (box: Edges, edges: Edges) => `${Math.round(Math.max(box.right - edges.right, edges.left - box.left))}px`;
    const say = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const visit = (element: Element, edges: Edges) => {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const box = element.getBoundingClientRect();
      // Words for a screen reader, drawn in a single clipped pixel.
      if (box.width <= 1 && box.height <= 1 && style.position === 'absolute') return;
      const control = element.matches('a, button, input, select, textarea, img, svg, video, canvas, iframe, hr');
      const scrolls = style.overflowX === 'auto' || style.overflowX === 'scroll';
      const cuts = style.overflowX === 'hidden' || style.overflowX === 'clip';
      if (element !== root && style.display !== 'contents' && (control || scrolls || cuts) && past(box, edges)) {
        found.push(`<${element.tagName.toLowerCase()}> "${say(element.getAttribute('aria-label') ?? element.textContent)}" by ${by(box, edges)}`);
        return;
      }
      if (scrolls && element !== root) return;
      // A flex or grid box never draws the ellipsis it asks for.
      if (cuts && style.textOverflow === 'ellipsis' && !/flex|grid/.test(style.display)) {
        const words = element.textContent?.trim() ?? '';
        const range = document.createRange();
        range.selectNodeContents(element);
        const short = range.getBoundingClientRect().width - box.width;
        // Unless it's what the row means to cut first.
        if (Number(style.flexShrink) <= 1 && /^[A-Za-z]{2,12}$/.test(words) && short > 0.005 && short < 1) found.push(`"${words}" is cut short by ${short.toFixed(2)}px`);
        return;
      }
      const within = cuts ? { left: Math.max(edges.left, box.left), right: Math.min(edges.right, box.right) } : edges;
      for (const child of element.childNodes) {
        if (child instanceof Element) { if (!(child instanceof SVGElement && child.ownerSVGElement)) visit(child, within); continue; }
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
        const range = document.createRange();
        const lines = (from: number, text: string) => {
          range.setStart(child, from);
          range.setEnd(child, from + text.length);
          return [...range.getClientRects()].filter((rect) => rect.width > 0);
        };
        // By the word: the space a line ends on may hang past the edge, unseen.
        const wide = lines(0, child.textContent).some((rect) => past(rect, within))
          && [...child.textContent.matchAll(/\S+/g)].flatMap((word) => lines(word.index, word[0])).find((rect) => past(rect, within));
        if (wide) { found.push(`text "${say(child.textContent)}" by ${by(wide, within)}`); continue; }
        // Code asks to break mid-word.
        if (style.wordBreak === 'break-all') continue;
        for (const word of child.textContent.matchAll(/(?<![^\s])[A-Za-z]{2,12}(?![^\s.,:])/g)) {
          const tops = new Set(lines(word.index, word[0]).map((rect) => Math.round(rect.top)));
          if (tops.size > 1) { found.push(`"${word[0]}" breaks across lines`); break; }
        }
      }
    };
    const box = root.getBoundingClientRect();
    // Inside the space kept for a scrollbar, which may be on the left as well.
    const left = box.left + root.clientLeft;
    visit(root, { left, right: left + root.clientWidth });
    return found;
  }, column);
}
