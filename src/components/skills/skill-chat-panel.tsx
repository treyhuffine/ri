'use client';

import { SegmentedRoot, SegmentedList, SegmentedPanel } from '@/components/system/segmented-control';

import { Button } from '@/components/system/button';
import { useState } from 'react';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import { HarnessChatSession } from '@/components/chat/harness-chat';
import type { MainChatIntro } from '@/components/chat/main-chat-intro';
import type { SkillView } from '@/lib/api/skills';

import { useSkillChat, type SkillChatKind } from './use-skill-chat';
import { Tip } from '@/components/ui/tip';
import { replacementChat } from '@/hooks/use-replacement-chat';

function buildIntro(skill: SkillView): MainChatIntro {
  const empty = !skill.description?.trim() && !skill.body.trim();
  return {
    title: empty ? 'What should this skill do?' : `Work on ${skill.name} together`,
    description:
      'Explain it the way you would to a new teammate: when it comes up, what good looks like, what to watch out for. The AI writes it into the editor, and you can change anything there.',
    starters: empty
      ? [{ label: 'Describe what it does', prompt: 'This skill should ', draft: true }]
      : [
          { label: 'Finish the draft', prompt: 'Finish this skill from what is there now, as short as it can be while still working, then ask me what is missing.' },
          { label: 'Sharpen when it’s used', prompt: 'Rewrite the description so an agent reliably knows when to use this skill, and when not to.' },
          { label: 'Review it', prompt: 'Review this skill the way an expert skill author would. What would make agents follow it more reliably, and what could be cut?' },
          { label: 'Suggest a test', prompt: 'Suggest three realistic messages I could send in the Try it tab to test this skill, including one where it should not trigger.' },
        ],
  };
}

function tryIntro(skill: SkillView): MainChatIntro {
  return {
    title: 'Try it the way you’d use it',
    description:
      `This chat has ${skill.name}. Ask for something it should handle, in your own words, and watch whether the agent picks it up.`,
    starters: [{ label: 'Ask something it should handle', prompt: '', draft: true }],
  };
}

const TABS: Array<{ kind: SkillChatKind; label: string }> = [
  { kind: 'build', label: 'Build' },
  { kind: 'try', label: 'Try it' },
];

/**
 * The skill builder's chat side. Build is the chat that writes the skill
 * with you (briefed on it, see src/lib/skills/builder-brief.ts). Try it is
 * an ordinary chat that has the skill attached, wherever it lives, so you
 * can see whether an agent reaches for it. Each tab keeps its own thread.
 */
export function SkillChatPanel({ skill }: { skill: SkillView }) {
  // A skill linked in from elsewhere is edited where it lives, so it can
  // only be tried here.
  const tabs = skill.editable ? TABS : TABS.filter((t) => t.kind === 'try');
  const [tab, setTab] = useState<SkillChatKind>(tabs[0].kind);
  const [visited, setVisited] = useState<Set<SkillChatKind>>(() => new Set([tabs[0].kind]));
  const build = useSkillChat(skill.ref, 'build', { enabled: skill.editable });
  const tryChat = useSkillChat(skill.ref, 'try', { enabled: visited.has('try') });
  const chats = { build, try: tryChat };
  const active = chats[tab];

  // A try started before the skill last changed may be running the old
  // description (harnesses read it at the start), so offer a fresh one.
  const tryStale =
    tryChat.session !== null && new Date(skill.updatedAt).getTime() > new Date(tryChat.session.createdAt).getTime() + 1000;

  return (
    <SegmentedRoot
      asChild
      mode="tabs"
      value={tab}
      onChange={(kind) => {
        setTab(kind);
        setVisited((prev) => (prev.has(kind) ? prev : new Set(prev).add(kind)));
      }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-1">
          <SegmentedList
            ariaLabel="Build or try"
            options={tabs.map(({ kind, label }) => ({
              value: kind,
              label,
              dot: chats[kind].isActive ? 'working' : undefined,
              pulse: chats[kind].isActive,
            }))}
          />
          <Tip
            label={
              tab === 'build'
                ? 'Start a new builder chat (archives this one)'
                : 'Start a new try (archives this one)'
            }
          >
            <Button
              onClick={() => active.newChat.mutate()}
              disabled={active.newChat.isPending || !active.sessionId}
              variant="secondary"
              size="sm"
              className="flex items-center gap-1"
            >
              {active.newChat.isPending ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
              New
            </Button>
          </Tip>
        </div>

        {tabs
          .filter(({ kind }) => visited.has(kind))
          .map(({ kind }) => {
            const chat = chats[kind];
            return (
              <SegmentedPanel key={kind} value={kind} keepMounted className="min-h-0 flex-1 flex-col flex">
                {kind === 'try' && tryStale && (
                  <div className="flex shrink-0 items-center gap-2 border-b border-border/50 bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                    <span className="flex-1">The skill changed since this try started.</span>
                    <Button onClick={() => tryChat.newChat.mutate()} variant="secondary" size="sm">
                      Try the latest
                    </Button>
                  </div>
                )}
                {chat.sessionId ? (
                  <HarnessChatSession
                    key={chat.sessionId}
                    sessionId={chat.sessionId}
                    autoFocusComposer={kind === tab}
                    composerPlaceholder={
                      kind === 'build'
                        ? 'Tell the AI what this skill should do or change'
                        : 'Ask for something the skill should handle'
                    }
                    intro={kind === 'build' ? buildIntro(skill) : tryIntro(skill)}
                    onSwitchProvider={(next, draft) => chat.newChat.mutate(replacementChat(next, draft))}
                    switchingProvider={chat.newChat.isPending}
                  />
                ) : chat.error ? (
                  <div className="flex flex-1 items-center justify-center px-8 text-center">
                    <div>
                      <p className="text-[12px] font-semibold text-foreground">
                        Couldn&apos;t open this chat.
                      </p>
                      <Button
                        onClick={() => void chat.refetch()}
                        variant="ghost"
                        size="sm"
                        className="mt-3 inline-flex items-center gap-1"
                      >
                        <RefreshCw size={11} /> Retry
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-1 items-center justify-center">
                    <Loader2 size={16} className="animate-spin text-muted-foreground" />
                  </div>
                )}
              </SegmentedPanel>
            );
          })}
      </div>
    </SegmentedRoot>
  );
}
