type ViewerSurface = 'capture' | 'settings';

/** Readiness belongs to one preload document. A queued message from a page
 * being replaced must not register or unregister the new page's handlers. */
export function createViewerReadiness() {
  let document: string | undefined;
  const ready = new Set<ViewerSurface>();
  return {
    begin(id: string) {
      document = id;
      ready.clear();
      return id;
    },
    reset() {
      document = undefined;
      ready.clear();
    },
    update(id: unknown, surface: ViewerSurface, available: boolean) {
      if (document === undefined || id !== document) return false;
      if (available) ready.add(surface);
      else ready.delete(surface);
      return true;
    },
    has(surface: ViewerSurface) { return ready.has(surface); },
  };
}
