'use client';

import { useQuery } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc/client';

export const localAppsOptions = () => trpc.browserView.localApps.queryOptions(undefined, { staleTime: 0 });

/** The web apps running on the Home's computer, kept up to date while they're on screen. */
export const useLocalApps = ({ enabled = true } = {}) => useQuery({ ...localAppsOptions(), enabled, refetchInterval: 4_000 });
