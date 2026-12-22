/** Why a page couldn't be opened, in words. Chromium's own error page isn't part of Electron, so a failed page is blank. */
export function pageFailure(code: number, url: string): { title: string; detail: string } {
  const host = (() => { try { return new URL(url).host; } catch { return 'This site'; } })();
  if (code === -106 || code === -21) return { title: 'You\'re offline', detail: 'This page opens once this computer is back online.' };
  if (code === -105 || code === -137) return { title: `Can't find ${host}`, detail: 'Check the address for a typo.' };
  if (code === -102) return { title: `${host} refused to connect`, detail: 'It may be down, or not running.' };
  if (code === -7 || code === -118) return { title: `${host} took too long to answer`, detail: 'Try again in a moment.' };
  if (code <= -200 && code > -300) return { title: 'This connection isn\'t private', detail: `${host} couldn't prove who it is, so the page wasn't opened.` };
  if (code === -310) return { title: 'This page didn\'t open', detail: `${host} kept sending the browser in circles.` };
  return { title: 'This page didn\'t open', detail: `${host} didn't answer as it should.` };
}

/** Schemes no page should start another program with. The first list is Chrome's own. */
const NEVER_OPENED = new Set([
  'afp', 'data', 'disk', 'disks', 'file', 'hcp', 'ie.http', 'javascript', 'mk', 'ms-help', 'nntp', 'res', 'shell', 'vbscript', 'view-source', 'vnd.ms.radio',
  'ms-msdt', 'ms-officecmd', 'search-ms', 'search', 'about', 'blob', 'chrome', 'devtools', 'ri', 'smb', 'filesystem', 'http', 'https', 'ws', 'wss',
]);

/** A link to another app, like `zoommtg:`, that the person can be asked about. */
export function appLink(url: string): string | null {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1].toLowerCase();
  return scheme && url.length <= 8192 && !NEVER_OPENED.has(scheme) ? scheme : null;
}
