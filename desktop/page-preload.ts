import { webFrame } from 'electron';
import { WITHOUT_PASSKEYS } from '../src/lib/browser/passkeys';

// Runs in every web page and frame before the page's own code, so one that asks
// for a passkey as it opens hears the same as one that asks later. The page
// gets nothing of Ri's here. Windows asks for passkeys by itself.
if (process.platform !== 'win32') void webFrame.executeJavaScript(WITHOUT_PASSKEYS).catch(() => {});
