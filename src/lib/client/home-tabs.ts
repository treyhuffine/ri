'use client';

import type { AnyPanelTab, HomeTab } from '@/types/dashboard';
import { workSwitch } from './calendar-work';

/**
 * Home as three tabs, Coordinator, Board and My work (docs/home-tabs.md), a trial:
 * off to start, remembered per browser, turned on in Settings. Off, Home and
 * the Board are what they were.
 */
export const HOME_TABS_KEY = 'ri.home.tabs';
const homeTabs = workSwitch(HOME_TABS_KEY, false);
export const setHomeTabs = homeTabs.set;
export const useHomeTabs = homeTabs.use;

/** What My work holds. Two at a time where there's room, one on a tablet. */
export const WORK_LISTS = ['tasks', 'notes', 'stream'] as const;
export type WorkList = (typeof WORK_LISTS)[number];

export function isWorkList(tab: AnyPanelTab): tab is WorkList {
  return (WORK_LISTS as readonly string[]).includes(tab);
}

/** The tab that holds what Home's panels hold without the trial. */
export function homeTabFor(tab: AnyPanelTab): HomeTab {
  return isWorkList(tab) ? 'work' : 'coordinator';
}
