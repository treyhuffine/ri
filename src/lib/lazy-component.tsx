import { lazy, Suspense, type ComponentType } from 'react';

/** A component whose code loads when it first shows, with nothing in its place until then. */
export function lazyComponent<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Loaded = lazy(async () => ({ default: await load() }));
  return function LazyComponent(props: P) {
    return <Suspense fallback={null}><Loaded {...props} /></Suspense>;
  };
}
