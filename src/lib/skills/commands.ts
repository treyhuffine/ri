import {
  discoverSkillCommands,
  reconcileSkillCommands,
  type RuntimeCommandInventory,
  type SkillCommandDescriptor,
} from '@agentex/agent';
import { getSkillUsageScores } from '@/lib/db/queries';
import { resolveSkillDirsForSession, type ResolveSkillsOptions } from '@/lib/executor/skills';
import { hasGoals } from '@/lib/goals/goal';
import type { HarnessId } from '@/lib/harness/registry';

/** Ri's own commands: `/goal` where the harness has goals (docs/goals.md). */
export function builtInCommands(harness: HarnessId): SkillCommandDescriptor[] {
  if (!hasGoals(harness)) return [];
  return [{
    id: 'ri:goal',
    name: 'goal',
    description: "Work toward a goal until it's done, without stopping after each turn.",
    argumentHint: 'what done looks like',
    source: 'app',
    userInvocable: true,
    available: true,
    execution: { kind: 'provider-slash', provider: harness, commandText: '/goal' },
  }];
}

/** The same installed skills before launch and in a chat, with runtime availability when known. */
export async function chatSkillCommands(input: {
  cwd: string;
  harness: HarnessId;
  inventory?: RuntimeCommandInventory | null;
  skillPlan?: ResolveSkillsOptions;
}) {
  const { commands, diagnostics } = await discoverSkillCommands({
    cwd: input.cwd,
    skillDirs: resolveSkillDirsForSession(input.cwd, input.skillPlan),
    includeInstalled: 'all',
    runtime: input.harness,
  });
  const reconciled = reconcileSkillCommands({
    discovered: commands,
    inventory: input.inventory,
    provider: input.harness,
  });
  const usage = getSkillUsageScores();
  // A built-in's name is taken: the harness lists its own `/goal` too.
  const builtIn = builtInCommands(input.harness);
  const taken = new Set(builtIn.map((command) => command.name));
  return {
    commands: [...builtIn, ...reconciled.filter((command) => !taken.has(command.name.toLowerCase()))]
      .filter(cmd => cmd.userInvocable !== false && cmd.available !== false)
      .map(cmd => {
        const frecency = usage.get(cmd.name.toLowerCase());
        return frecency ? { ...cmd, frecency } : cmd;
      }),
    diagnostics,
    inventorySource: input.inventory?.source ?? 'none',
  };
}
