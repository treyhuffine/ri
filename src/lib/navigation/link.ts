/** `<Link>` in both interfaces: this is Next's, and the Vite build swaps the file for its own (`browser.tsx`). */
import type { ComponentType } from 'react';
import NextLink from 'next/link';
import type { LinkProps } from './browser';

/** Typed as what both can do, so an option only Next has doesn't compile. */
export default NextLink as ComponentType<LinkProps>;
