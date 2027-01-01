/** Which interface this browser chose (docs/vite-interface.md). The Home sets it, and reads it for every page. */
export const INTERFACE_COOKIE = 'ri_interface';

/** What a browser's cookies choose: `standard`, `next` for the one before it, or the id of a version of the owner's own. */
export const interfaceFrom = (cookies: string) => new RegExp(`(?:^|; *)${INTERFACE_COOKIE}=(next|own-[a-f0-9]{12})(?:;|$)`).exec(cookies)?.[1] ?? 'standard';

export const chosenInterface = () => interfaceFrom(document.cookie);

/** Where search's Choose interface lands in Settings, General. */
export const INTERFACE_ANCHOR = 'interface';
