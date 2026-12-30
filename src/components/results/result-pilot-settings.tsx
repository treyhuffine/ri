'use client';
import { Card } from '@/components/system/card';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Switch } from '@/components/ui/switch';
import { useResultCapabilities } from '@/hooks/use-results';
import { workResultsApi } from '@/lib/api/results';
import { apiErrorText } from '@/lib/api/client';

export function ResultPilotSettings({ canConfigure = true }: { canConfigure?: boolean }) {
  const capabilities = useResultCapabilities();
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: workResultsApi.setCapabilities,
    onSuccess: (value) => qc.setQueryData(['results', 'capabilities'], value),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['results'] }); },
  });
  if (capabilities.error) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[12px] font-medium text-foreground">Handoffs</h3>
      <Card padding="md" className="space-y-3">
        <label className="flex items-center justify-between gap-3"><div><p className="text-sm">Handoffs</p><p className="text-[11px] text-muted-foreground">When a chat finishes work, it shows under its final message: where to open it, screenshots, the calls it made and what happens next.</p></div><Switch checked={capabilities.data?.handoffsEnabled ?? false} disabled={!canConfigure || !capabilities.data || update.isPending} onCheckedChange={(handoffsEnabled) => update.mutate({ handoffsEnabled })} /></label>
        <label className="flex items-center justify-between gap-3"><div><p className="text-sm">Reviews by another agent</p><p className="text-[11px] text-muted-foreground">Another agent reviews a handoff when you ask for it in the chat, or every time for an agent set to.</p></div><Switch checked={capabilities.data?.aiReviewEnabled ?? false} disabled={!canConfigure || !capabilities.data?.handoffsEnabled || update.isPending} onCheckedChange={(aiReviewEnabled) => update.mutate({ aiReviewEnabled })} /></label>
        <p className="text-[11px] text-muted-foreground">Both are on unless you turn them off. Turning them off keeps saved handoffs readable.</p>
        {update.error && <p role="alert" className="text-xs text-destructive">{apiErrorText(update.error)}</p>}
      </Card>
    </section>
  );
}
