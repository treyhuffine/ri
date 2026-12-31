/** Find on a page that's seen as a picture, where the browser's own Find can't be reached. */

export type FindStep = 'here' | 'next' | 'previous';
/** Which match is marked, counting from 1, and how many there are. Both 0 when there are none. */
export interface FoundWords { at: number; of: number }

/**
 * Runs in the page and uses nothing from outside itself. It marks every match
 * without changing the page, and brings one into view. The words can run on
 * through a link or bold text, never from one paragraph into the next.
 */
function findInPage(words: string, step: FindStep): FoundWords {
  const KEPT = Symbol.for('ri.find');
  type Kept = { sheet: CSSStyleSheet; node: Text | null; offset: number };
  const page = window as unknown as { [KEPT]?: Kept };
  const blocks = new WeakMap<Element, Element>();
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  let before: Element | null = null;

  const blockOf = (el: Element): Element => {
    const known = blocks.get(el);
    if (known) return known;
    const block = el.parentElement && /^(inline|contents)/.test(getComputedStyle(el).display) ? blockOf(el.parentElement) : el;
    blocks.set(el, block);
    return block;
  };
  const read = (root: Document | ShadowRoot) => {
    // Install the sheet before the visibility reads cause layout, so the
    // first search doesn't restyle the entire page a second time at the end.
    if (!root.adoptedStyleSheets.includes(kept.sheet)) root.adoptedStyleSheets.push(kept.sheet);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|IFRAME)$/i.test(node.tagName)) return NodeFilter.FILTER_REJECT;
      // Visibility is checked on the text's parent below. Checking every
      // table, row and cell too makes long pages stall on slower browsers.
      // Hidden parents can also have descendants that restore visibility.
      return NodeFilter.FILTER_ACCEPT;
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Element) { if (node.shadowRoot) read(node.shadowRoot); continue; }
      const words = node as Text;
      if (!words.data || !words.parentElement?.checkVisibility({ visibilityProperty: true })) continue;
      const block = blockOf(words.parentElement);
      if (block !== before) text += '\n';
      before = block;
      nodes.push(words);
      starts.push(text.length);
      text += words.data.replace(/\s/g, ' ');
    }
  };

  for (const name of ['ri-find', 'ri-find-at']) CSS.highlights.delete(name);
  const kept: Kept = page[KEPT] ??= { sheet: new CSSStyleSheet(), node: null, offset: 0 };
  if (!words.trim()) { kept.node = null; return { at: 0, of: 0 }; }
  if (!kept.sheet.cssRules.length) kept.sheet.replaceSync('::highlight(ri-find){background-color:#ffe27a;color:#000}::highlight(ri-find-at){background-color:#ff9a3d;color:#000}');
  read(document);
  const pattern = new RegExp(words.trim().split(/\s+/).map(word => word.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join(' +'), 'giu');
  const matches = [...text.matchAll(pattern)].map(match => ({ from: match.index, to: match.index + match[0].length }));
  if (!matches.length) { kept.node = null; return { at: 0, of: 0 }; }

  /** The text a place in all of it belongs to. */
  const nodeAt = (place: number) => {
    let low = 0, high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= place) low = middle; else high = middle - 1; }
    return low;
  };
  const rangeOf = ({ from, to }: { from: number; to: number }) => {
    const range = document.createRange();
    const first = nodeAt(from), last = nodeAt(to - 1);
    range.setStart(nodes[first], from - starts[first]);
    range.setEnd(nodes[last], to - starts[last]);
    return range;
  };

  const was = kept.node ? nodes.indexOf(kept.node) : -1;
  const place = was < 0 ? -1 : starts[was] + kept.offset;
  let index: number;
  if (place < 0) {
    // From what's on the screen on, as a browser does.
    index = matches.findIndex(match => rangeOf(match).getBoundingClientRect().bottom > 0);
  } else if (step === 'previous') index = matches.findLastIndex(({ from }) => from < place);
  else index = matches.findIndex(({ from }) => (step === 'next' ? from > place : from >= place));
  if (index < 0) index = step === 'previous' ? matches.length - 1 : 0;

  const at = rangeOf(matches[index]);
  kept.node = at.startContainer as Text;
  kept.offset = at.startOffset;
  // Marking many thousands would hold up the page.
  CSS.highlights.set('ri-find', new Highlight(...matches.slice(Math.max(0, index - 1_000), index + 1_000).map(rangeOf)));
  const one = new Highlight(at);
  one.priority = 1;
  CSS.highlights.set('ri-find-at', one);

  // The bar they type in covers the top of the page.
  const seen = () => { const box = at.getBoundingClientRect(); return box.top >= 64 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth; };
  if (!seen()) at.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  // A long paragraph's middle isn't where the words are.
  if (!seen()) { const box = at.getBoundingClientRect(); scrollBy({ top: box.top - innerHeight / 2, behavior: 'instant' }); }
  return { at: index + 1, of: matches.length };
}

/** An expression to evaluate in the page. No words takes the marks away. */
export const findWords = (words: string, step: FindStep): string => `(${findInPage.toString()})(${JSON.stringify(words)}, ${JSON.stringify(step)})`;
