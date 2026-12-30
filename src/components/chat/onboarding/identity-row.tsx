'use client';

import { Loader2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { IdentityEditor, draftFromState, sameDraft, useSaveIdentity, type IdentityDraft } from '@/components/coordinator/identity-editor';
import { CoordinatorAvatar } from '@/components/shared/coordinator-mark';
import { Button } from '@/components/system/button';
import { useUserState } from '@/hooks/use-user-state';
import { DEFAULT_COORDINATOR_NAME, resolveCoordinatorName } from '@/lib/coordinator/name';
import { SetupRow } from './setup-row';
import { setSetup } from './setup-store';

/** Ri's own name and face. */
export function IdentityRow() {
  const { data: userState } = useUserState();
  const name = resolveCoordinatorName(userState?.coordinatorName);
  const own = name !== DEFAULT_COORDINATOR_NAME || !!userState?.coordinatorEmoji || !!userState?.coordinatorImage || !!userState?.coordinatorColor;
  return (
    <SetupRow id="identity" label="Personalize" mark={own ? 'done' : UserRound} hint={own ? name : 'My name and face'} action="Change" body={() => <EditIdentity />}>
      <span className="hidden shrink-0 @min-[440px]:flex"><CoordinatorAvatar size="sm" /></span>
    </SetupRow>
  );
}

function EditIdentity() {
  const { data: userState } = useUserState();
  const [draft, setDraft] = useState<IdentityDraft>(() => draftFromState(userState));
  const { save, saving } = useSaveIdentity();
  const submit = async () => {
    if (await save(draft)) setSetup({ open: null });
  };
  return (
    <div className="flex flex-col gap-3">
      <IdentityEditor draft={draft} onChange={setDraft} onSubmit={() => void submit()} />
      <div className="flex justify-end">
        <Button type="button" variant="primary" size="sm" disabled={saving || sameDraft(draft, draftFromState(userState))} onClick={() => void submit()}>
          {saving && <Loader2 size={12} className="animate-spin" />}
          Save
        </Button>
      </div>
    </div>
  );
}
