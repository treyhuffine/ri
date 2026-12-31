'use client';
import { Callout } from '@/components/system/callout';

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
/**
 * Minimal run detail view at /runs/<id>. Covers the failure-banner
 * "view last failed run" link plus a generic landing for CLI URLs. The
 * full transcript lives at the chat session — when the run has a chat,
 * we offer a deep link to it.
 */

import { useParams, useRouter } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { runsApi } from '@/lib/api/triggers';
import { useTask } from '@/hooks/use-tasks';
import { useNote } from '@/hooks/use-notes';
import type { RunArtifactRef, RunRecord } from '@/db/types';

export default function RunDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id;
  const { data: run, isLoading } = useQuery<RunRecord>({
    queryKey: ['run', id],
    queryFn: () => runsApi.get(id!),
    enabled: !!id,
  });

  if (isLoading || !run) {
    return (
      <div className="min-h-dvh bg-background text-foreground flex items-center justify-center">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-background text-foreground font-sans">
      <header className="border-b border-border px-6 py-4 flex items-center gap-3 sticky top-0 bg-background z-10">
        <IconButton
          onClick={() => router.back()}
          label="Back to runs"
          variant="ghost"
          size="sm"
        >
          <ArrowLeft size={16} />
        </IconButton>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold truncate">Run {run.id.slice(0, 8)}</h1>
          <p className="text-[11px] text-muted-foreground">
            trigger={run.triggerKind} · status={run.status}
          </p>
        </div>
        {run.chatSessionId && (
          <Button asChild variant="secondary" size="sm"><Link href={`/?session=${run.chatSessionId}`}>
            Open chat
          </Link></Button>
        )}
      </header>

      <main className="px-6 py-6 max-w-3xl mx-auto space-y-4">
        {run.errorMessage && (
          <Callout as="section" padding="md" tone={"error"} >
            <p className="text-[11px] text-destructive">
              Error
            </p>
            <p className="text-sm text-destructive font-mono mt-1 whitespace-pre-wrap">
              {run.errorMessage}
            </p>
            {run.errorCode && (
              <p className="text-[11px] text-muted-foreground mt-1">
                Code: <code className="font-mono">{run.errorCode}</code>
              </p>
            )}
          </Callout>
        )}

        {run.summary && (
          <section>
            <p className="text-[11px] text-muted-foreground">
              Summary
            </p>
            <p className="text-sm mt-1">{run.summary}</p>
          </section>
        )}

        <section className="text-[12px] text-muted-foreground space-y-1">
          {run.startedAt && <p>Started: {run.startedAt}</p>}
          {run.completedAt && <p>Completed: {run.completedAt}</p>}
          {run.durationMs != null && <p>Duration: {Math.round(run.durationMs / 1000)}s</p>}
          {run.model && <p>Model: {run.model}</p>}
          {run.costUsd != null && <p>Cost: ${(run.costUsd ?? 0).toFixed(6)}</p>}
          {run.inputTokens != null && (
            <p>
              Tokens: in {run.inputTokens?.toLocaleString()} / out{' '}
              {run.outputTokens?.toLocaleString()} / cached{' '}
              {run.cachedInputTokens?.toLocaleString()}
            </p>
          )}
        </section>

        {Array.isArray(run.artifactRefs) && run.artifactRefs.length > 0 && (
          <section>
            <p className="text-[11px] text-muted-foreground mb-1">
              What it changed
            </p>
            <p className="text-[11px] text-muted-foreground mb-2">
              Open a task or note to see its history and undo a change.
            </p>
            <ul className="space-y-1">
              {run.artifactRefs.map((ref) => (
                <ArtifactRow key={`${ref.kind}:${ref.id}`} artifact={ref} />
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

const KIND_LABEL: Record<RunArtifactRef['kind'], string> = {
  task: 'Task',
  note: 'Note',
  workspace: 'Agent',
  memory: 'Memory',
};

/** One changed entity: its title, linked to where its history and undo live. */
function ArtifactRow({ artifact }: { artifact: RunArtifactRef }) {
  const task = useTask(artifact.kind === 'task' ? artifact.id : null);
  const note = useNote(artifact.kind === 'note' ? artifact.id : null);
  const entity = artifact.kind === 'task' ? task : artifact.kind === 'note' ? note : null;
  const title = (entity?.data as { title?: string | null } | undefined)?.title;
  const href =
    artifact.kind === 'task' ? `/task/${artifact.id}` : artifact.kind === 'note' ? `/note/${artifact.id}` : null;
  const label = title || (entity?.isError ? 'No longer exists' : entity?.isLoading ? 'Loading…' : artifact.id);

  return (
    <li className="flex items-center gap-2 text-sm">
      <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{KIND_LABEL[artifact.kind]}</span>
      {href && !entity?.isError ? (
        <Link href={href} className="truncate hover:underline">
          {label}
        </Link>
      ) : (
        <span className="truncate text-muted-foreground">{label}</span>
      )}
    </li>
  );
}
