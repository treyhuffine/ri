'use client';

import { Plug } from 'lucide-react';
import { IntegrationLogo } from '@/components/integrations/integration-logo';
import { AppPicker, POPULAR_APPS, useAppCatalog } from './app-picker';
import { nameSome } from './project-selection';
import { SetupRow } from './setup-row';

/** The apps Ri can work in. Each connects from its own page in Settings. */
export function AppsRow() {
  const { data, connectedNames } = useAppCatalog();
  const offered = new Map((data?.providers ?? []).map((provider) => [provider.id, provider]));
  const examples = POPULAR_APPS.flatMap((id) => offered.get(id) ?? []).slice(0, 3);
  return (
    <SetupRow
      id="apps"
      label="Apps"
      mark={connectedNames.length > 0 ? 'done' : Plug}
      hint={connectedNames.length > 0 ? nameSome(connectedNames) : 'Mail, calendar and more'}
      action={connectedNames.length > 0 ? 'Add more' : 'Connect'}
      body={() => <AppPicker />}
    >
      {connectedNames.length === 0 && examples.length > 0 && (
        <span aria-hidden className="hidden shrink-0 items-center gap-1 @min-[440px]:flex">
          {examples.map((provider) => <IntegrationLogo key={provider.id} providerId={provider.id} name={provider.displayName} size={18} />)}
        </span>
      )}
    </SetupRow>
  );
}
