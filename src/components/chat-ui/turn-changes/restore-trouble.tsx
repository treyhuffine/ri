'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { invalidateTurnChanges, useSettleRestore } from '@/hooks/use-turn-changes';
import { apiErrorText } from '@/lib/api/client';
import type { RestoreView } from '@/lib/turn-changes/view';
import { FILE_STATE } from './words';

const SHOWN = 20;

/**
 * A restore that didn't end as planned. Either every file is back as it was,
 * which needs nothing, or some are restored and some aren't, and the person
 * says which way to settle it. Until then nothing else writes there.
 */
export function RestoreTrouble({ sessionId, restore, onSettled }: { sessionId: string; restore: RestoreView; onSettled?: () => void }) {
  const queryClient = useQueryClient();
  const settle = useSettleRestore();
  const [choice, setChoice] = useState<'put_back' | 'keep' | null>(null);
  const stuck = restore.state === 'needs_attention';
  const answer = (next: 'put_back' | 'keep') => {
    setChoice(next);
    settle.mutate({ sessionId, id: restore.id, choice: next }, {
      onSettled: () => invalidateTurnChanges(queryClient, sessionId),
      onSuccess: () => onSettled?.(),
    });
  };
  const files = stuck ? restore.files.filter((file) => file.state !== 'as_it_was') : [];
  return (
    <Callout tone={stuck ? 'warning' : 'neutral'} padding="sm" density="compact" data-restore-trouble={restore.id}>
      <p className="font-medium text-foreground">{stuck ? "The restore didn't finish" : "The restore didn't finish, and every file is as it was"}</p>
      {restore.problem && <p className="mt-0.5 break-words text-foreground/80">{restore.problem}</p>}
      {stuck && <p className="mt-0.5 text-foreground/80">Some files are restored and some aren&apos;t. Chats can&apos;t work in this folder until you choose.</p>}
      {files.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {files.slice(0, SHOWN).map((file) => (
            <li key={`${file.label ?? ''}\n${file.path}`} className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate font-mono text-[11px]">{file.label ? `${file.label}/` : ''}{file.path}</span>
              <span className="flex-shrink-0 text-[11px] text-muted-foreground">{FILE_STATE[file.state]}</span>
            </li>
          ))}
          {files.length > SHOWN && <li className="text-[11px] text-muted-foreground">And {files.length - SHOWN} more.</li>}
        </ul>
      )}
      {settle.error && <p role="alert" className="mt-1.5 text-destructive">{apiErrorText(settle.error)}</p>}
      {stuck && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="xs" variant="primary" disabled={settle.isPending} onClick={() => answer('put_back')}>
            {settle.isPending && choice === 'put_back' && <Loader2 size={11} className="animate-spin" />}Put the files back as they were
          </Button>
          <Button type="button" size="xs" variant="secondary" disabled={settle.isPending} onClick={() => answer('keep')}>
            {settle.isPending && choice === 'keep' && <Loader2 size={11} className="animate-spin" />}Keep them like this
          </Button>
        </div>
      )}
    </Callout>
  );
}
