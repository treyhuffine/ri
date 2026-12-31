/**
 * How the interface reads and changes the page's address. Components import
 * from here and from `./link`, never from `next/*` (lint rejects it), so the
 * same components build with Next and with Vite.
 *
 * This file is Next's side. The Vite build swaps both modules for `./browser`,
 * which behaves the same (docs/vite-interface.md).
 */
import { useRouter as useNextRouter } from 'next/navigation';
import type { Router } from './browser';

export { useParams, usePathname, useSearchParams } from 'next/navigation';

/** Typed as what both can do, so a method only Next has doesn't compile. */
export function useRouter(): Router { return useNextRouter(); }
