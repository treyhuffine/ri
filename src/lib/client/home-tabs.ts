'use client';

import { useCallback, useMemo } from 'react';
import type { AnyPanelTab, HomeTab, PanelId } from '@/types/dashboard';
import { workSwitch } from './calendar-work';
import { readWindowChoice, useWindowChoice, writeWindowChoice } from './window-state';

/**
 * Home as three tabs, Coordinator, Board and My stuff (docs/home-tabs.md), a trial:
 * off to start, remembered per browser, turned on in Settings. Off, Home and
 * the Board are what they were.
 */
export const HOME_TABS_KEY = 'ri.home.tabs';
const homeTabs = workSwitch(HOME_TABS_KEY, false);
export const setHomeTabs = homeTabs.set;
export const useHomeTabs = homeTabs.use;

/** What the third tab is called. The code calls it `mine`, so the name is only here. */
export const MY_TAB_LABEL = 'My stuff';

/** The tab this window was last on, which closing a chat goes back to, after a reload too. */
const LAST_TAB_KEY = 'ri.home.tab';
export function lastHomeTab(): HomeTab {
  const saved = readWindowChoice(LAST_TAB_KEY);
  return saved === 'board' || saved === 'mine' ? saved : 'coordinator';
}
export const rememberHomeTab = (tab: HomeTab): void => { if (lastHomeTab() !== tab) writeWindowChoice(LAST_TAB_KEY, tab); };

/**
 * On the history entry that a chat opened over Board added, right after
 * Board's own, so closing the chat can go back over it. What else writes the
 * address there (the task board, the calendar) passes `boardStep()` on.
 */
const BOARD_STEP = 'riBoardChat';
export const onBoardStep = (): boolean => window.history.state?.[BOARD_STEP] === true;
export const boardStep = (on = onBoardStep()): Record<string, true> | null => (on ? { [BOARD_STEP]: true } : null);

/** What's yours, each a tab in both of My stuff's panels. */
export const MY_LISTS = ['tasks', 'notes', 'stream', 'areas'] as const;
export type MyList = (typeof MY_LISTS)[number];

export function isMyList(tab: AnyPanelTab): tab is MyList {
  return (MY_LISTS as readonly string[]).includes(tab);
}

/** The tab that holds what Home's panels hold without the trial. */
export function homeTabFor(tab: AnyPanelTab): HomeTab {
  return isMyList(tab) ? 'mine' : 'coordinator';
}

const DEFAULT_SIDES: Readonly<Record<PanelId, MyList>> = { a: 'tasks', b: 'notes' };
const listOf = (saved: string, fallback: MyList): MyList => (isMyList(saved as AnyPanelTab) ? saved as MyList : fallback);

export interface MyLists {
  /** The list in each panel. */
  sides: Readonly<Record<PanelId, MyList>>;
  /** The one picked last, which is all a tablet has room for. */
  one: MyList;
  pick: (panel: PanelId, list: MyList) => void;
  /** On screen, where it is if a panel has it, else on the side it starts on. */
  show: (list: MyList) => void;
  reset: () => void;
}

/** What My stuff's two panels show, kept for this window like the rest of its layout. */
export function useMyLists(): MyLists {
  const [a, setA] = useWindowChoice('ri.home.mine.a', DEFAULT_SIDES.a);
  const [b, setB] = useWindowChoice('ri.home.mine.b', DEFAULT_SIDES.b);
  const [last, setLast] = useWindowChoice('ri.home.mine.one', DEFAULT_SIDES.a);
  const left = listOf(a, DEFAULT_SIDES.a);
  const right = listOf(b, DEFAULT_SIDES.b);
  const pick = useCallback((panel: PanelId, list: MyList) => {
    if (panel === 'a') setA(list); else setB(list);
    setLast(list);
  }, [setA, setB, setLast]);
  const show = useCallback((list: MyList) => {
    if (left === list || right === list) setLast(list);
    else pick(list === DEFAULT_SIDES.a ? 'a' : 'b', list);
  }, [left, right, pick, setLast]);
  const reset = useCallback(() => { setA(DEFAULT_SIDES.a); setB(DEFAULT_SIDES.b); }, [setA, setB]);
  return useMemo(() => ({ sides: { a: left, b: right }, one: listOf(last, left), pick, show, reset }), [left, right, last, pick, show, reset]);
}

/**
 * My stuff's two views: lists side by side, or the editor, which is the Notes
 * & tasks page with its tabs. The address says which is showing. This is the
 * one it was left on, to come back to.
 */
export type MyView = 'lists' | 'editor';
const MY_VIEW_KEY = 'ri.home.mine.view';
export const lastMyView = (): MyView => (readWindowChoice(MY_VIEW_KEY) === 'editor' ? 'editor' : 'lists');
export const rememberMyView = (view: MyView): void => { if (lastMyView() !== view) writeWindowChoice(MY_VIEW_KEY, view); };
