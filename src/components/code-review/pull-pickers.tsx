'use client';

import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { ChoiceRow } from '@/components/system/choice-row';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { useEditPull, usePullOptions, type ReviewDetail } from '@/hooks/use-code-review';
import type { PullEdit } from '@/lib/github/review/types';

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
/** One stated rule for a long list: the first matches show, and typing narrows them. Nothing is left out of the search. */
const SHOWN = 100;

/** Changes to reviewers and labels go straight to GitHub, the way they do there: no confirmation, undone the same way. */
export function useEditReviewers(detail: ReviewDetail) {
  const edit = useEditPull();
  const { repo, number } = detail.pull;
  return {
    pending: edit.isPending,
    run: (change: PullEdit) => edit.mutate({ repo, number, viewer: detail.viewer, ...change }, {
      onError: error => { toast.error(error.message); },
    }),
  };
}

function Picker({ label, search, query, setQuery, open, setOpen, children }: {
  label: string; search: string; query: string; setQuery: (value: string) => void;
  open: boolean; setOpen: (open: boolean) => void; children: ReactNode;
}) {
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(''); }}>
    <PopoverTrigger asChild><IconButton label={label} size="sm"><Plus /></IconButton></PopoverTrigger>
    <PopoverContent align="end" padding="sm" className="w-64">
      <Field type="search" aria-label={search} placeholder={search} value={query} autoFocus
        onChange={event => setQuery(event.target.value)} />
      <div className="mt-2 max-h-64 overflow-y-auto">{children}</div>
    </PopoverContent>
  </Popover>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1.5 text-xs text-muted-foreground">{children}</p>;
}

/**
 * Ask someone to review. The people already asked come first, checked, then
 * GitHub's suggestions and everyone who can be assigned. A login not listed
 * can be typed, and that row only ever asks: someone already asked is in the
 * list, where unchecking them is the one way to take a request back.
 */
export function ReviewerPicker({ detail }: { detail: ReviewDetail }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const options = usePullOptions(detail, open);
  const edit = useEditReviewers(detail);
  const author = detail.pull.author.toLowerCase();
  const asked = detail.pull.reviewers.filter(r => !r.team && r.state === 'REQUESTED').map(r => r.name);
  const requested = new Set(asked.map(name => name.toLowerCase()));
  const typed = query.trim();
  const everyone = [...new Map([...asked, ...(options.data?.reviewers ?? [])]
    .map(login => [login.toLowerCase(), login] as const)).values()].filter(login => login.toLowerCase() !== author);
  const people = everyone.filter(login => login.toLowerCase().includes(typed.toLowerCase()));
  const other = LOGIN.test(typed) && typed.toLowerCase() !== author && !everyone.some(login => login.toLowerCase() === typed.toLowerCase());
  const toggle = (login: string) => edit.run({ kind: 'reviewer', op: requested.has(login.toLowerCase()) ? 'remove' : 'add', name: login });
  return <Picker label="Request a review" search="Find a person" query={query} setQuery={setQuery} open={open} setOpen={setOpen}>
    {options.error ? <Note>{options.error.message}</Note> : !options.data ? <Note>Loading people…</Note> : <>
      {people.slice(0, SHOWN).map(login => <ChoiceRow key={login} className="w-full" surface="plain" density="compact" indicator="checkbox"
        selected={requested.has(login.toLowerCase())} aria-pressed={requested.has(login.toLowerCase())}
        disabled={edit.pending} onClick={() => toggle(login)} title={login} />)}
      {other && <ChoiceRow className="w-full" surface="plain" density="compact" disabled={edit.pending}
        onClick={() => edit.run({ kind: 'reviewer', op: 'add', name: typed })} title={`Request ${typed}`} />}
      {people.length > SHOWN && <Note>Showing {SHOWN} of {people.length.toLocaleString()}. Type to narrow them.</Note>}
      {!people.length && !other && <Note>No one matches.</Note>}
    </>}
  </Picker>;
}

/** Add or remove the repository's labels. */
export function LabelPicker({ detail }: { detail: ReviewDetail }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const options = usePullOptions(detail, open);
  const edit = useEditReviewers(detail);
  const applied = new Set(detail.pull.labels.map(label => label.toLowerCase()));
  const typed = query.trim().toLowerCase();
  const labels = (options.data?.labels ?? []).filter(label => label.name.toLowerCase().includes(typed));
  // Applied labels first, so the ones you might remove are always in reach.
  labels.sort((a, b) => Number(applied.has(b.name.toLowerCase())) - Number(applied.has(a.name.toLowerCase())));
  return <Picker label="Add a label" search="Find a label" query={query} setQuery={setQuery} open={open} setOpen={setOpen}>
    {options.error ? <Note>{options.error.message}</Note> : !options.data ? <Note>Loading labels…</Note> : <>
      {labels.slice(0, SHOWN).map(label => {
        const on = applied.has(label.name.toLowerCase());
        return <ChoiceRow key={label.name} className="w-full" surface="plain" density="compact" indicator="checkbox"
          selected={on} aria-pressed={on} disabled={edit.pending}
          onClick={() => edit.run({ kind: 'label', op: on ? 'remove' : 'add', name: label.name })}
          title={<span className="flex min-w-0 items-center gap-2">
            {label.color && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: label.color }} />}
            <span className="truncate">{label.name}</span>
          </span>} />;
      })}
      {labels.length > SHOWN && <Note>Showing {SHOWN} of {labels.length.toLocaleString()}. Type to narrow them.</Note>}
      {!labels.length && <Note>{options.data.labels.length ? 'No labels match.' : 'This repository has no labels.'}</Note>}
    </>}
  </Picker>;
}
