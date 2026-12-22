import type { DiffConfig } from '@codemirror/merge';

/**
 * How hard CodeMirror looks for what really changed. Its own default (a scan
 * limit of 500) gives up early on a long file and paints most of it as
 * changed: in this repository, 1 file in 10 with 40 or more changed lines,
 * one of them 2,000 lines for Git's 43. This matches Git on all of them, for
 * tens of milliseconds a file, and stops at a tenth of a second.
 */
export const DIFF_CONFIG: DiffConfig = { scanLimit: 5000, timeout: 100 };
