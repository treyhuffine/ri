'use client';
import { useCallback, useSyncExternalStore } from 'react';
import { useHomeStorageScope } from '@/components/home/home-context';
import { homeStorageIdentity } from '@/lib/home/document-scope';
import { readWindowChoice, writeWindowChoice } from '@/lib/client/window-state';

/** Each window's own (window-state.ts), so a narrow window beside a wide one keeps its rail folded. */
const subscribe = (changed: () => void) => {
  window.addEventListener('ri:rail-preference', changed);
  return () => window.removeEventListener('ri:rail-preference', changed);
};
export function useRailCollapse() {
  const key = homeStorageIdentity('ri.rail.collapsed', useHomeStorageScope());
  const read = useCallback(() => readWindowChoice(key) === '1', [key]);
  const collapsed = useSyncExternalStore(subscribe, read, () => false);
  const set = useCallback((next: boolean) => { writeWindowChoice(key, next ? '1' : '0'); window.dispatchEvent(new Event('ri:rail-preference')); }, [key]);
  const toggle = useCallback(() => set(!read()), [set, read]);
  return { collapsed, set, toggle };
}
