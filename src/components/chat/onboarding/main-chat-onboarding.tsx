'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { MainChatIntroPanel, useAppMainChatIntro, useEmptyChatActions } from '@/components/chat/main-chat-intro';
import { installAgentSkill } from '@/components/onboarding/agent-skill-install';
import { Button } from '@/components/system/button';
import { useMainChat } from '@/hooks/use-main-chat';
import { useCoordinatorName, useUserState } from '@/hooks/use-user-state';
import { resumeImport } from './import-runner';
import { SetupCard } from './setup-card';
import { SetupDone } from './setup-done';
import { Says, Turn } from './setup-row';
import { setSetup, useSetup } from './setup-store';
import { useFinishSetup } from './use-finish-setup';

/** User state read within this long counts as read just now. */
const FRESH_MS = 10_000;

/**
 * What an empty main chat shows. A new Ri shows its setup card
 * (`SetupCard`), and that's its whole setup: there's no wizard in front of
 * the app, and nothing else has to wait for it. Once Start is pressed the
 * same chat shows what's still coming in and asks for the first task
 * (`SetupDone`). Every empty main chat after that opens on the usual intro.
 *
 * The home records only that it's set up. Writing in the chat instead of
 * pressing Start leaves that open, so the next empty main chat offers the
 * card again. See docs/main-chat-onboarding.md.
 */
export function MainChatOnboarding() {
  const { data: userState, dataUpdatedAt, refetch } = useUserState();
  const { data: mainChat } = useMainChat(null);
  const chatId = mainChat?.session?.id ?? null;
  const intro = useAppMainChatIntro(useCoordinatorName());
  const actions = useEmptyChatActions();
  const setup = useSetup();
  const finish = useFinishSetup();

  // This page was reloaded while projects were coming in.
  const qc = useQueryClient();
  useEffect(() => resumeImport(qc), [qc]);

  // Another window may have finished setup since this was cached, so the
  // card waits for a fresh read. Right after the page opens it already is.
  const [current, setCurrent] = useState(() => Date.now() - dataUpdatedAt < FRESH_MS);
  useEffect(() => {
    if (current) return;
    let open = true;
    void refetch().finally(() => { if (open) setCurrent(true); });
    return () => { open = false; };
  }, [current, refetch]);

  const isNew = !!userState && !userState.coordinatorIntroducedAt && !userState.onboardedAt;

  // Ri's skills go into every tool's skill folder as a new home opens,
  // before one is picked, so whichever is used or switched to later already
  // has them (`installAgentSkill`).
  const skillAsked = useRef(false);
  useEffect(() => {
    if (!isNew || skillAsked.current) return;
    skillAsked.current = true;
    void installAgentSkill();
  }, [isNew]);

  // A home set up before this was recorded has nothing to be asked.
  const recorded = useRef(false);
  const wasSetUp = !!userState?.onboardedAt && !userState.coordinatorIntroducedAt;
  useEffect(() => {
    if (!wasSetUp || recorded.current) return;
    recorded.current = true;
    void finish();
  }, [wasSetUp, finish]);

  const usual = <MainChatIntroPanel intro={intro} onSend={actions.send} onDraft={actions.draft} disabled={actions.disabled} />;
  const startedHere = !!chatId && setup.startedIn === chatId;

  if (startedHere) return <Column>{setup.reopened ? <SetupCard again /> : <SetupDone />}</Column>;
  if (!userState || !chatId) return <div className="flex-1" />;
  if (!isNew) return usual;
  if (!current) return <div className="flex-1" />;
  if (setup.aside) {
    return (
      <Column>
        <Turn>
          <Says>Have a look around. I can’t answer until I have an AI tool to run on, so finish setting up when you’re ready.</Says>
        </Turn>
        <div>
          <Button type="button" variant="primary" size="md" onClick={() => setSetup({ aside: false })}>Finish setting up</Button>
        </div>
      </Column>
    );
  }
  return <Column><SetupCard /></Column>;
}

function Column({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col scrolls-down wrap-break-word">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-3.5 pt-4 pb-6 sm:px-5">{children}</div>
    </div>
  );
}
