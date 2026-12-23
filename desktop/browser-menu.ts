/** The menu under the right button on a page, the way a browser has it. */
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';

export interface PageMenuActions {
  platform: NodeJS.Platform;
  canGoBack: boolean;
  canGoForward: boolean;
  back: () => void;
  forward: () => void;
  reload: () => void;
  open: (url: string) => void;
  search: (text: string) => void;
  copy: (text: string) => void;
  copyImage: () => void;
  save: (url: string) => void;
  replace: (word: string) => void;
  learn: (word: string) => void;
  look: () => void;
  print: () => void;
  inspect: () => void;
}

type Params = Pick<ContextMenuParams, 'linkURL' | 'srcURL' | 'mediaType' | 'selectionText' | 'isEditable' | 'editFlags' | 'misspelledWord' | 'dictionarySuggestions'>;

export function pageMenu(params: Params, actions: PageMenuActions): MenuItemConstructorOptions[] {
  const { linkURL, srcURL, mediaType, isEditable, editFlags, misspelledWord, dictionarySuggestions } = params;
  const selected = params.selectionText.trim();
  const groups: MenuItemConstructorOptions[][] = [];
  if (misspelledWord) groups.push([
    ...dictionarySuggestions.slice(0, 5).map(word => ({ label: word, click: () => actions.replace(word) })),
    { label: 'Add to Dictionary', click: () => actions.learn(misspelledWord) },
  ]);
  if (/^https?:/i.test(linkURL)) groups.push([
    { label: 'Open Link in New Tab', click: () => actions.open(linkURL) },
    { label: 'Copy Link', click: () => actions.copy(linkURL) },
    { label: 'Download Linked File', click: () => actions.save(linkURL) },
  ]);
  else if (/^mailto:/i.test(linkURL)) groups.push([{ label: 'Copy Email Address', click: () => actions.copy(decode(linkURL.slice(7).split('?')[0])) }]);
  if (mediaType === 'image' && srcURL) groups.push([
    { label: 'Copy Image', click: actions.copyImage },
    { label: 'Save Image', click: () => actions.save(srcURL) },
    ...(/^https?:/i.test(srcURL) ? [{ label: 'Open Image in New Tab', click: () => actions.open(srcURL) }] : []),
  ]);
  if (selected && !isEditable) {
    const short = selected.length > 24 ? `${selected.slice(0, 24).trimEnd()}…` : selected;
    groups.push([
      ...(actions.platform === 'darwin' ? [{ label: `Look Up “${short}”`, click: actions.look }] : []),
      { label: `Search Google for “${short}”`, click: () => actions.search(selected.slice(0, 1_000)) },
    ]);
  }
  if (isEditable) groups.push([
    { role: 'undo', enabled: editFlags.canUndo }, { role: 'redo', enabled: editFlags.canRedo }, { type: 'separator' },
    { role: 'cut', enabled: editFlags.canCut }, { role: 'copy', enabled: editFlags.canCopy }, { role: 'paste', enabled: editFlags.canPaste }, { role: 'selectAll', enabled: editFlags.canSelectAll },
  ]);
  else if (selected) groups.push([{ role: 'copy' }]);
  if (!groups.length) groups.push([
    { label: 'Back', enabled: actions.canGoBack, click: actions.back },
    { label: 'Forward', enabled: actions.canGoForward, click: actions.forward },
    { label: 'Reload', click: actions.reload }, { type: 'separator' },
    { label: 'Print…', click: actions.print },
  ]);
  groups.push([{ label: 'Inspect', click: actions.inspect }]);
  return groups.flatMap((group, index) => (index ? [{ type: 'separator' as const }, ...group] : group));
}

const decode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
