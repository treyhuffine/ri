export const APP_NAME = 'Ri';
export const APP_DESCRIPTION = 'Productivity framework for humans <> agents';
export const APP_SHORT_ID = 'ri';
/** What a browser is told about every page, whichever interface draws it. */
export const PAGE_DESCRIPTION = 'Productivity framework for humans and agents combined';
export const PAGE_THEME_COLOR = '#181a18';

/** Where Ri's user guide (`guide/`) is published. A page's address is this plus its id. */
export const DOCS_URL = 'https://ri.app/docs';

/**
 * Installed name of the shipped agent skill that teaches any agent to drive
 * the tasks + notes + deck + execution surface. Composed from APP_SHORT_ID so
 * a rebrand propagates from one place: change APP_SHORT_ID and the skill
 * re-materializes under the new name on the next install. The literal short id
 * only ever lands in the generated on-disk skill, never in a committed source
 * file, so nothing here is hardcoded.
 */
export const AGENT_SKILL_NAME = `agent-work-tasks-notes_${APP_SHORT_ID}`;

/** Shipped skill teaching the agent to drive the built-in browser capability. */
export const AGENT_BROWSER_SKILL_NAME = `agent-browser_${APP_SHORT_ID}`;

/** A link that carries a key itself: Ri opening its own window on this computer, and a team's sign-in. */
export const PAIRING_TOKEN_FRAGMENT_KEY = 'token';
/** A pairing link, `<home>/pair#pair=<code>`: the code works once and is exchanged for the device's key. */
export const PAIRING_CODE_FRAGMENT_KEY = 'pair';
/** A worker opens `<home>/#associate=<code>` to tell its device's browser which device it's on. */
export const ASSOCIATE_FRAGMENT_KEY = 'associate';