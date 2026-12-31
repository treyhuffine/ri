'use client';

import { Button } from '@/components/system/button';
import { SkillLibrary } from '@/components/skills/skill-library';
import { Loader2 } from 'lucide-react';
import { useSkills } from '@/hooks/use-skills';
import { useDashboard } from '@/contexts/dashboard-context';
import { openSettings } from '@/components/settings/settings-store';
import { NewSkillButton, SkillTile } from '@/components/settings/sections/plugins/skills-catalog';
import type { WorkspaceRecord } from '@/db/types';
import { useAgentConfigurationScope } from '@/components/workspaces/agent-placement-controls';

/**
 * This agent's own skills: the project skills in its folder
 * (.claude/skills), which its chats and executions use and which the repo
 * shares with anyone who pulls it (docs/skills.md). It also gets every Ri
 * skill and every global skill, said in one line rather than listed. New
 * skill starts a draft, which goes in a project when it's installed.
 */
export function AgentSkillsSection({ workspace }: { workspace: WorkspaceRecord }) {
  const { personalTools, canConfigure } = useAgentConfigurationScope();
  if (!personalTools) return <section className="space-y-3"><h3 className="text-sm font-semibold">Skills</h3><SkillLibrary canManage={canConfigure} /></section>;
  return <PersonalAgentSkills workspace={workspace} />;
}

function PersonalAgentSkills({ workspace }: { workspace: WorkspaceRecord }) {
  const { data, isLoading } = useSkills();
  const { openSkill } = useDashboard();
  const skills = (data?.skills ?? []).filter(
    (s) => s.location.kind === 'project' && s.location.workspaceId === workspace.id,
  );
  const onThisComputer = (data?.projects ?? []).some((p) => p.workspaceId === workspace.id);
  const shared = (data?.skills ?? []).filter((s) => s.location.kind === 'ri' || s.location.kind === 'global').length;

  return (
    <section className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">Skills</h3>
          {onThisComputer && <NewSkillButton />}
        </div>
        <p className="text-[12px] leading-normal text-muted-foreground">
          Skills in this project&apos;s folder. Its chats and executions use them, and anyone who pulls the repo gets
          them once they&apos;re committed. It also uses {shared === 1 ? 'your 1 Ri and global skill' : `your ${shared} Ri and global skills`}
          {' '}(see{' '}
          <Button
            onClick={() => openSettings('plugins', { anchor: 'skills' })}
            variant="link"
            size="sm"
          >
            Skills
          </Button>
          ).
        </p>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
          <Loader2 size={14} className="animate-spin" /> Loading skills…
        </div>
      ) : (
        <>
          {skills.length > 0 && (
            <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
              {skills.map((skill) => (
                <SkillTile key={skill.ref} skill={skill} onOpen={() => openSkill(skill.ref)} />
              ))}
            </div>
          )}
          {!onThisComputer && (
            <p className="text-[12px] text-muted-foreground/80">
              This agent&apos;s folder isn&apos;t on this computer, so its skills are managed where it lives.
            </p>
          )}
        </>
      )}
    </section>
  );
}
