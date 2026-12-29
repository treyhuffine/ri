'use client';

import { setHarnessAuthentication } from '@/hooks/use-harness-connection';

import { AUTO_HARNESSES, autoHarness, suggestedHarness, type HarnessReports } from '@/components/onboarding/harness-pick';
import type { HarnessAuthResponse } from '@/lib/server/operations/harness/auth';
import { apiErrorText } from '@/lib/api/client';
import { HARNESS_IDS, type HarnessId } from '@/lib/harness/registry';
import { trpcClient } from '@/lib/trpc/client';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

export type HarnessCheck =
  | { status: 'ready'; harness: HarnessId; report: HarnessAuthResponse }
  | { status: 'attention'; suggested: HarnessId; reports: HarnessReports; problem: string | null };

/**
 * The check behind the setup card's "Runs on" line, started as soon as the
 * card opens: every tool's sign-in at once (fast), then one real request to
 * each one it can set up without asking, in order, until one answers (a few
 * seconds). A tool that's signed in but doesn't answer never holds up the
 * next. Anything else is for the person, with what was found.
 *
 * Cached for the page's life, so redrawing the card never repeats it.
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
  const signIn = async (id: HarnessId) => {
    const result = await trpcClient.harness.authPost.mutate({ body: { harness: id } }).catch(() => null);
    return result && setHarnessAuthentication(queryClient, id, result);
  };
  const checks = new Map(HARNESS_IDS.map((id) => [id, signIn(id)] as const));
  const failed: { harness: HarnessId; report: HarnessAuthResponse; problem: string | null }[] = [];

  for (const harness of AUTO_HARNESSES) {
    const before = await checks.get(harness);
    if (!before || autoHarness({ [harness]: before }) !== harness) continue;
    try {
      const verify = await trpcClient.harness.verifyPost.mutate({ body: { harness } });
      // Credentials may change during verification. Only the final check can approve setup.
      const after = verify.authentication && setHarnessAuthentication(queryClient, harness, verify.authentication);
      if (verify.ok && after && autoHarness({ [harness]: after }) === harness) return { status: 'ready', harness, report: after };
      failed.push({ harness, report: after ?? before, problem: verify.errorMessage ?? null });
    } catch (err) {
      failed.push({ harness, report: before, problem: apiErrorText(err) });
    }
  }

  const reports: HarnessReports = Object.fromEntries(await Promise.all([...checks].map(async ([id, check]) => [id, await check] as const)));
  for (const { harness, report } of failed) reports[harness] = report;
  return { status: 'attention', suggested: failed[0]?.harness ?? suggestedHarness(reports), reports, problem: failed[0]?.problem ?? null };
}
