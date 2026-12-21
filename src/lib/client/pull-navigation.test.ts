import { afterEach, expect, it, vi } from 'vitest';
import { parseHTML } from '@/lib/linkedom';
import { chatPullLink } from './pull-navigation';

afterEach(() => { vi.unstubAllGlobals(); });

function page(html: string) {
  const { window } = parseHTML(`<html><body>${html}</body></html>`);
  vi.stubGlobal('Element', window.Element);
  const click = (id: string) => ({
    defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
    target: window.document.getElementById(id),
  }) as unknown as MouseEvent;
  return click;
}

it('opens Code review for a PR link in a chat or a handoff on the page', () => {
  const click = page(`
    <div data-chat-links><a id="chat" href="https://github.com/acme/site/pull/5">PR</a></div>
    <div data-handoff="action"><a id="card" href="https://github.com/acme/site/pull/6">PR</a></div>`);
  expect(chatPullLink(click('chat'))).toMatchObject({ repo: 'acme/site', number: 5 });
  expect(chatPullLink(click('card'))).toMatchObject({ number: 6 });
});

it('leaves a link in a dialog alone, since Code review would open behind it', () => {
  const click = page(`<div role="dialog"><div data-handoff="action">
    <a id="results" href="https://github.com/acme/site/pull/5">PR</a></div></div>`);
  expect(chatPullLink(click('results'))).toBeNull();
});
