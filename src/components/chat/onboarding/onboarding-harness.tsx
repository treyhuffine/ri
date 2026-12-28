'use client';
import { Callout } from '@/components/system/callout';

import { trpc } from '@/lib/trpc/client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2 } from 'lucide-react';
import {
  HarnessSetup,
  harnessName,
  harnessSetupReady,
  initialHarnessSetup,
  type HarnessSetupState,
} from '@/components/onboarding/harness-setup';
import { saveHarnessSetup } from '@/components/onboarding/harness-save';
import { createMainChat, switchToMainChat, useMainChat } from '@/hooks/use-main-chat';
import { apiErrorText } from '@/lib/api/client';
import type { HarnessId } from '@/lib/harness/registry';
import type { DefaultEffortLevel } from '@/db/types';
import { Card, PrimaryButton, Says } from './onboarding-ui';
import type { HarnessCheck } from './use-harness-check';
import { useOnboardingProgress } from './use-onboarding-progress';

/**
 * Make it the harness Ri runs on, and start the (still empty) main chat over
 * on it if the chat was made on anything else: a chat's harness, model and
 * effort are fixed when it's created, and a new home's first chat is made
 * before any harness is known. Also what the first run's model line saves
 * through when the person changes the pick (`onboarding-default-model.tsx`).
 */
export function useApplyHarness() {
  const qc = useQueryClient();
  const { data: mainChat } = useMainChat(null);
  const progress = useOnboardingProgress();
  return async (input: { harness: HarnessId; model?: string; variant?: string | null; effort?: DefaultEffortLevel | null; serviceTier?: string | null; ultracode?: boolean }) => {
    const saved = await saveHarnessSetup(input);
    // What reads the default (the model line, the model menus) catches up,
    // as it does after "Make default" (`useSetDefaultSelection`).
    void qc.invalidateQueries({ queryKey: trpc.userState.list.queryKey({}) });
    void qc.invalidateQueries({ queryKey: trpc.harness.modelsGet.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.harness.harnessesGet.pathKey() });
    const session = mainChat?.session;
    if (
      session?.harness !== saved.harness ||
      session.model !== saved.model ||
      (session.modelVariant ?? null) !== saved.variant ||
      (session.effort ?? null) !== saved.effort ||
      (session.serviceTier ?? null) !== (saved.serviceTier ?? null) ||
      (session.ultracode ?? false) !== (saved.ultracode ?? false)
    ) {
      const fresh = await createMainChat(null, {
        providerId: saved.harness,
        model: saved.model,
        variant: saved.variant ?? undefined,
        effort: saved.effort ?? undefined,
        serviceTier: saved.serviceTier ?? undefined,
        ultracode: saved.ultracode,
      });
      // The conversation goes to the new chat before it's shown, so its
      // answers are there when the chat opens (even after a reload).
      if (session) await progress.moveChat(session.id, fresh.session.id);
      await switchToMainChat(qc, null, fresh);
    }
  };
}

/** What the assistant says at the harness step, while it checks and when it needs a hand. */
export function harnessLines(check: HarnessCheck | undefined): ReactNode {
  if (!check || check.status === 'ready') {
    return <Says>One moment, I’m checking which coding tools I can think with on this computer.</Says>;
  }
  const installed = Object.values(check.reports).some((r) => r?.binary.installed);
  return (
    <>
      <Says>
        Before we go on, I need a way to think. I work through a coding tool on your computer, like Claude Code or Codex,
        {installed ? ' and the one here needs a hand.' : ' and I couldn’t find one yet.'}
      </Says>
      <Says>
        Pick one below. I’ll check it’s signed in and send it one short request to be sure it answers.
      </Says>
    </>
  );
}

/**
 * The harness step. Ready from the background check: saved without a word
 * and the conversation moves on (the reply is empty, which isn't shown).
 * Otherwise the picker, starting on what was found, with Continue once a
 * real request has answered.
 */
export function HarnessStep({
  check,
  onDone,
  onBusy,
}: {
  check: HarnessCheck | undefined;
  onDone: (reply: string) => void;
  /**
   * While it's saving. The default is saved first, and the empty chat is
   * replaced after, so the conversation mustn't take the saved default as
   * "set up elsewhere" and move on while the chat is still being replaced:
   * a message written then would go to the chat being retired.
   */
  onBusy?: (busy: boolean) => void;
}) {
  const apply = useApplyHarness();
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (check?.status !== 'ready' || started.current) return;
    started.current = true;
    onBusy?.(true);
    apply({ harness: check.harness })
      .then(() => onDone(''))
      .catch((err) => setFailed(apiErrorText(err)))
      .finally(() => onBusy?.(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the check lands ready
  }, [check]);

  if (!check || (check.status === 'ready' && !failed)) {
    return (
      <div className="flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
        <Loader2 size={12} className="animate-spin" /> Checking
      </div>
    );
  }
  return (
    <HarnessPicker
      suggested={check.status === 'attention' ? check.suggested : check.harness}
      problem={failed ?? (check.status === 'attention' ? check.problem : null)}
      onSave={async (state) => {
        onBusy?.(true);
        try {
          await apply({ harness: state.harness, model: state.model });
          onDone(`Use ${harnessName(state.harness)}`);
        } finally {
          onBusy?.(false);
        }
      }}
    />
  );
}

function HarnessPicker({
  suggested,
  problem,
  onSave,
}: {
  suggested: HarnessId;
  problem: string | null;
  onSave: (state: HarnessSetupState) => Promise<void>;
}) {
  const [state, setState] = useState<HarnessSetupState>(() => initialHarnessSetup(suggested));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = harnessSetupReady(state);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(state);
    } catch (err) {
      setError(apiErrorText(err));
      setSaving(false);
    }
  };

  return (
    <Card>
      {problem && (
        <Callout as="p" padding="sm" density="compact" tone={"warning"} className="mb-3">
          {problem}
        </Callout>
      )}
      <HarnessSetup
        state={state}
        update={(patch) => setState((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }))}
      />
      {error && (
        <Callout as="p" padding="sm" density="compact" tone={"error"} className="mt-3">
          {error}
        </Callout>
      )}
      <div className="mt-3 flex justify-end border-t border-border pt-3">
        <PrimaryButton disabled={!ready} busy={saving} onClick={() => void save()}>
          Continue <ArrowRight size={12} />
        </PrimaryButton>
      </div>
    </Card>
  );
}
