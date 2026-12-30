/** Whether a port answers with a web page, and what the page calls itself. */
import http from 'node:http';
import https from 'node:https';

export interface LocalPage {
  /** `http://localhost:3000/`, or https when that's all it speaks. */
  url: string;
  title: string | null;
}

/** A page's title is near its top, and nothing after it matters here. */
const MOST = 128 * 1024;
/** Long enough for a server that builds its first page when it's asked for. */
const WAIT_MS = 15_000;

interface Answer { status: number; type: string; location: string | null; body: string }

/** Only ever asks this computer, so a certificate it made for itself is fine. */
function get(url: URL): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const request = (secure ? https : http).get(url, { headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Ri' }, agent: false, ...(secure ? { rejectUnauthorized: false } : {}) }, response => {
      const type = String(response.headers['content-type'] ?? '');
      let body = '';
      const done = () => { clearTimeout(timer); resolve({ status: response.statusCode ?? 0, type, location: response.headers.location ?? null, body }); request.destroy(); };
      if (!/html/i.test(type)) return done();
      response.setEncoding('utf8');
      response.on('data', (part: string) => { body += part; if (body.length > MOST || /<\/title>/i.test(body)) done(); });
      response.on('end', done);
      response.on('error', done);
    });
    // One that sends a page a little at a time never goes quiet, so this counts the whole answer.
    const timer = setTimeout(() => request.destroy(new Error('No answer in time')), WAIT_MS);
    request.on('error', error => { clearTimeout(timer); reject(error); });
  });
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', middot: '·', bull: '•', copy: '©' };
const point = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');

export function titleOf(html: string): string | null {
  const text = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name) => (decimal ? point(Number(decimal)) : hex ? point(parseInt(hex, 16)) : NAMED[name.toLowerCase()] ?? whole))
    .replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 200) : null;
}

/** A page someone would open: one that's there, one that wants a sign-in, or one that broke. Not a server saying there's nothing at `/`. */
const isPage = ({ status, type }: Answer) => /html/i.test(type) && (status < 400 || status >= 500 || status === 401 || status === 403);

/** Null when there's no page there. Throws when it can't tell yet, such as a server still building its first one. */
export async function readLocalPage(port: number): Promise<LocalPage | null> {
  const start = await get(new URL(`http://localhost:${port}/`)).then(answer => ({ url: new URL(`http://localhost:${port}/`), answer }), async (error: NodeJS.ErrnoException) => {
    // Hung up on or answered in another language: it may only speak https.
    if (error.code !== 'ECONNRESET' && !error.code?.startsWith('HPE_')) throw error;
    const url = new URL(`https://localhost:${port}/`);
    return { url, answer: await get(url).catch(() => null) };
  });
  let { answer } = start;
  let at = start.url;
  for (let hops = 0; answer && answer.status >= 300 && answer.status < 400 && answer.location && hops < 4; hops++) {
    const next = URL.canParse(answer.location, at) ? new URL(answer.location, at) : null;
    // It sends people somewhere else to sign in. That's an app, and where it goes isn't asked from here.
    if (!next || next.origin !== start.url.origin) return { url: start.url.href, title: null };
    at = next;
    answer = await get(next);
  }
  return answer && isPage(answer) ? { url: start.url.href, title: titleOf(answer.body) } : null;
}
