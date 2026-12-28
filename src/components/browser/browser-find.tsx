'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import type { BrowserViewHandle } from '@/hooks/use-browser-view';
import type { FindStep, FoundWords } from '@/lib/browser/page-find';

const TYPING_MS = 120;

/** Find words on a page that's seen as a picture. `asked` changes each time they ask for it, to start over. */
export function BrowserFind({ find, asked, touch, onClose }: { find: BrowserViewHandle['find']; asked: number; touch: boolean; onClose: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [words, setWords] = useState('');
  const [found, setFound] = useState<FoundWords | null>(null);
  const latest = useRef(0);
  const size = touch ? 'touch' : undefined;

  // The menu it's opened from keeps the keyboard until it has gone.
  useEffect(() => {
    const timer = setTimeout(() => { field.current?.focus(); field.current?.select(); });
    return () => clearTimeout(timer);
  }, [asked]);

  const look = useCallback((text: string, step: FindStep) => {
    const own = ++latest.current;
    void find(text, step).then(answer => { if (own === latest.current) setFound(text.trim() ? answer : null); });
  }, [find]);
  useEffect(() => {
    const timer = setTimeout(() => look(words, 'here'), TYPING_MS);
    return () => clearTimeout(timer);
  }, [look, words]);
  useEffect(() => () => { void find('', 'here'); }, [find]);

  return (
    <div data-over-page data-touch={touch || undefined} role="search" aria-label="Find on page" className="ri-browser-find">
      <Field ref={field} purpose="embedded" size={size} className="min-w-0 flex-1" value={words} aria-label="Find on page" placeholder="Find on page" enterKeyHint="search" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onChange={event => setWords(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); look(words, event.shiftKey ? 'previous' : 'next'); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
        }} />
      <span role="status" className="shrink-0 text-xs tabular-nums text-t3">{found && (found.of ? `${found.at} of ${found.of}` : 'No matches')}</span>
      <div className="flex shrink-0 items-center">
        <IconButton size={size} label="Previous match" disabled={!found?.of} onClick={() => look(words, 'previous')}><ChevronUp /></IconButton>
        <IconButton size={size} label="Next match" disabled={!found?.of} onClick={() => look(words, 'next')}><ChevronDown /></IconButton>
        <IconButton size={size} label="Close" onClick={onClose}><X /></IconButton>
      </div>
    </div>
  );
}
