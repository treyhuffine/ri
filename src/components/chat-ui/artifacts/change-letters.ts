/** Git's one-letter names for what happened to a file, as every list of changed files shows them. */
export type ChangeLetter = 'M' | 'A' | 'D' | 'R';
export const CHANGE_LETTERS = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' } as const satisfies Record<string, ChangeLetter>;
