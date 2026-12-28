'use client';
import { Card } from '@/components/system/card';

import { TextArea } from '@/components/system/text-area';

import { Button } from '@/components/system/button';
import { useState } from 'react';
import { ShieldCheck, Wrench, Loader2 } from 'lucide-react';
import { useResolvePendingInput, useSession } from '@/hooks/use-execution';
import { toolDisplayName } from '@/lib/executions/tool-display';
import { harnessDefinition } from '@/lib/harness/registry';
import { PERMISSION_MODE_META } from '@/lib/permission-modes';
import { apiErrorText } from '@/lib/api/client';
import type { PendingPermission } from '@/lib/api/sessions';

export function PermissionCard({
  pending,
  sessionId,
}: {
  pending: PendingPermission;
  sessionId: string;
}) {
  const resolve = useResolvePendingInput(sessionId);
  const { data: session } = useSession(sessionId);
  const [denyReason, setDenyReason] = useState('');
  const [showDenyInput, setShowDenyInput] = useState(false);

  const allow = (enableAutoMode = false) =>
    resolve.mutate({ requestId: pending.requestId, body: { allow: true, ...(enableAutoMode ? { enableAutoMode: true } : {}) } });
  const canEnableAuto = session && session.surfaceKind !== 'result_review' && session.permissionMode !== 'auto_all';

  const deny = () =>
    resolve.mutate({
      requestId: pending.requestId,
      body: { allow: false, message: denyReason.trim() || undefined },
    });

  return (
    <Card padding="none" className="overflow-hidden animate-in fade-in slide-in-from-bottom-1">
      <div className="flex items-center gap-2.5 px-3.5 py-2 bg-blue-500/5 border-b border-blue-500/20">
        <ShieldCheck size={12} className="text-blue-500 shrink-0" />
        <div className="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[11.5px] font-semibold text-foreground">
            {session ? `${harnessDefinition(session.harness).name} requests permission` : 'Permission requested'}
          </span>
          <span className="text-[10.5px] text-muted-foreground/70 font-mono truncate">
            {toolDisplayName(pending.toolName)}
          </span>
        </div>
      </div>

      <div className="px-4 py-3">
        {session && (
          <p className="text-[11.5px] text-muted-foreground mb-2">
            Current mode: {PERMISSION_MODE_META[session.permissionMode].shortTitle}
          </p>
        )}
        {pending.title && (
          <div className="text-[12.5px] font-medium text-foreground mb-1.5 leading-snug">
            {pending.title}
          </div>
        )}
        {pending.description && (
          <div className="text-[11.5px] text-muted-foreground mb-2 leading-snug">
            {pending.description}
          </div>
        )}
        <ToolInputPreview input={pending.input} />
      </div>

      {resolve.isError && (
        <p role="alert" className="px-4 pb-2 text-[11.5px] text-destructive">{apiErrorText(resolve.error)}</p>
      )}

      {showDenyInput && (
        <div className="px-4 pb-2">
          <TextArea
            value={denyReason}
            onChange={(e) => setDenyReason(e.target.value)}
            placeholder="Optional: tell the agent why (e.g. 'use Read instead')"
            rows={2}
            className="w-full"
            autoFocus
            aria-label={'Reason for declining'}
          />
        </div>
      )}

      <div className="px-4 py-2.5 border-t border-border bg-muted/20">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={resolve.isPending}
            onClick={() => (showDenyInput ? deny() : setShowDenyInput(true))}
            variant="secondary"
            size="xs"
            tone="danger"
            className="flex-1"
          >
            {resolve.isPending && !resolve.variables?.body.allow
              ? 'Denying…'
              : showDenyInput
                ? denyReason.trim() ? 'Send deny' : 'Deny'
                : 'Deny'}
          </Button>
          <Button
            type="button"
            disabled={resolve.isPending}
            onClick={() => allow()}
            variant="primary"
            size="xs"
            className="flex-1"
          >
            {resolve.isPending && resolve.variables?.body.allow && !resolve.variables.body.enableAutoMode ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 size={10} className="animate-spin" /> Allowing
              </span>
            ) : (
              'Allow once'
            )}
          </Button>
        </div>
        {canEnableAuto && (
          <div className="mt-2">
            <Button type="button" size="xs" variant="secondary" disabled={resolve.isPending}
              onClick={() => allow(true)} className="w-full">
              {resolve.isPending && resolve.variables?.body.enableAutoMode ? 'Turning on Auto…' : 'Turn on Auto'}
            </Button>
            <p className="mt-1.5 text-[10.5px] leading-snug text-muted-foreground">
              Allow this tool and future tool calls in this chat.
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}

// ─── Tool input preview ───────────────────────────────────────

function ToolInputPreview({ input }: { input: Record<string, unknown> }) {
  // Common tool fields. Pick the one most useful for at-a-glance review.
  const path = pickString(input, ['file_path', 'path', 'notebook_path']);
  const command = pickString(input, ['command']);
  const url = pickString(input, ['url']);
  const pattern = pickString(input, ['pattern']);
  const query = pickString(input, ['query']);

  const primary = path ?? command ?? url ?? pattern ?? query;

  if (!primary) {
    return (
      <pre className="text-[10.5px] font-mono text-muted-foreground bg-muted/30 rounded p-2 max-h-24 overflow-auto whitespace-pre-wrap break-words">
        {JSON.stringify(input, null, 2).slice(0, 300)}
      </pre>
    );
  }

  return (
    <div className="flex items-start gap-2 text-[11.5px] font-mono bg-muted/30 rounded px-2 py-1.5 max-h-24 overflow-hidden">
      <Wrench size={11} className="text-muted-foreground shrink-0 mt-0.5" />
      <span className="text-foreground break-all line-clamp-3">{primary}</span>
    </div>
  );
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}
