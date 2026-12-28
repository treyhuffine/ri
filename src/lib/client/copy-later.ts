/**
 * Copy text that's still on its way. A browser only lets a page write the
 * clipboard right after a click or key, so this claims it now and fills it in.
 * Nothing is copied when the text turns out empty.
 */
export async function copyLater(text: Promise<string>): Promise<boolean> {
  const filled = text.then(value => { if (!value) throw new Error('Nothing to copy'); return value; });
  filled.catch(() => {});
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': filled.then(value => new Blob([value], { type: 'text/plain' })) })]);
      return true;
    } catch { /* not allowed here, or nothing to copy */ }
  }
  const value = await filled.catch(() => '');
  if (!value) return false;
  // Over plain HTTP there's no clipboard to write to, only a copy event to answer.
  const answer = (event: ClipboardEvent) => { event.clipboardData?.setData('text/plain', value); event.preventDefault(); event.stopImmediatePropagation(); };
  document.addEventListener('copy', answer, { capture: true, once: true });
  try { return document.execCommand('copy'); }
  finally { document.removeEventListener('copy', answer, { capture: true }); }
}
