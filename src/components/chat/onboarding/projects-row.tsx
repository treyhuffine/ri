'use client';

import { useState } from 'react';
import { openSettings } from '@/components/settings/settings-store';
import { Button } from '@/components/system/button';
import { ChoiceRow } from '@/components/system/choice-row';
import { Tip } from '@/components/ui/tip';
import { WorkspaceCreateModal } from '@/components/workspaces/workspace-create-modal';
import { useWorkspaces } from '@/hooks/use-workspaces';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { canRetryImport, importDiscoveryQuery, retryImport, useImportRun, type ImportRun } from './import-runner';
import { ACTIVE_CHATS, ACTIVE_DAYS, chosenProjects, nameSome, plural, setupProjects, type SetupProject } from './project-selection';
import { SetupRow, Small } from './setup-row';
import { setSetup, useSetup } from './setup-store';

/** This computer's projects, filled in with the ones they're working on. `again`: Start has been pressed. */
export function ProjectsRow({ again = false }: { again?: boolean }) {
  const run = useImportRun();
  if (run) return <ImportingRow run={run} />;
  return again ? <BroughtInRow /> : <ChooseRow />;
}

function ChooseRow() {
  const { projects: picked } = useSetup();
  const { data, isPending, isError, refetch } = useQuery(importDiscoveryQuery());
  const { data: agents } = useWorkspaces({ status: 'active' });
  const [adding, setAdding] = useState(false);
  const addFolder = <WorkspaceCreateModal open={adding} onOpenChange={setAdding} />;

  if (isPending) {
    return (
      <SetupRow id="projects" label="Projects" mark="busy">
        <span role="status" className="truncate text-muted-foreground">Looking for the ones you’re working on</span>
      </SetupRow>
    );
  }
  const projects = data ? setupProjects(data) : [];
  if (projects.length === 0) {
    const mine = agents?.length ?? 0;
    return (
      <>
        <SetupRow
          id="projects"
          label="Projects"
          mark={mine > 0 ? 'done' : 'needed'}
          hint={mine > 0 ? nameSome(agents!.map((agent) => agent.name)) : isError ? 'Couldn’t look for them.' : 'Add a folder and an agent can work in it'}
          action={isError && mine === 0 ? 'Try again' : 'Add a folder'}
          onAction={() => (isError && mine === 0 ? void refetch() : setAdding(true))}
        >
          {mine > 0 && <span className="shrink-0">{plural(mine, 'agent')}</span>}
        </SetupRow>
        {addFolder}
      </>
    );
  }

  const chosen = chosenProjects(projects, picked);
  return (
    <>
      <SetupRow
        id="projects"
        label="Projects"
        mark={chosen.length > 0 ? 'done' : 'needed'}
        hint={chosen.length > 0 ? nameSome(chosen.map((project) => project.name)) : `${plural(projects.length, 'project')} here`}
        action="Choose"
        bodyLabel="Done"
        body={() => <ProjectList projects={projects} chosen={chosen} onAddFolder={() => setAdding(true)} />}
      >
        <span className="shrink-0">{chosenLabel(chosen, picked)}</span>
      </SetupRow>
      {addFolder}
    </>
  );
}

/** "11 active projects" as they were found, "4 projects" once they've chosen. */
export function chosenLabel(chosen: readonly SetupProject[], picked: readonly string[] | null): string {
  if (chosen.length === 0) return 'None for now';
  return picked ? plural(chosen.length, 'project') : `${chosen.length} active ${chosen.length === 1 ? 'project' : 'projects'}`;
}

