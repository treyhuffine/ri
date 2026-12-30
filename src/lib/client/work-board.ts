'use client';

import { workSwitch } from './calendar-work';

/**
 * Whether Board's agents view is the one you work from (docs/board-trial.md),
 * a trial: on to start, remembered per browser, turned off in Settings. Off,
 * it's the board of live conversations it was before.
 */
export const WORK_BOARD_KEY = 'ri.board.work';
const workBoard = workSwitch(WORK_BOARD_KEY);
export const setWorkBoard = workBoard.set;
export const useWorkBoard = workBoard.use;
