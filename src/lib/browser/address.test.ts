import { describe, expect, it } from 'vitest';
import { browserAddress, isBlankPage } from './address';

describe('the address bar', () => {
  it.each([
    ['northwind.com', 'https://northwind.com/'],
    [' northwind.com/planning?q=1#top ', 'https://northwind.com/planning?q=1#top'],
    ['http://northwind.com', 'http://northwind.com/'],
    ['docs.northwind.co.uk:8443/a', 'https://docs.northwind.co.uk:8443/a'],
    ['localhost:3000/login', 'http://localhost:3000/login'],
    ['localhost', 'http://localhost/'],
    ['app.localhost', 'http://app.localhost/'],
    ['192.168.1.20', 'http://192.168.1.20/'],
    ['127.0.0.1:42241', 'http://127.0.0.1:42241/'],
    ['8.8.8.8', 'https://8.8.8.8/'],
    ['wiki.internal', 'https://wiki.internal/'],
  ])('opens %s', (typed, url) => { expect(browserAddress(typed)).toBe(url); });

  it.each([
    ['quarterly planning', 'quarterly%20planning'],
    ['planning', 'planning'],
    ['what is 3.5', 'what%20is%203.5'],
    ['site:northwind.com plan', 'site%3Anorthwind.com%20plan'],
    ['define:plan', 'define%3Aplan'],
    ['3.', '3.'],
  ])('searches for %s', (typed, query) => { expect(browserAddress(typed)).toBe(`https://www.google.com/search?q=${query}`); });

  it.each(['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,hi', 'chrome://settings', 'about:config', 'view-source:https://a.com'])(
    'refuses %s', (typed) => { expect(() => browserAddress(typed)).toThrow('Only web addresses'); });

  it('knows an empty tab', () => {
    expect(['', 'about:blank', 'chrome://newtab/', 'brave://newtab/', 'chrome://new-tab-page/'].every(isBlankPage)).toBe(true);
    expect(isBlankPage('https://newtab.com/')).toBe(false);
  });
});
