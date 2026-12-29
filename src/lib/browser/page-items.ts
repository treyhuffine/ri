/**
 * What's on a page, for someone pointing at part of it: the outline under
 * their pointer, and the words that tell an agent which thing they meant.
 * Expressions to evaluate in the page. The Home and the desktop app use the
 * same ones.
 */

export interface PageItem { x: number; y: number; width: number; height: number; label: string }
export interface PageItems { url: string; title: string; width: number; height: number; items: PageItem[] }
export interface PageArea { x: number; y: number; width: number; height: number }
/** What they picked, in the person's words and in the agent's. */
export interface PickedItem { title: string; text: string }

/** Where the page keeps what was found until one is picked. Weak, so a page can still let go of it. */
const FOUND = 'Symbol.for("ri.items")';

/** What a thing is called and what it is, the way someone would say it. */
const WORDS = `
  const KINDS = { A: 'link', BUTTON: 'button', SUMMARY: 'button', SELECT: 'list', TEXTAREA: 'field', IMG: 'image', SVG: 'image', CANVAS: 'drawing', VIDEO: 'video', P: 'text', LI: 'item', TR: 'row', TD: 'cell', TH: 'cell', TABLE: 'table', FORM: 'form', NAV: 'menu', HEADER: 'header', FOOTER: 'footer', IFRAME: 'frame' };
  const ROLES = { button: 'button', link: 'link', tab: 'tab', menuitem: 'menu item', checkbox: 'checkbox', radio: 'option', switch: 'switch', textbox: 'field', combobox: 'field', dialog: 'dialog', img: 'image', row: 'row', cell: 'cell', heading: 'heading' };
  const INPUTS = { checkbox: 'checkbox', radio: 'option', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file field', color: 'color' };
  const tagOf = el => el.tagName.toUpperCase();
  const kindOf = el => ROLES[el.getAttribute('role')] ?? (tagOf(el) === 'INPUT' ? INPUTS[el.type] ?? 'field' : /^H[1-6]$/.test(tagOf(el)) ? 'heading' : KINDS[tagOf(el)] ?? 'part');
  const tidy = (text, most) => { const line = (text ?? '').replace(/\\s+/g, ' ').trim(); return line.length > most ? line.slice(0, most - 1).trimEnd() + '…' : line; };
  const firstLine = el => tidy((el.innerText ?? '').split('\\n').find(line => line.trim()), 60);
  // Never what someone typed.
  const nameOf = el => {
    // The words on it are what a person would call it.
    if (el.matches('a,button,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"]') && firstLine(el)) return firstLine(el);
    const by = el.getAttribute('aria-labelledby');
    const named = el.getAttribute('aria-label') || (by && by.split(/\\s+/).map(id => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')) || el.getAttribute('alt') || el.labels?.[0]?.innerText || el.getAttribute('placeholder');
    if (named) return tidy(named, 60);
    if (tagOf(el) === 'INPUT') return ['button', 'submit', 'reset'].includes(el.type) ? tidy(el.value, 60) : tidy(el.name, 60);
    if (['SELECT', 'TEXTAREA', 'IFRAME', 'TABLE', 'FORM'].includes(tagOf(el))) return tidy(el.getAttribute('title') || el.getAttribute('name'), 60);
    return firstLine(el) || tidy(el.getAttribute('title') || el.querySelector?.('img[alt],svg[aria-label]')?.getAttribute('alt'), 60);
  };`;

/** Everything on screen someone could point at, biggest first, with its place and a name for it. */
export const FIND_ITEMS = `(() => {${WORDS}
  const width = innerWidth, height = innerHeight, items = [], found = [];
  // One thing to a person, whatever it's made of.
  const whole = 'a[href],button,select,textarea,input,svg,video,canvas,img,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"]';
  const look = (root, dx, dy) => {
    for (const el of root.children ?? []) {
      if (items.length >= 2500) return;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (style.display === 'none') continue;
      const atomic = el.matches(whole);
      const x = box.left + dx, y = box.top + dy;
      const seen = box.width >= 4 && box.height >= 4 && x < width && y < height && x + box.width > 0 && y + box.height > 0;
      // Words inside a sentence belong to it, unless they do something.
      if (seen && style.visibility !== 'hidden' && style.opacity !== '0' && (atomic || style.display !== 'inline') && !['HTML', 'BODY', 'THEAD', 'TBODY', 'TFOOT'].includes(tagOf(el))) {
        const inside = el.ownerDocument.defaultView;
        const top = (el.getRootNode().elementFromPoint ? el.getRootNode() : el.ownerDocument).elementFromPoint(
          (Math.max(0, box.left) + Math.min(inside.innerWidth, box.right)) / 2, (Math.max(0, box.top) + Math.min(inside.innerHeight, box.bottom)) / 2);
        // Behind something else, such as a dialog.
        if (!top || top === el || el.contains(top) || top.contains(el)) {
          items.push({ x: Math.round(x), y: Math.round(y), width: Math.round(box.width), height: Math.round(box.height), label: tidy([nameOf(el), kindOf(el) === 'part' ? '' : kindOf(el)].filter(Boolean).join(' '), 48) });
          found.push(new WeakRef(el));
        }
      }
      if (el.tagName === 'IFRAME') { try { if (el.contentDocument?.body) look(el.contentDocument.body, dx + box.left, dy + box.top); } catch {} continue; }
      if (atomic) continue;
      if (el.shadowRoot) look(el.shadowRoot, dx, dy);
      look(el, dx, dy);
    }
  };
  look(document.body ?? document.documentElement, 0, 0);
  Object.defineProperty(globalThis, ${FOUND}, { value: { found, items }, configurable: true, enumerable: false });
  return { url: location.href, title: document.title, width, height, items };
})()`;

