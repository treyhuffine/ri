'use client';

import { setHarnessAuthentication } from '@/hooks/use-harness-connection';

import { autoHarness, suggestedHarness, type HarnessReports } from '@/components/onboarding/harness-pick';
import type { HarnessAuthReport } from '@/components/onboarding/harness-setup';
import { apiErrorText } from '@/lib/api/client';
import { HARNESS_IDS, type HarnessId } from '@/lib/harness/registry';
import { trpcClient } from '@/lib/trpc/client';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

export type HarnessCheck =
  | { status: 'ready'; harness: HarnessId; report: HarnessAuthReport }
  | { status: 'attention'; suggested: HarnessId; reports: HarnessReports; problem: string | null };

/**
 * The check behind the first run's harness step, started as soon as the
 * conversation opens so it's usually done before the step comes up: every
 * harness's sign-in at once (fast), then one real request to the one it can
 * set up without asking (a few seconds). Ready means the step finishes
 * silently. Anything else shows the picker with what was found.
 *
 * Cached for the page's life, so moving through the conversation never
 * repeats the round trip.
 */
export function useHarnessCheck(enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['onboarding', 'harness-check'],
    queryFn: () => runHarnessCheck(queryClient),
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export async function runHarnessCheck(queryClient: QueryClient): Promise<HarnessCheck> {
  const entries = await Promise.all(
    HARNESS_IDS.map(async (id) => {
      const result = await trpcClient.harness.authPost.mutate({ body: { harness: id } }).catch(() => null);
      const report = result && setHarnessAuthentication(queryClient, id, result);
      return [id, report] as const;
    }),
  );
  const reports: HarnessReports = Object.fromEntries(entries);
  const harness = autoHarness(reports);
  if (!harness) return { status: 'attention', suggested: suggestedHarness(reports), reports, problem: null };
  try {
    const verify = await trpcClient.harness.verifyPost.mutate({body: { harness }});
    const report = verify.authentication && setHarnessAuthentication(queryClient, harness, verify.authentication);
    if (report) reports[harness] = report;
    // Credentials may change during verification. Only the final check can approve setup.
    if (verify.ok && report && autoHarness({ [harness]: report }) === harness) {
      return { status: 'ready', harness, report };
    }
    return { status: 'attention', suggested: harness, reports, problem: verify.errorMessage ?? null };
  } catch (err) {
    return { status: 'attention', suggested: harness, reports, problem: apiErrorText(err) };
  }
}
