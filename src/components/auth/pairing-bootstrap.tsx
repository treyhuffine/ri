'use client';

import { ASSOCIATE_FRAGMENT_KEY, PAIRING_TOKEN_FRAGMENT_KEY } from '@/constants/app';
import {
	AUTH_TOKEN_STORAGE_KEY,
	getAuthToken,
	isSignInPage,
	setAuthToken,
	syncSessionCookie,
} from '@/lib/api/client';
import { trpcClient } from '@/lib/trpc/client';
import { rpcOptions } from '@/lib/trpc/request-options';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from '@/lib/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';

/**
 * Redeem `#associate=<code>`: a worker on this device opened this page to
 * say which device the browser is on (docs/homes-build.md, P2.2, "This
 * Mac"). The browser's own key redeems it, and moves to that device, so the
 * home knows where this browser is from then on. Identity only.
 */
async function associateThisBrowser(code: string, token: string, queryClient: QueryClient): Promise<void> {
  try {
    const body = await trpcClient.devices.associatePost.mutate({ body: { code } }, rpcOptions({ headers: { authorization: `Bearer ${token}` } }));
    void queryClient.invalidateQueries({ queryKey: ['devices'] });
    toast.success(`This browser is on ${body.device.name}`);
  } catch {
    toast.error('This browser could not be linked to its device.');
  }
}

/**
 * Consumes `#${PAIRING_TOKEN_FRAGMENT_KEY}=<token>` from the URL fragment,
 * persists it to localStorage, and strips the fragment. Redirects to /pair
 * when no token is present. Also redeems `#associate=<code>` once paired.
 */
export function PairingBootstrap() {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const hash = window.location.hash.startsWith('#')
      ? window.location.hash.slice(1)
      : window.location.hash;

    if (hash) {
      const params = new URLSearchParams(hash);
      const associate = params.get(ASSOCIATE_FRAGMENT_KEY);
      const paired = getAuthToken();
      if (associate && paired) {
        void associateThisBrowser(associate, paired, queryClient);
        const clean = window.location.pathname + window.location.search;
        window.history.replaceState(null, '', clean);
        return;
      }
      const fromUrl = params.get(PAIRING_TOKEN_FRAGMENT_KEY);
      if (fromUrl) {
        setAuthToken(fromUrl);
        // Mirror into an httpOnly cookie so browser-native loads authenticate
        // without a header. Fire-and-forget: Bearer-header calls still work
        // if this fails.
        void syncSessionCookie(fromUrl);
        const clean = window.location.pathname + window.location.search;
        window.history.replaceState(null, '', clean);
        return;
      }
    }

    const existing = getAuthToken();
    if (!existing && !isSignInPage(pathname)) {
      router.replace('/pair');
      return;
    }

    // Best-effort cookie sync for already-paired sessions. JS can't see the
    // httpOnly cookie so we can't check whether we already set one; calling
    // the endpoint is idempotent (sets the same value) and cheap. This also
    // keeps the cookie's Max-Age sliding forward each time the app loads.
    if (existing) void syncSessionCookie(existing);
  }, [pathname, router, queryClient]);

  // A worker's association link can arrive in a page that's already open,
  // where only the fragment changes and nothing reloads.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      const hash = window.location.hash.replace(/^#/, '');
      const code = new URLSearchParams(hash).get(ASSOCIATE_FRAGMENT_KEY);
      const paired = getAuthToken();
      if (!code || !paired) return;
      void associateThisBrowser(code, paired, queryClient);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [queryClient]);

  // Keep multi-tab state in sync: if another tab clears the token, redirect.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_TOKEN_STORAGE_KEY && !e.newValue && !isSignInPage(pathname)) {
        router.replace('/pair');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [pathname, router]);

  return null;
}
