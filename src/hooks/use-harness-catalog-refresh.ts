'use client';

import { useQueries } from '@tanstack/react-query';
import { HARNESS_IDS } from '@/lib/harness/registry';
import { useHarnessConnections } from './use-harness-connection';
import { harnessModelsQueryOptions, MODEL_CATALOG_POLL_MS } from './use-harness-models';

/** One query per connected harness, reused by every picker on this page. */
export function useHarnessCatalogRefresh() {
  const connections = useHarnessConnections(HARNESS_IDS, true, MODEL_CATALOG_POLL_MS);
  useQueries({ queries: connections.map(({ harness, connection }) =>
    harnessModelsQueryOptions(harness, { catalog: true, enabled: connection.connected }),
  ) });
}
