import { CircleAlert, LoaderCircle } from 'lucide-react';

/** Keep the dates and hour grid readable while the calendar's events arrive. */
export function CalendarEventsLoading() {
  return (
    <div data-slot="calendar-events-loading" className="flex min-w-0 items-center gap-1.5 text-[10px] leading-3 text-muted-foreground">
      <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden />
      <span className="truncate">Loading events</span>
    </div>
  );
}

export function CalendarReadNotice({ failed = false, availabilityUnknown = true }: { failed?: boolean; availabilityUnknown?: boolean }) {
  return (
    <div role="status" className="mb-2 flex shrink-0 items-start gap-2 rounded-md border border-border px-2.5 py-2 text-xs text-muted-foreground">
      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{failed ? 'Could not update your calendar. Refresh to try again.' : 'Some calendars could not be read in full.'}{availabilityUnknown ? ' Availability is unknown.' : ' Some events may be missing.'}</span>
    </div>
  );
}

export function CalendarAvailabilityUnknown() {
  return <span className="truncate text-[10px] leading-3 text-muted-foreground">Availability unknown</span>;
}
