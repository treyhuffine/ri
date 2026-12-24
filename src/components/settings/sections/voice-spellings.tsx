'use client';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import type { Spelling } from '@/lib/stt/managed/spelling';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';

const MAX_SPELLINGS = 100;
interface Row { word: string; heardAs: string }
const rowsOf = (saved: Spelling[]): Row[] => saved.map(({ word, heardAs }) => ({ word, heardAs: heardAs.join(', ') }));
const spellingsOf = (rows: Row[]): Spelling[] => rows
  .map(({ word, heardAs }) => ({ word: word.trim(), heardAs: heardAs.split(',').map((heard) => heard.trim()).filter(Boolean).slice(0, 8) }))
  .filter(({ word }) => word);

/** How the person's own words are spelled. Ri changes them by rule, on this computer. */
export function VoiceSpellings({ saved, disabled, onSave }: { saved: Spelling[]; disabled: boolean; onSave: (spellings: Spelling[]) => Promise<boolean> }) {
  // Null: showing what's saved. The saved list is read again every few seconds, and must not undo what's being typed.
  const [edited, setEdited] = useState<Row[] | null>(null);
  const rows = edited ?? rowsOf(saved);
  const change = (index: number, patch: Partial<Row>) => setEdited(rows.map((row, at) => at === index ? { ...row, ...patch } : row));
  return <section className="space-y-3 rounded-lg border border-border p-3" aria-label="Your words">
    <div>
      <p className="text-sm font-medium">Your words</p>
      <p className="text-xs text-muted-foreground">Names and terms, spelled your way. Ri fixes spaces, hyphens and capitals by itself, so “tip tap” becomes “Tiptap”. If a word is heard as something else, say what. The list stays on this computer and is never sent to Groq. Browser speech doesn’t use it.</p>
    </div>
    {rows.length > 0 && <ul className="space-y-2">
      {rows.map((row, index) => <li key={index} className="flex items-center gap-2">
        <Field aria-label={`Word ${index + 1}`} placeholder="Spelling" value={row.word} maxLength={50} onChange={(event) => change(index, { word: event.target.value })} className="min-w-0 flex-1" />
        <Field aria-label={`Word ${index + 1} is heard as`} placeholder="Heard as (optional)" value={row.heardAs} maxLength={400} onChange={(event) => change(index, { heardAs: event.target.value })} className="min-w-0 flex-1" />
        <IconButton type="button" label={`Remove ${row.word || `word ${index + 1}`}`} variant="ghost" size="sm" onClick={() => setEdited(rows.filter((_, at) => at !== index))}><X size={14} /></IconButton>
      </li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={rows.length >= MAX_SPELLINGS} onClick={() => setEdited([...rows, { word: '', heardAs: '' }])}><Plus size={13} />Add a word</Button>
      {edited && <>
        <Button type="button" variant="primary" size="sm" disabled={disabled} onClick={() => void onSave(spellingsOf(edited)).then((done) => { if (done) setEdited(null); })}>Save</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setEdited(null)}>Cancel</Button>
      </>}
    </div>
  </section>;
}
