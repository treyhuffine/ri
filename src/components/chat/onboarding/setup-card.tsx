'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { APP_NAME, APP_SHORT_ID } from '@/constants/app';
import { mainChatKey } from '@/hooks/use-main-chat';
import { useCoordinatorName } from '@/hooks/use-user-state';
import { AppsRow } from './apps-row';
import { HarnessRow } from './harness-row';
import { IdentityRow } from './identity-row';
import { bringInProjects } from './import-runner';
import { dropUnusedPairing, PhoneRow } from './phone-row';
import { ProjectsRow } from './projects-row';
import { Says, Small, Turn } from './setup-row';
import { getSetup, setSetup, useSetup } from './setup-store';
import { useFinishSetup } from './use-finish-setup';
import { useSetupHarness } from './use-setup-harness';
import { VoiceRow } from './voice-row';
import { useSetupName, YouRow } from './you-row';

/**
 * First-run setup, all of it, on one card: what Ri needs is filled in from
 * this computer, what's optional is one click away, and Start works right
 * away. Every line is a setting, saved as it's chosen, so there's nothing to
 * submit but Start, which brings the projects in and records that this Ri is
 * set up. `again`: opened from its folded line after that.
 */
export function SetupCard({ again = false }: { again?: boolean }) {
  const qc = useQueryClient();
  const assistant = useCoordinatorName();
  const setup = useSetup();
  const harness = useSetupHarness();
  const name = useSetupName();
  const finish = useFinishSetup();
  const needsPerson = harness.status === 'attention';
  const ready = harness.status === 'ready' && !setup.savingHarness;

  // Nothing here can run Ri yet, so that line opens by itself.
  useEffect(() => {
    if (needsPerson && getSetup().open === null) setSetup({ open: 'harness', starting: false });
    else if (needsPerson && getSetup().starting) setSetup({ starting: false });
  }, [needsPerson]);

  const start = () => {
    if (!ready) return setSetup({ starting: true });
    name.save();
    void bringInProjects(qc, getSetup().projects);
    void dropUnusedPairing();
    const chat = qc.getQueryData<{ session: { id: string } | null }>(mainChatKey(null))?.session?.id ?? null;
    setSetup({ startedIn: chat, starting: false, open: null, reopened: false, aside: false });
    void finish();
  };

  // Start was pressed while the AI tool was still being checked. Go on now.
  useEffect(() => {
    if (ready && getSetup().starting) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it becomes ready
  }, [ready]);

  return (
    <>
      <Turn>
        {again ? (
          <Says>Change anything here. It’s saved as you go.</Says>
        ) : (
          <>
            <Says>Hi, I’m {assistant}. I keep your tasks and notes in order, start your agents and watch their work.</Says>
            <Says>{needsPerson ? 'This is everything I need. Only the first line is a must.' : 'I’ve filled in what I need. Change anything, or just start.'}</Says>
          </>
        )}
      </Turn>
      <Card padding="none" shadow className="@container" aria-label="Set up" role="region">
        <div className="px-3.5 pt-1.5">
          <HarnessRow harness={harness} />
          <ProjectsRow />
          <YouRow />
        </div>
        <div className="mx-3.5 border-t border-border pt-2.5">
          <p className="text-[11px] text-muted-foreground">Optional, now or any time</p>
          <PhoneRow />
          <VoiceRow />
          <AppsRow />
          <IdentityRow />
        </div>
        {/* In reach however long the card gets, on a phone above all. */}
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 rounded-b-[13px] border-t border-border bg-[var(--pane)] px-3.5 py-2.5">
          <p className="min-w-0 text-[11px] leading-snug text-muted-foreground">
            {needsPerson ? 'One thing left: sign in to Claude Code or Codex.' : 'All of this is in Settings, too.'}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {again ? (
              <Button type="button" variant="primary" size="md" onClick={() => setSetup({ reopened: false, open: null })}>Done</Button>
            ) : (
              <>
                {needsPerson && <Button type="button" variant="ghost" size="md" onClick={() => setSetup({ aside: true, open: null })}>Look around first</Button>}
                <Button type="button" variant="primary" size="md" disabled={needsPerson || setup.starting} onClick={start}>
                  Start {setup.starting ? <Loader2 size={12} className="animate-spin" /> : <ArrowRight size={12} />}
                </Button>
              </>
            )}
          </div>
        </div>
      </Card>
      {!again && <AnotherComputer />}
    </>
  );
}

/** The one thing to know before anything is set up here: this Ri may not be the one they want. */
function AnotherComputer() {
  const [open, setOpen] = useState(false);
  return (
    <div className="px-1 text-[11.5px] text-muted-foreground">
      <Button type="button" variant="link" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        Already use {APP_NAME} on another computer?
      </Button>
      {open && (
        <Small className="mt-1">
          Stop this one and run <code className="font-mono text-foreground/80">{APP_SHORT_ID} connect</code> to use that one here.
          A new {APP_NAME} with nothing in it is set aside, not deleted.
        </Small>
      )}
    </div>
  );
}
