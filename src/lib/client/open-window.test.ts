import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { opensInWindow, windowHref } from './open-window';

let row: (html: string) => (selector: string) => Element;
beforeEach(() => {
  const { document, Element } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('Element', Element);
  vi.stubGlobal('document', document);
  row = (html) => { document.body.innerHTML = html; return (selector) => document.querySelector(selector)!; };
});
afterEach(() => vi.unstubAllGlobals());

const opens = (href: string) => Object.entries(opensInWindow(href)).map(([name, value]) => `${name}="${value}"`).join('');

describe('windowHref', () => {
  it('opens what the row opens, from anywhere in it that does nothing else', () => {
    const at = row(`<div role="button" ${opens('/note/n1')}><p>Plan</p><span>Today</span></div><p id="outside">x</p>`);
    for (const by of ['click', 'menu'] as const) {
      expect(windowHref(at('p'), by)).toBe('/note/n1');
      expect(windowHref(at('[role=button]'), by)).toBe('/note/n1');
      expect(windowHref(at('#outside'), by)).toBeNull();
      expect(windowHref(null, by)).toBeNull();
    }
  });

  it("leaves a ⌘-click on a control inside the row to the control, and a right-click there to the row", () => {
    const at = row(`<div ${opens('/task/t1')}><button aria-label="Done"><svg></svg></button><p>Call the bank</p></div>`);
    expect(windowHref(at('svg'), 'click')).toBeNull();
    expect(windowHref(at('svg'), 'menu')).toBe('/task/t1');
  });

  it("never takes over a link or a text field inside the row", () => {
    const at = row(`<div ${opens('/note/n1')}><a href="https://example.com"><span>Link</span></a><input></div>`);
    for (const by of ['click', 'menu'] as const) {
      expect(windowHref(at('a span'), by)).toBeNull();
      expect(windowHref(at('input'), by)).toBeNull();
    }
  });

  it("opens from the row's own button when that says what it opens", () => {
    const at = row(`<div ${opens('/agent/a1')}><button id="fold"></button><button id="name" ${opens('/agent/a1')}><b>Garden</b></button></div>`);
    expect(windowHref(at('#name b'), 'click')).toBe('/agent/a1');
    expect(windowHref(at('#fold'), 'click')).toBeNull();
  });
});
