import { describe, expect, it, vi } from 'vitest';
import { hasWorkbenchView, requestAppPreview, requestWorkbenchView, takeWorkbenchView } from './view-request';

describe('workbench view requests', () => {
  it('hands the view to its own chat once', () => {
    requestWorkbenchView('chat-a', 'changes');
    expect(takeWorkbenchView('chat-b')).toBeNull();
    expect(takeWorkbenchView('chat-a')).toEqual({ view: 'changes' });
    expect(takeWorkbenchView('chat-a')).toBeNull();
  });

  it('keeps only the latest ask', () => {
    requestWorkbenchView('chat-a', 'changes');
    requestWorkbenchView('chat-b', 'files');
    expect(takeWorkbenchView('chat-a')).toBeNull();
    expect(takeWorkbenchView('chat-b')).toEqual({ view: 'files' });
  });

  it('drops an ask nobody took in time, so it cannot open a panel later', () => {
    requestWorkbenchView('chat-a', 'changes');
    expect(takeWorkbenchView('chat-a', Date.now() + 60_000)).toBeNull();
    expect(takeWorkbenchView('chat-a')).toBeNull();
  });

  it('carries the file to show in Files', () => {
    requestWorkbenchView('chat-a', 'files', 'src/app.ts');
    expect(takeWorkbenchView('chat-a')).toEqual({ view: 'files', path: 'src/app.ts' });
  });

  it('tells an ask for the app itself, which starts it, from one that only opens Preview', () => {
    requestAppPreview('chat-a', '/tasks?view=day');
    expect(takeWorkbenchView('chat-a')).toEqual({ view: 'preview', app: { page: '/tasks?view=day' } });
    requestAppPreview('chat-a');
    expect(takeWorkbenchView('chat-a')).toEqual({ view: 'preview', app: {} });
    requestWorkbenchView('chat-a', 'preview');
    expect(takeWorkbenchView('chat-a')).toEqual({ view: 'preview' });
  });

  it('says whether a chat has an ask waiting without taking it', () => {
    requestWorkbenchView('chat-a', 'changes');
    expect(hasWorkbenchView('chat-b')).toBe(false);
    expect(hasWorkbenchView('chat-a')).toBe(true);
    expect(hasWorkbenchView('chat-a')).toBe(true);
    expect(hasWorkbenchView('chat-a', Date.now() + 60_000)).toBe(false);
    expect(takeWorkbenchView('chat-a')).toBeNull();
  });

  // Code review relies on this: an ask still waiting right after it's made
  // means no workbench is mounted for that chat, so it opens Home's instead.
  it('is taken before the ask returns by a mounted workbench, and left waiting without one', () => {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    try {
      requestWorkbenchView('chat-a', 'review');
      expect(takeWorkbenchView('chat-a')).toEqual({ view: 'review' });
      let taken: unknown = null;
      const workbench = () => { taken = takeWorkbenchView('chat-a'); };
      page.addEventListener('ri:workbench-view', workbench);
      requestWorkbenchView('chat-a', 'review');
      expect(taken).toEqual({ view: 'review' });
      expect(takeWorkbenchView('chat-a')).toBeNull();
      page.removeEventListener('ri:workbench-view', workbench);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
