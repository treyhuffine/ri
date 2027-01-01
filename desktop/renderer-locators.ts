import type { Page } from 'playwright-core';

/** The visible note title, including the retained editor under a modal's aria-hidden. */
export function noteTitleField(page: Page) {
  return page.getByRole('textbox', { name: 'Note title', exact: true, includeHidden: true })
    .filter({ visible: true });
}

/** The title of a note just opened, once it can be typed in. Opening a note puts the cursor in
 * its text a moment after the title shows, and a title filled before that is typed into the text. */
export async function openedNoteTitle(page: Page) {
  const title = noteTitleField(page);
  await title.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('rich-editor-body'));
  return title;
}

/** A page's document chat can be docked or folded behind its chat button. */
export async function openNoteChat(page: Page) {
  const composer = page.locator('[aria-label="Chat about this note"] [contenteditable="true"][aria-label]').filter({ visible: true });
  const toggle = page.getByRole('button', { name: 'Toggle AI chat', exact: true });
  if (await toggle.isVisible() && !await page.getByRole('button', { name: 'Close chat', exact: true }).isVisible()) await toggle.click();
  await composer.waitFor();
  return composer;
}

/** The current installation's channel, distinguished from other Test actions. */
export function desktopChannelTestButton(page: Page) {
  return page.locator('[data-slot="card"]', {
    has: page.getByText(/^This desktop app(?: · \d+ events)?$/),
  })
    .getByRole('button', { name: 'Test', exact: true });
}
