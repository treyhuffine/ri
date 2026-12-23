/** Small read-only questions the live view asks a page, as expressions to evaluate in it. */

/**
 * Where typing goes and where a pointer becomes a hand. A phone needs the
 * first before it will open its keyboard, and a remote page can't set the
 * person's cursor itself.
 */
export const READ_SPOTS = `(() => {
  const width = innerWidth, height = innerHeight, spots = [];
  const plain = ['button','submit','reset','checkbox','radio','range','color','file','image','hidden'];
  const look = (root, dx, dy) => {
    for (const el of root.querySelectorAll('input,textarea,select,[contenteditable],[role="textbox"],a[href],button,summary,label,[role="button"],[role="link"],[role="tab"],[role="menuitem"],iframe')) {
      if (spots.length >= 400) return;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || box.right + dx < 0 || box.bottom + dy < 0 || box.left + dx > width || box.top + dy > height) continue;
      if (el.tagName === 'IFRAME') {
        try { if (el.contentDocument) look(el.contentDocument, dx + box.left, dy + box.top); } catch {}
        continue;
      }
      const field = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !plain.includes(el.type)) || el.isContentEditable || el.getAttribute('role') === 'textbox';
      const list = el.tagName === 'SELECT' && !el.multiple && el.size <= 1 && !el.disabled;
      if (!field && !list && getComputedStyle(el).cursor !== 'pointer') continue;
      spots.push({ kind: field ? 'field' : list ? 'list' : 'link', x: Math.round(box.left + dx), y: Math.round(box.top + dy), width: Math.round(box.width), height: Math.round(box.height) });
    }
  };
  look(document, 0, 0);
  return { width, height, spots };
})()`;

/** The dropdown at a point, through frames of the same site. */
export const findList = (x: number, y: number) => `(() => {
  let x = ${Number(x)}, y = ${Number(y)}, doc = document;
  for (;;) {
    let el = doc.elementFromPoint(x, y);
    while (el?.shadowRoot?.elementFromPoint(x, y) && el.shadowRoot.elementFromPoint(x, y) !== el) el = el.shadowRoot.elementFromPoint(x, y);
    let inner = null;
    try { inner = el?.tagName === 'IFRAME' ? el.contentDocument : null; } catch {}
    if (!inner) return el?.closest('select') ?? null;
    const box = el.getBoundingClientRect();
    x -= box.left; y -= box.top; doc = inner;
  }
})()`;

/** What it offers. Chromium draws that list outside the page, where no picture of the page has it. */
export const READ_LIST = `function () {
  const list = this;
  list.focus();
  return { selected: list.selectedIndex, options: [...list.options].slice(0, 1000).map((option, index) => ({
    index, label: (option.label || option.text).slice(0, 200), group: option.parentElement?.tagName === 'OPTGROUP' ? option.parentElement.label.slice(0, 200) : null,
    disabled: option.disabled || option.parentElement?.disabled === true,
  })).filter((option, index) => !list.options[index].hidden) };
}`;

/** Choose one, telling the page the way a person choosing it would. */
export const CHOOSE_FROM_LIST = `function (index) {
  const list = this;
  if (!list.isConnected || !list.options[index] || list.options[index].disabled) return false;
  if (list.selectedIndex === index) return true;
  list.selectedIndex = index;
  for (const type of ['input', 'change']) list.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' }));
  return true;
}`;

/** What's under files that were let go here. */
export const findUnder = (x: number, y: number) => `document.elementFromPoint(${Number(x)}, ${Number(y)}) ?? document.documentElement`;

/** Where in it that was, from its corner. */
export const PLACE_IN = `function (x, y) {
  const box = this.getBoundingClientRect();
  return { x: x - box.left, y: y - box.top };
}`;

/** Where that is now. The page may have scrolled, or be another size, by the time the files are here. */
export const PLACE_NOW = `function (x, y) {
  if (!this.isConnected) return null;
  let box = this.getBoundingClientRect();
  const at = () => ({ x: Math.round(box.left + Math.min(x, box.width - 1)), y: Math.round(box.top + Math.min(y, box.height - 1)) });
  const { x: left, y: top } = at();
  if (left < 0 || top < 0 || left >= innerWidth || top >= innerHeight) { this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); box = this.getBoundingClientRect(); }
  return at();
}`;

/** The selected text, in a field or on the page. Never a password. */
export const READ_SELECTION = `(() => {
  let doc = document, el = doc.activeElement;
  for (;;) {
    if (el?.shadowRoot?.activeElement) { el = el.shadowRoot.activeElement; continue; }
    let inner = null;
    try { inner = el?.tagName === 'IFRAME' ? el.contentDocument : null; } catch {}
    if (!inner) break;
    doc = inner; el = doc.activeElement;
  }
  if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA') {
    if (el.type === 'password') return '';
    try { if (el.selectionStart !== el.selectionEnd) return el.value.slice(el.selectionStart, el.selectionEnd); } catch {}
  }
  return String(doc.getSelection() ?? '');
})()`;

/** The page's icon, or where a site keeps one when it doesn't say. */
export const READ_ICON_URL = `(() => {
  const links = [...document.querySelectorAll('link[rel~="icon"],link[rel="shortcut icon"]')].filter(link => link.href);
  const best = links.find(link => /svg/.test(link.type) || /32x32/.test(link.sizes?.value)) ?? links[0];
  return best?.href ?? new URL('/favicon.ico', location.href).href;
})()`;
