import { describe, expect, it, vi } from 'vitest';
import { createOutsideLinks, linksIn, outsideLink, outsidePage } from './outside-links';

describe('what another app may open', () => {
  it('takes web addresses as they are, and nothing else', () => {
    const real = 'https://example.com/search?q=a%20b&next=https%3A%2F%2Fexample.org%2F#part-2';
    expect([outsideLink(real), outsideLink('HTTP://Example.com')]).toEqual([real, 'http://example.com/']);
    expect(['ri://oauth/callback?code=c', 'file:///etc/passwd', 'javascript:alert(1)', 'example.com', '--inspect=9229', 'https://', `https://example.com/${'a'.repeat(200_000)}`].map(outsideLink)).toEqual(Array(7).fill(null));
  });
  it('drops a name and password, so an address can\'t pretend to be another', () => {
    expect(outsideLink('https://bank.example%2Flogin:secret@elsewhere.example/a')).toBe('https://elsewhere.example/a');
  });
  it('takes a saved page and no other file', () => {
    expect(outsidePage('/Users/sam/Trip plan #2.html')).toBe('file:///Users/sam/Trip%20plan%20%232.html');
    expect(['/Users/sam/plan.pdf', '/Users/sam/run.command', 'plan.html', '/Applications/Ri.app'].map(outsidePage)).toEqual(Array(4).fill(null));
  });
  it('reads a second launch\'s links and leaves its switches alone', () => {
    expect(linksIn(['C:\\Ri\\Ri.exe', '--allow-file-access', 'https://example.com/', 'ri://oauth/callback?code=c', 'C:\\plan.html'])).toEqual(['https://example.com/', 'ri://oauth/callback?code=c']);
    expect(linksIn(['https://example.com/'])).toEqual([]);
  });
});

describe('links before there is somewhere to open them', () => {
  it('opens each once, in order, when there is', () => {
    let ready = false;
    const open = vi.fn((url: string) => ready && !!url);
    const links = createOutsideLinks({ open });
    expect([links.receive('https://one.example/'), links.receive('https://two.example/'), links.receive('ri://oauth/callback')]).toEqual([true, true, false]);
    ready = true;
    open.mockClear();
    links.flush();
    links.flush();
    expect(open.mock.calls).toEqual([['https://one.example/'], ['https://two.example/']]);
    links.receive('https://three.example/');
    expect(open).toHaveBeenLastCalledWith('https://three.example/');
  });
  it('keeps the newest of too many', () => {
    let ready = false;
    const opened: string[] = [];
    const links = createOutsideLinks({ open: url => { if (ready) opened.push(url); return ready; } });
    for (let n = 0; n < 50; n++) links.receive(`https://example.com/${n}`);
    ready = true;
    links.flush();
    expect(opened).toHaveLength(20);
    expect(opened.at(-1)).toBe('https://example.com/49');
  });
});