/** What one of them is, for an agent that has to find it again, in the page or in its code. Null when it's gone. */
export const describeItem = (index: number) => `(() => {${WORDS}
  const kept = globalThis[${FOUND}];
  const el = kept?.found[${Number(index)}]?.deref();
  if (!el?.isConnected) return null;
  const doc = el.getRootNode();
  const only = selector => { try { const all = doc.querySelectorAll(selector); return all.length === 1 && all[0] === el; } catch { return false; } };
  const quote = value => JSON.stringify(value);
  const pathTo = () => {
    if (el.id && only('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    const tag = el.tagName.toLowerCase();
    for (const name of ['data-testid', 'data-test', 'aria-label', 'name', 'href', 'alt']) {
      const value = el.getAttribute(name);
      if (value && value.length <= 80 && only(tag + '[' + name + '=' + quote(value) + ']')) return tag + '[' + name + '=' + quote(value) + ']';
    }
    const steps = [];
    for (let at = el; at?.parentElement && steps.length < 8; at = at.parentElement) {
      if (at !== el && at.id) { steps.unshift('#' + CSS.escape(at.id)); break; }
      const same = [...at.parentElement.children].filter(other => other.tagName === at.tagName);
      steps.unshift(at.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(at) + 1) + ')' : ''));
      if (only(steps.join(' > '))) break;
    }
    return steps.join(' > ');
  };
  // Which of the app's own components drew it, when it's a build that still has their names.
  const components = [];
  try {
    const key = Object.keys(el).find(name => name.startsWith('__reactFiber$'));
    for (let at = key && el[key]; at && components.length < 4; at = at.return) {
      const type = at.type?.render ?? at.type?.type ?? at.type;
      const name = typeof type === 'function' || typeof type === 'object' ? type?.displayName || type?.name : '';
      if (/^[A-Z][A-Za-z0-9]{2,}$/.test(name ?? '') && components.at(-1) !== name) components.push(name);
    }
  } catch {}
  const text = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tagOf(el)) ? '' : tidy(el.innerText, 400);
  return { kind: kindOf(el), name: nameOf(el), tag: el.tagName.toLowerCase(), selector: pathTo(), components, text };
})()`;

/** What describeItem gives back. */
export interface ItemDetails { kind: string; name: string; tag: string; selector: string; components: string[]; text: string }

/**
 * Nothing on a page can put a reference of Ri's into someone's message, or a
 * line of its own.
 */
const plain = (text: string, most: number) => {
  const line = text.replace(/[\s\u2028\u2029]+/g, ' ').replace(/\[{2,}/g, '((').replace(/\]{2,}/g, '))').trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};
const onPage = ({ url, title }: Pick<PageItems, 'url' | 'title'>) => `the page ${title ? `"${plain(title, 100)}" ` : ''}(${plain(url, 500)})`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function pickedItem(page: Pick<PageItems, 'url' | 'title'>, item: PageItem, details: ItemDetails | null): PickedItem {
  if (!details) return { title: capital(plain(item.label, 40)) || 'Part of the page', text: `${item.label ? `"${plain(item.label, 60)}"` : 'A part'} on ${onPage(page)}.` };
  const name = plain(details.name, 60);
  const kind = plain(details.kind, 20);
  const text = plain(details.text, 400);
  return {
    title: name ? plain(kind === 'part' || kind === 'text' ? name : `${name} ${kind}`, 40) : kind === 'part' ? 'Part of the page' : capital(kind),
    text: [
      `The ${kind}${name ? ` "${name}"` : ''} on ${onPage(page)}.`,
      `Selector: ${plain(details.selector, 300)}`,
      details.components.length ? `React components: ${details.components.map(component => plain(component, 60)).join(' in ')}` : '',
      text && text !== name ? `Text: "${text}"` : '',
    ].filter(Boolean).join('\n'),
  };
}

