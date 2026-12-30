'use client';

import { useState } from 'react';
import type { HarnessReports } from '@/components/onboarding/harness-pick';
import { DefaultSelectionEditor } from '@/components/settings/default-selection-editor';
import { HarnessIcon } from '@/components/settings/harness-connection-ui';
import { Button } from '@/components/system/button';
import type { DefaultEffortLevel } from '@/db/types';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useUserState } from '@/hooks/use-user-state';
import { effortOptionsForModel, type ProviderId } from '@/lib/harness/options';
import { HARNESS_IDS, harnessDefinition, type HarnessId } from '@/lib/harness/registry';
import { HarnessSignIn } from './harness-sign-in';
import { SetupRow } from './setup-row';
import { setSetup } from './setup-store';
import { useApplyHarness, useSetUpHarness, type SetupHarness } from './use-setup-harness';

/** What Ri runs on. The one line it can't start without. */
export function HarnessRow({ harness }: { harness: SetupHarness }) {
  const { data: userState } = useUserState();
  const apply = useApplyHarness();
  const id = (userState?.defaultHarness ?? null) as ProviderId | null;
  const model = userState?.defaultModel ?? null;
  const effort = (userState?.defaultEffort ?? null) as DefaultEffortLevel | null;
  const { models } = useHarnessModels(id);

  if (harness.status === 'attention') {
    return (
      <SetupRow
        id="harness"
        label="Runs on"
        mark="needed"
        action="Set up"
        body={() => <PickHarness suggested={harness.suggested} reports={harness.reports} problem={harness.problem} />}
      >
        <span className="truncate">Pick the AI plan you already pay for</span>
      </SetupRow>
    );
  }
  if (harness.status === 'checking' || !id || !model) {
    const found = harness.status === 'checking' ? harness.found : null;
    return (
      <SetupRow id="harness" label="Runs on" mark="busy">
        {found && <HarnessIcon id={found} className="size-4 shrink-0" />}
        {found ? <span className="shrink-0">{harnessDefinition(found).name}</span> : <span role="status" className="truncate text-muted-foreground">Checking what’s on this computer</span>}
      </SetupRow>
    );
  }

  const option = models.find((m) => m.id === model) ?? null;
  const effortLabel = effortOptionsForModel(id, option).find((o) => o.id === effort)?.label ?? null;
  return (
    <SetupRow
      id="harness"
      label="Runs on"
      mark="done"
      hint={runsOnSummary(option?.label ?? model, effortLabel)}
      action="Change"
      body={() => (
        <DefaultSelectionEditor
          current={{
            harness: id, model, variant: userState?.defaultVariant ?? null, effort,
            serviceTier: userState?.defaultServiceTier ?? null, ultracode: userState?.defaultUltracode ?? false,
          }}
          onSave={apply}
          onClose={() => setSetup({ open: null })}
          note="New chats start on it."
        />
      )}
    >
      <HarnessIcon id={id} className="size-4 shrink-0" />
      <span className="shrink-0">{harnessDefinition(id).name}</span>
    </SetupRow>
  );
}

/** "Opus 5.5, medium effort". Effort is left out for a tool without one. */
export function runsOnSummary(model: string, effort: string | null): string {
  return effort ? `${model}, ${effort.toLowerCase()} effort` : model;
}

/** The plan each tool runs on, in the words on its bill. The rest are offered by name. */
const PLANS: Partial<Record<HarnessId, string>> = { claude: 'Claude plan', codex: 'ChatGPT plan' };

/**
 * Nothing on this computer is ready to use. First which plan they already
 * have, with the one thing to do about it, then that tool's own setup: its
 * sign-in or install, and a short request to be sure it answers.
 */
function PickHarness({ suggested, reports, problem }: { suggested: HarnessId; reports: HarnessReports; problem: string | null }) {
  // Something was wrong with the one that looked ready, so start there.
  const [picked, setPicked] = useState<HarnessId | null>(problem ? suggested : null);
  const setUp = useSetUpHarness();
  if (picked) {
    return (
      <HarnessSignIn
        key={picked}
        harness={picked}
        problem={picked === suggested ? problem : null}
        onUse={async (choice) => {
          await setUp(choice);
          setSetup({ open: null });
        }}
        onBack={() => setPicked(null)}
      />
    );
  }

  const main = HARNESS_IDS.filter((id) => PLANS[id]);
  const others = HARNESS_IDS.filter((id) => !PLANS[id]);
  const primary = main.includes(suggested) ? suggested : main[0];
  return (
    <div className="flex flex-col gap-1.5">
      {main.map((id) => {
        const installed = reports[id]?.binary.installed ?? false;
        const signedIn = reports[id]?.authState === 'connected';
        const verb = signedIn ? 'Use' : installed ? 'Sign in' : 'Install';
        return (
          <div key={id} className="flex min-h-11 items-center gap-2.5 rounded-[12px] bg-muted/50 px-3 py-1.5">
            <HarnessIcon id={id} className="size-4 shrink-0" />
            <span className="shrink-0 text-[12.5px] text-foreground">{harnessDefinition(id).name}</span>
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">{PLANS[id]}</span>
            <Button type="button" size="sm" variant={id === primary ? 'primary' : 'secondary'} aria-label={`${verb} ${harnessDefinition(id).name}`} onClick={() => setPicked(id)}>
              {verb}
            </Button>
          </div>
        );
      })}
      {others.length > 0 && (
        <p className="flex flex-wrap items-baseline gap-x-1.5 px-1 pt-1 text-[11.5px] text-muted-foreground">
          Or
          {others.map((id, index) => (
            <span key={id}>
              <Button type="button" variant="link" size="sm" onClick={() => setPicked(id)}>{harnessDefinition(id).name}</Button>
              {index < others.length - 1 && ','}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
