'use client';

import { useQuery } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc/client';

/** The web apps running on the Home's computer, kept up to date while they're on screen. */
export const useLocalApps = ({ enabled = true } = {}) => useQuery({ ...trpc.browserView.localApps.queryOptions(undefined, { staleTime: 0 }), enabled, refetchInterval: 4_000 });

/** Whether the Home's computer has anything at the port a `localhost` address names, and what that computer is called. */
export const localPortOptions = (address: string) => {
  const { protocol, port } = URL.canParse(address) ? new URL(address) : { protocol: 'http:', port: '' };
  return trpc.browserView.localPort.queryOptions({ port: Number(port) || (protocol === 'https:' ? 443 : 80) }, { staleTime: 0 });
};