/** Nothing in particular: all of what's on screen. */
export function pickedPage(page: PageItems): PickedItem {
  return { title: plain(page.title, 40) || 'The page', text: `${capital(onPage(page))}.` };
}

export function pickedArea(page: PageItems, area: PageArea): PickedItem {
  const inside = page.items.filter(item => item.x >= area.x - 2 && item.y >= area.y - 2 && item.x + item.width <= area.x + area.width + 2 && item.y + item.height <= area.y + area.height + 2);
  const names = named(inside);
  return {
    title: page.title ? plain(`Part of ${page.title}`, 40) : 'Part of the page',
    text: [`The outlined part of ${onPage(page)}, ${area.width} by ${area.height} pixels.`, names && `In it: ${names}`].filter(Boolean).join('\n'),
  };
}

/** How far beside a thing a line still means it. A line under some words is about the words. */
const NEAR = 8;

/** What a line goes around, or else what it runs over, in the order it gets there. */
function under(stroke: ReadonlyArray<{ x: number; y: number }>, page: PageItems): PageItem[] {
  // What holds everything isn't what they mean.
  const things = page.items.filter(({ label, width, height }) => label && width * height < (page.width * page.height) / 2);
  const xs = stroke.map(({ x }) => x), ys = stroke.map(({ y }) => y);
  const across = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const [first, last] = [stroke[0], stroke[stroke.length - 1]];
  // Nobody closes a circle exactly.
  if (across > 3 * NEAR && Math.hypot(last.x - first.x, last.y - first.y) < across / 3) {
    const within = (x: number, y: number) => stroke.reduce((inside, a, index) => {
      const b = stroke[(index + 1) % stroke.length];
      return (a.y > y) !== (b.y > y) && x < a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y) ? !inside : inside;
    }, false);
    const inside = things.filter(item => within(item.x + item.width / 2, item.y + item.height / 2));
    if (inside.length) return inside;
  }
  // The smallest thing at each point. Whatever it's part of is around it.
  things.sort((a, b) => a.width * a.height - b.width * b.height);
  const touched = new Set<PageItem>();
  for (const { x, y } of stroke) {
    const thing = things.find(item => x >= item.x - NEAR && y >= item.y - NEAR && x <= item.x + item.width + NEAR && y <= item.y + item.height + NEAR);
    if (thing) touched.add(thing);
  }
  return [...touched];
}

const named = (items: PageItem[]) => {
  const listed: string[] = [];
  for (const name of new Set(items.map(({ label }) => plain(label, 48)).filter(Boolean))) if (listed.join(', ').length + name.length < 400) listed.push(name);
  return listed.join(', ');
};

/** What they drew over. The picture beside it has the lines, and this has what was under them. */
export function pickedDrawing(page: PageItems, strokes: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): PickedItem {
  const names = named(strokes.flatMap(stroke => under(stroke, page)));
  return {
    title: page.title ? plain(`Drawing on ${page.title}`, 40) : 'Drawing on the page',
    text: [`I drew on ${onPage(page)}. The blue lines in the picture are mine.`, names && `Under them: ${names}`].filter(Boolean).join('\n'),
  };
}

/** A moment of a recording: its start, a click by someone, or its end. */
export interface RecordedMoment { kind: 'start' | 'person' | 'agent' | 'end'; at: number; url: string; title: string }

/** What an agent is told about a recording. The picture beside it shows the same moments, numbered. */
export function recordedPage(seconds: number, moments: RecordedMoment[], total: number): PickedItem {
  const time = (at: number) => `${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, '0')}`;
  const what = { start: 'The start', person: 'I clicked', agent: 'The agent clicked', end: 'The end' };
  return {
    title: `Recording ${time(seconds)}`,
    text: [
      `A recording of the browser, ${time(seconds)} long. The picture beside the video shows these moments of it, numbered. A blue circle is where the click was, just before the page reacted.`,
      ...moments.map((moment, index) => `${index + 1}. ${time(moment.at)} ${what[moment.kind]}${moment.url === moments[index - 1]?.url ? '' : `, on ${onPage(moment)}`}`),
      total > moments.length ? `${total - moments.length} more clicks aren't in the picture.` : '',
    ].filter(Boolean).join('\n'),
  };
}