function ProjectList({ projects, chosen, onAddFolder }: { projects: SetupProject[]; chosen: SetupProject[]; onAddFolder: () => void }) {
  const ticked = new Set(chosen.map((project) => project.folder));
  // The active ones, and the rest when asked. A home with none shows them all.
  const active = projects.filter((project) => project.active);
  const [all, setAll] = useState(active.length === 0 || projects.some((project) => !project.active && ticked.has(project.folder)));
  const shown = all ? projects : active;
  const pick = (folders: Iterable<string>) => setSetup({ projects: [...folders] });
  const toggle = (folder: string) => {
    const next = new Set(ticked);
    if (!next.delete(folder)) next.add(folder);
    pick(next);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Small>
        {active.length > 0
          ? `Projects from the last ${ACTIVE_DAYS} days with ${ACTIVE_CHATS} or more chats. Each becomes an agent, with all its chats.`
          : 'Each one you tick becomes an agent, with all its chats.'}
      </Small>
      <div className="flex flex-col gap-0.5">
        {shown.map((project) => {
          const on = ticked.has(project.folder);
          return (
            <Tip key={project.folder} label={project.folder}>
              <ChoiceRow
                indicator="checkbox"
                surface="plain"
                density="compact"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(project.folder)}
                className="flex items-center gap-2.5 text-left"
              >
                <span className="min-w-0 truncate text-[12.5px] text-foreground">{project.name}</span>
                <span className="shrink-0 text-[11.5px] text-muted-foreground">{plural(project.sessionKeys.length, 'chat')}</span>
                <span className="ml-auto hidden min-w-0 truncate text-[11.5px] text-muted-foreground @min-[440px]:inline">{project.sources.join(', ')}</span>
              </ChoiceRow>
            </Tip>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px] text-muted-foreground">
        {!all && active.length < projects.length && (
          <Button type="button" variant="link" size="sm" onClick={() => setAll(true)}>Show {projects.length - active.length} more</Button>
        )}
        <Button type="button" variant="link" size="sm" onClick={() => pick([...ticked, ...shown.map((project) => project.folder)])}>Select all</Button>
        <Button type="button" variant="link" size="sm" onClick={() => pick([])}>Select none</Button>
        <Button type="button" variant="link" size="sm" onClick={onAddFolder}>Add a folder</Button>
      </div>
    </div>
  );
}

/** After Start, with nothing coming in: Start was what brought ticked ones in, so more come in through Settings. */
function BroughtInRow() {
  const { data: agents, isPending } = useWorkspaces({ status: 'active' });
  const count = agents?.length ?? 0;
  return (
    <SetupRow
      id="projects"
      label="Projects"
      mark={isPending ? 'busy' : count > 0 ? 'done' : 'needed'}
      hint={count > 0 ? nameSome(agents!.map((agent) => agent.name)) : isPending ? undefined : 'Bring some in, and each becomes an agent'}
      action={count > 0 ? 'Add more' : 'Add'}
      onAction={() => openSettings('imports')}
    >
      {!isPending && <span className="shrink-0">{count > 0 ? plural(count, 'agent') : 'None yet'}</span>}
    </SetupRow>
  );
}

/** After Start: how they're coming in, and the way to bring in more. */
function ImportingRow({ run }: { run: ImportRun }) {
  const qc = useQueryClient();
  const busy = run.status === 'looking' || run.status === 'running';
  const failed = run.status === 'failed';
  const retry = canRetryImport(run);
  return (
    <SetupRow
      id="projects"
      label="Projects"
      mark={busy ? 'busy' : failed ? 'needed' : 'done'}
      hint={failed ? run.error : importProgressLabel(run) ?? importMissedLabel(run) ?? nameSome(run.projects.map((project) => project.name))}
      action={busy ? undefined : retry ? 'Try again' : 'Add more'}
      onAction={() => (retry ? void retryImport(qc) : openSettings('imports'))}
    >
      <span className="shrink-0">{importLabel(run)}</span>
    </SetupRow>
  );
}

export function importLabel(run: ImportRun): string {
  switch (run.status) {
    case 'looking': return 'Looking for your projects';
    case 'running': return `${plural(run.projects.length, 'project')} coming in`;
    case 'done': return `${plural(run.projects.length, 'project')} brought in`;
    case 'failed': return run.projects.length > 0 ? 'Not all your projects came in' : 'Couldn’t look for your projects';
  }
}

/** "3 chats couldn’t come in", when that's how it ended. */
export function importMissedLabel(run: ImportRun): string | null {
  return run.status === 'done' && run.missed ? `${plural(run.missed, 'chat')} couldn’t come in` : null;
}

/** "140 of 397 chats", once the first is through. */
export function importProgressLabel(run: ImportRun): string | null {
  if (run.status !== 'running' || !run.progress?.done) return null;
  return `${run.progress.done.toLocaleString()} of ${plural(run.progress.total, 'chat')}`;
}
