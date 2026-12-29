/** Build-only adapter for the HTML a handoff saved: the gallery has no route to serve it from. */
export * from '../../../lib/attachments/view';
import { galleryDocumentUrl } from './folder-source';
import { HANDOFF_HTML } from './fixtures';

export function savedHtmlPreviewUrl(_resultId: string, fileName: string, theme: 'light' | 'dark') {
  if (fileName !== HANDOFF_HTML.fileName) throw new Error('No gallery document was saved under this name');
  return galleryDocumentUrl(theme);
}
