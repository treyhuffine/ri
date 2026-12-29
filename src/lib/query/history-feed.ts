import type { InfiniteData } from '@tanstack/react-query';

interface HistoryPage<Row> {
  sessions: Row[];
}

/** A cached history feed (Recent, chat search's recent list): the pages loaded so far, newest first. */
export type HistoryFeed<Page extends HistoryPage<unknown>> = InfiniteData<Page, string | null>;

/** The feed with every loaded page's rows passed through `map`. */
export function mapHistoryRows<Row, Page extends HistoryPage<Row>>(
  feed: HistoryFeed<Page>,
  map: (rows: Row[]) => Row[],
): HistoryFeed<Page> {
  return { ...feed, pages: feed.pages.map((page) => ({ ...page, sessions: map(page.sessions) })) };
}
