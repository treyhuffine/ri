'use client';

import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { copyChatDraft } from '@/components/chat/editor/draft-storage';
import { useHomeDocumentScope } from '@/components/home/home-context';
import { saveHarnessSetup } from '@/components/onboarding/harness-save';
import { suggestedHarness, type HarnessReports } from '@/components/onboarding/harness-pick';
import type { DefaultEffortLevel, UserStateRecord } from '@/db/types';
import { createMainChat, mainChatKey, switchToMainChat } from '@/hooks/use-main-chat';
import { useUserState } from '@/hooks/use-user-state';
import { apiErrorCode, apiErrorText } from '@/lib/api/client';
import type { DefaultSelection } from '@/lib/client/default-selection';
import type { HarnessId } from '@/lib/harness/registry';
import { trpc } from '@/lib/trpc/client';
import { getSetup, setSetup, useSetup } from './setup-store';
import { useHarnessCheck } from './use-harness-check';

type HarnessInput = {
  harness: HarnessId; model?: string; variant?: string | null; effort?: DefaultEffortLevel | null;
  serviceTier?: string | null; ultracode?: boolean;
};
type CurrentChat = { session: { id: string; harness: string | null; model: string | null; modelVariant?: string | null; effort?: string | null; serviceTier?: string | null; ultracode?: boolean | null } | null };

const sameChoice = (chat: NonNullable<CurrentChat['session']>, saved: DefaultSelection) =>
  chat.harness === saved.harness
  && chat.model === saved.model
  && (chat.modelVariant ?? null) === saved.variant
  && (chat.effort ?? null) === saved.effort
  && (chat.serviceTier ?? null) === (saved.serviceTier ?? null)
  && (chat.ultracode ?? false) === (saved.ultracode ?? false);

const isEmpty = (qc: QueryClient, chatId: string) => {
  const events = qc.getQueryData<unknown[]>(['session', chatId, 'events']);
  return (events?.length ?? 0) === 0;
};

/**
 * Make it what Ri runs on, and start the (still empty) main chat over on it
 * if the chat was made on anything else: a chat's tool, model and effort are
 * fixed when it's created, and a new home's first chat is made before any
 * tool is known. What was typed in the box goes along. A chat someone has
 * already written in is left as it is, and the home has the last word on
 * that: they may have written in it from another window.
 */
export function useApplyHarness() {
  const qc = useQueryClient();
  const scope = useHomeDocumentScope();
  return async (input: HarnessInput): Promise<void> => {
    setSetup({ savingHarness: true });
    try {
      const saved = await saveHarnessSetup(input);
      // In the cache at once: the card is redrawn in the new chat, and must
      // find it saved rather than save it again.
      qc.setQueryData<UserStateRecord>(trpc.userState.list.queryKey({}), (state) => state && {
        ...state,
        defaultHarness: saved.harness,
        defaultModel: saved.model,
        defaultVariant: saved.variant,
        defaultEffort: saved.effort,
        defaultServiceTier: saved.serviceTier ?? null,
        defaultUltracode: saved.ultracode ?? false,
      });
      void qc.invalidateQueries({ queryKey: trpc.harness.modelsGet.pathKey() });
      void qc.invalidateQueries({ queryKey: trpc.harness.harnessesGet.pathKey() });

      const chat = qc.getQueryData<CurrentChat>(mainChatKey(null))?.session;
      if (chat && (sameChoice(chat, saved) || !isEmpty(qc, chat.id))) return;
      const fresh = await createMainChat(null, {
        providerId: saved.harness,
        model: saved.model,
        variant: saved.variant ?? undefined,
        effort: saved.effort ?? undefined,
        serviceTier: saved.serviceTier ?? undefined,
        ultracode: saved.ultracode,
        ifEmpty: true,
      }).catch((err) => {
        if (apiErrorCode(err) === 'main_chat_in_use') return null;
        throw err;
      });
      if (!fresh) {
        void qc.invalidateQueries({ queryKey: mainChatKey(null), exact: true });
        if (chat) void qc.invalidateQueries({ queryKey: ['session', chat.id, 'events'] });
        return;
      }
      if (chat) {
        copyChatDraft(chat.id, fresh.session.id, scope, true);
        if (getSetup().startedIn === chat.id) setSetup({ startedIn: fresh.session.id });
      }
      await switchToMainChat(qc, null, fresh);
    } finally {
      setSetup({ savingHarness: false });
    }
  };
}

/** The same, for the ways the card does it by itself: what went wrong stays on the card until it works. */
export function useSetUpHarness() {
  const apply = useApplyHarness();
  return async (input: HarnessInput): Promise<void> => {
    try {
      await apply(input);
      setSetup({ harnessProblem: null });
    } catch (err) {
      setSetup({ harnessProblem: { harness: input.harness, error: apiErrorText(err) } });
      throw err;
    }
  };
}

export type SetupHarness =
  | { status: 'checking'; found: HarnessId | null }
  | { status: 'ready' }
  /** Nothing here can be used without the person: signing in, installing, or agreeing to pay per use. */
  | { status: 'attention'; suggested: HarnessId; reports: HarnessReports; problem: string | null };

/**
 * What Ri runs on, found and saved without asking when it can be: every
 * tool's sign-in is checked as the card opens, then one short request goes
 * to the one that's signed in on a subscription (`use-harness-check.ts`).
 *
 * Saved isn't enough to start: when the empty chat couldn't be moved onto the
 * tool, the first message would go to one that may not work.
 */
export function useSetupHarness(): SetupHarness {
  const { data: userState } = useUserState();
  const saved = !!userState?.defaultHarness;
  const { data: check, error: checkError } = useHarnessCheck(!!userState && !saved);
  const setUp = useSetUpHarness();
  const { harnessProblem } = useSetup();

  const found = check?.status === 'ready' ? check.harness : null;
  useEffect(() => {
    if (saved || !found || getSetup().savingHarness) return;
    setUp({ harness: found }).catch(() => { /* The card says so. */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the check finds one
  }, [saved, found]);

  if (harnessProblem) return { status: 'attention', suggested: harnessProblem.harness, reports: check?.status === 'attention' ? check.reports : {}, problem: harnessProblem.error };
  if (saved) return { status: 'ready' };
  if (check?.status === 'attention') return check;
  if (checkError) return { status: 'attention', suggested: suggestedHarness({}), reports: {}, problem: apiErrorText(checkError) };
  return { status: 'checking', found };
}
