/** What importing does to the sign-ins that are here already. */
import { expect, it } from 'vitest';
import { cookieKey, type JarCookie } from '../sign-ins/model';
import { fromRaw } from '../sign-ins/jar';
import { giveSignIns } from './give';

/** `domain name=value`. In front, `~` is one a site's scripts can read, `-` one that ends with the browser, and `!` one that's over in 8 hours. */
function made(text: string): JarCookie {
  const [, open, ends, domain, name, value] = /^(~?)([-!]?)(\S+) ([^=]+)=(.*)$/.exec(text)!;
  return { name, value, domain, path: '/', expires: ends === '-' ? null : ends ? Math.round(Date.now() / 1000) + 8 * 3600 : 4_000_000_000, httpOnly: !open, secure: true, sameSite: null, partition: null };
}

/** A browser that has these, and what it has once the other one's are in. */
async function after(here: string[], theirs: string[], site?: string): Promise<{ given: number; now: string[] }> {
  const jar = new Map(here.map(made).map(cookie => [cookieKey(cookie), cookie]));
  const given = await giveSignIns({
    read: async () => [...jar.values()].map(cookie => ({ ...cookie, expires: cookie.expires ?? -1, session: cookie.expires === null, sameSite: undefined, partitionKey: undefined })),
    write: async cookies => {
      if (cookies.length > 1 && cookies.some(cookie => (cookie as { value: string }).value === 'refused')) throw new Error('Invalid cookie fields');
      for (const cookie of cookies.map(raw => fromRaw({ expires: -1, session: false, ...raw } as never))) {
        if (cookie.value === 'refused') throw new Error('Invalid cookie fields');
        if (cookie.expires === 1) jar.delete(cookieKey(cookie)); else jar.set(cookieKey(cookie), cookie);
      }
    },
  }, theirs.map(made), { browser: 'Chrome', site });
  return { given, now: [...jar.values()].map(({ domain, name, value }) => `${domain} ${name}=${value}`).sort() };
}

it('replaces who was signed in, all over the site and nowhere else', async () => {
  expect(await after(
    ['.northwind.example sid=Robin', 'app.northwind.example seat=4', '.other.example sid=Robin'],
    ['.northwind.example sid=Sam', 'mail.northwind.example box=1'],
  )).toEqual({ given: 2, now: ['.northwind.example sid=Sam', '.other.example sid=Robin', 'mail.northwind.example box=1'] });
});

it('signs in where they had only looked around here', async () => {
  expect((await after(['.northwind.example visit=a'], ['.northwind.example visit=b', '.northwind.example sid=Robin'])).now).toEqual(['.northwind.example sid=Robin', '.northwind.example visit=b']);
});

it('never signs them out where the other browser only looked around', async () => {
  const here = ['.northwind.example sid=Robin', '.northwind.example visit=a', '~.pages.example sb-x-auth-token=Robin', '~.pages.example theme=dark'];
  const { given, now } = await after(here, ['.northwind.example visit=b', '~.pages.example theme=light', '.new.example sid=Robin']);
  expect(given).toBe(1);
  expect(now).toEqual(['.new.example sid=Robin', ...here.map(text => text.replace('~', ''))].sort());
});

it('takes another account from a browser that was closed when they ask for that site, though it has fewer cookies for it by then', async () => {
  expect((await after(['.northwind.example sid=Robin', '-.northwind.example visit=a'], ['.northwind.example sid=Sam'], 'northwind.example')).now).toEqual(['.northwind.example sid=Sam']);
});

// Microsoft after "No" to "Stay signed in?", a work sign-in for the day, and either on a site first opened weeks ago.
it.each([
  [['.northwind.example fpc=a', '-.northwind.example ESTSAUTH=Robin']],
  [['.northwind.example fpc=a', '!.northwind.example sid=Robin']],
  [['!.northwind.example fpc=a', '-.northwind.example ESTSAUTH=Robin']],
])('keeps a short sign-in when they bring in everything from a browser that only looked around: %j', async here => {
  expect(await after(here, ['.northwind.example fpc=b', '.other.example sid=Sam'])).toEqual({ given: 1, now: [...here.map(text => text.replace(/^[-!]/, '')), '.other.example sid=Sam'].sort() });
});

it('takes a sign-in from there over what a sign-in page left here', async () => {
  const theirs = ['.northwind.example fpc=b', '.northwind.example user_session=Sam'];
  expect((await after(['.northwind.example fpc=a', '-.northwind.example _gh_sess=a', '!.northwind.example step=1', '!.northwind.example nonce=1'], theirs)).now).toEqual(theirs);
});

it('says so when that\'s the one site they asked for', async () => {
  await expect(after(['.northwind.example sid=Robin', '.northwind.example visit=a'], ['.northwind.example visit=b'], 'northwind.example'))
    .rejects.toThrow('You aren\'t signed in to northwind.example in Chrome, or only until you close it. Your sign-in here stays as it is.');
});

it('keeps who was signed in when the browser won\'t take all of the other one', async () => {
  // Half of each would be nobody, or both.
  const here = ['.northwind.example sid=Robin', '.northwind.example visit=a', 'app.northwind.example seat=4', '.other.example sid=Robin'];
  expect(await after(here, ['.northwind.example sid=refused', '.northwind.example team=9', 'app.northwind.example seat=5', '.other.example sid=Sam']))
    .toEqual({ given: 1, now: ['.northwind.example sid=Robin', '.northwind.example visit=a', '.other.example sid=Sam', 'app.northwind.example seat=4'] });
  // One that says nothing of who they are doesn't matter.
  expect(await after(['.northwind.example sid=Robin'], ['.northwind.example sid=Sam', '~.northwind.example theme=refused'])).toEqual({ given: 1, now: ['.northwind.example sid=Sam'] });
});

it('says so when the browser takes none of it', async () => {
  await expect(after(['.northwind.example sid=Robin'], ['.northwind.example sid=refused', '.northwind.example team=9'], 'northwind.example'))
    .rejects.toThrow('Ri\'s browser couldn\'t take your sign-in to northwind.example from Chrome. The one here stays as it is.');
  await expect(after([], ['.a.example sid=refused'])).rejects.toThrow('Ri\'s browser couldn\'t take your sign-ins from Chrome. Nothing here changed.');
});

it('counts what the browser took, when it refuses one of many', async () => {
  expect(await after([], ['.a.example sid=1', '.a.example odd=refused', '.b.example sid=2'])).toEqual({ given: 2, now: ['.a.example sid=1', '.b.example sid=2'] });
});

it('leaves everything as it was when they cancel before the first of it is in', async () => {
  const cancelled = new AbortController();
  const written: object[] = [];
  const giving = giveSignIns({
    // The browser takes a moment to say what it has, and that's when they change their mind.
    read: async () => { cancelled.abort(); return []; },
    write: async cookies => { written.push(...cookies); },
  }, [made('.northwind.example sid=Robin')], { browser: 'Chrome', signal: cancelled.signal });
  await expect(giving).rejects.toThrow('This import was stopped.');
  expect(written).toEqual([]);
});
