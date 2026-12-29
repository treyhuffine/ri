'use client';

import type { StructuredDiffHunk } from '@/lib/api/sessions';
import { apiErrorText } from '@/lib/api/client';
import { DiffHunks, DiffNote } from '@/components/chat-ui/artifacts/change-row';

interface DiffAnswer { hunks: StructuredDiffHunk[]; binary: boolean; truncated: boolean }

/** One file's difference as its device answers, with every way it can have nothing to show. */
export function DiffAnswerBody({ query, same = 'No line changes.' }: { query: { data: DiffAnswer | undefined; error: unknown }; same?: string }) {
  if (query.error) return <DiffNote>{apiErrorText(query.error)}</DiffNote>;
  if (!query.data) return <DiffNote>Loading…</DiffNote>;
  const { hunks, binary, truncated } = query.data;
  if (binary) return <DiffNote>Binary file, no text diff.</DiffNote>;
  if (hunks.length === 0) return <DiffNote>{truncated ? 'Too large to show here.' : same}</DiffNote>;
  return (
    <>
      <DiffHunks hunks={hunks} />
      {truncated && <DiffNote>The rest is too long to show here.</DiffNote>}
    </>
  );
}
