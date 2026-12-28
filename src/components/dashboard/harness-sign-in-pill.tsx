'use client';

import { LogIn } from 'lucide-react';
import { ChipButton } from '@/components/system/chip-button';
import { Tip } from '@/components/ui/tip';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { useHarnessConnections } from '@/hooks/use-harness-connection';
import { HARNESS_IDS, HARNESS_REGISTRY } from '@/lib/harness/registry';

/** Auth has its own check, independent of usage availability and thresholds. */
export function HarnessSignInPill({ variant = 'hud' }: { variant?: 'hud' | 'phone' }) {
  const phone = variant === 'phone';
  const { canConfigureModels } = useExecutionRuntimeScope();
  const connections = useHarnessConnections(HARNESS_IDS, canConfigureModels, 2 * 60_000);
  const signedOut = connections.filter(({ connection }) => connection.needsSignIn);
  const openSettings = useSettingsLink('models', { anchor: signedOut[0]?.harness });
  if (!canConfigureModels || !openSettings || !signedOut.length) return null;

  const names = signedOut.map(({ harness }) => HARNESS_REGISTRY[harness].name).join(', ');
  return (
    <Tip label={`${names}. Open sign-in controls`}>
      <ChipButton
        type="button"
        aria-label={`Sign in required: ${names}`}
        onClick={openSettings}
        size={phone ? 'touch' : 'compact'}
        iconOnly={phone}
        tone="status"
        status="warning"
        className="harness-sign-in-chip flex shrink-0 items-center gap-1.5"
      >
        <LogIn size={phone ? 16 : 12} aria-hidden="true" />
        {!phone && <>
          <span className="harness-sign-in-label flex items-center gap-1" aria-hidden="true">
            {signedOut.map(({ harness }) => <HarnessMark key={harness} id={harness} />)}
          </span>
          <span className="harness-sign-in-label">Sign in</span>
        </>}
      </ChipButton>
    </Tip>
  );
}
