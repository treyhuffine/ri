"use client";

import { useCallback, useEffect, useRef } from 'react';
import { FULL_DAY_BOUNDS, landingTopMinute, minutePct } from '@/lib/calendar/layout';
import type { CalendarDay } from '@/lib/calendar/types';

/** Auto-position a newly opened range until the person chooses their own place. */
export function useCalendarScroll(rangeKey: string, days: CalendarDay[], today: string, loading: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const position = useRef({ key: '', top: 0, manual: false });
  const hasEvents = days.some((day) => day.events.length > 0 || day.allDay.length > 0);
  const onScroll = useCallback(() => {
    if (scrollRef.current && Math.abs(scrollRef.current.scrollTop - position.current.top) > 1) position.current.manual = true;
  }, []);
  useEffect(() => {
    const scroll = scrollRef.current, track = trackRef.current;
    if (!scroll || !track || track.clientHeight === 0) return;
    if (position.current.key !== rangeKey) position.current = { key: rangeKey, top: 0, manual: false };
    if (position.current.manual) return;
    const top = landingTopMinute({ days, today, now: new Date(), viewportMinutes: scroll.clientHeight / track.clientHeight * 1440 });
    scroll.scrollTop = minutePct(top, FULL_DAY_BOUNDS) / 100 * track.clientHeight;
    position.current.top = scroll.scrollTop;
    // Data arriving may improve the initial position, but never overrides manual scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, loading, hasEvents]);
  return { scrollRef, trackRef, onScroll };
}
