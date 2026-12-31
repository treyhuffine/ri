'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Field } from '@/components/system/field';
import { useUpdateUserState, useUserState } from '@/hooks/use-user-state';
import { trpc } from '@/lib/trpc/client';
import { SetupRow } from './setup-row';
import { getSetup, setSetup, useSetup } from './setup-store';

/**
 * What to call them: what they typed, else their saved name, else what this
 * computer calls them. It's saved when they leave the field, and a name they
 * never touched is saved by Start.
 */
export function useSetupName() {
  const { name: typed } = useSetup();
  const { data: userState } = useUserState();
  const saved = userState?.name?.trim() || null;
  const { data: suggested } = useQuery({
    ...trpc.onboarding.personName.queryOptions(),
    enabled: !!userState && !saved,
    staleTime: Infinity,
    retry: false,
  });
  const update = useUpdateUserState();
  return {
    value: typed ?? saved ?? suggested ?? '',
    save: () => {
      const name = (getSetup().name ?? saved ?? suggested ?? '').trim();
      if (name && name !== saved) update.mutate({ name });
    },
  };
}

export function YouRow() {
  const name = useSetupName();
  const { naming } = useSetup();
  const ref = useRef<HTMLInputElement>(null);

  // The chat was replaced while they were typing here. Its box takes the
  // cursor as it opens, so ask for it back after that.
  const wasNaming = useRef(naming);
  useEffect(() => {
    if (!wasNaming.current) return;
    const timer = setTimeout(() => {
      const field = ref.current;
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  return (
    <SetupRow id="you" label="You" mark={name.value.trim() ? 'done' : 'needed'}>
      <Field
        ref={ref}
        value={name.value}
        onChange={(event) => setSetup({ name: event.target.value })}
        onFocus={() => setSetup({ naming: true })}
        onBlur={() => {
          setSetup({ naming: false });
          name.save();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        placeholder="Your name"
        aria-label="Your name"
        autoComplete="given-name"
        maxLength={80}
        className="w-full max-w-[180px]"
      />
    </SetupRow>
  );
}
