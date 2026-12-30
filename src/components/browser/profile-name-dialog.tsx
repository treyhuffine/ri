'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/system/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { Field } from '@/components/system/field';
import { useBrowserProfiles } from '@/hooks/use-browser-profiles';
import { apiErrorText } from '@/lib/api/client';
import { MAX_PROFILE_NAME } from '@/lib/browser/viewer-contract';

/** Name a new browser profile, or give one another name. */
export function ProfileNameDialog({ open, onOpenChange, profile, onDone }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The one to rename. Without it, a new one is made. */
  profile?: { id: string; name: string };
  onDone?: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">{open && <NameForm profile={profile} onDone={id => { onOpenChange(false); onDone?.(id); }} onCancel={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function NameForm({ profile, onDone, onCancel }: { profile?: { id: string; name: string }; onDone: (id: string) => void; onCancel: () => void }) {
  const form = useId();
  const [name, setName] = useState(profile?.name ?? '');
  const { create, rename } = useBrowserProfiles();
  const saving = create.isPending || rename.isPending;
  const error = create.error ?? rename.error;
  const save = () => {
    if (!name.trim() || saving) return;
    if (!profile) create.mutate(name, { onSuccess: made => onDone(made.profile) });
    else if (name.trim() === profile.name) onDone(profile.id);
    else rename.mutate({ id: profile.id, name }, { onSuccess: () => onDone(profile.id) });
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{profile ? 'Rename profile' : 'New browser profile'}</DialogTitle>
        <DialogDescription className={profile ? 'sr-only' : undefined}>{profile ? `A new name for ${profile.name}.` : 'It has its own tabs and starts signed out, so you can use other accounts here.'}</DialogDescription>
      </DialogHeader>
      <form id={form} onSubmit={event => { event.preventDefault(); event.stopPropagation(); save(); }}>
        <Field label="Name" placeholder="Work" value={name} maxLength={MAX_PROFILE_NAME} autoFocus autoComplete="off" error={error ? apiErrorText(error) : undefined}
          onChange={event => { setName(event.target.value); create.reset(); rename.reset(); }} />
      </form>
      <DialogFooter>
        <Button size="md" onClick={onCancel}>Cancel</Button>
        <Button type="submit" form={form} variant="primary" size="md" disabled={!name.trim() || saving}>{profile ? 'Rename' : 'Create'}</Button>
      </DialogFooter>
    </>
  );
}
