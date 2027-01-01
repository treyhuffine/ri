/** Which interface this browser chose (docs/vite-interface.md). The Home sets it, and reads it for every page. */
export const INTERFACE_COOKIE = 'ri_interface';

/** `standard`, `vite`, or the id of a version of the owner's own. */
export const chosenInterface = () => new RegExp(`(?:^|; )${INTERFACE_COOKIE}=([^;]+)`).exec(document.cookie)?.[1] ?? 'standard';

/** Where search's Choose interface lands in Settings, General. */
export const INTERFACE_ANCHOR = 'interface';
