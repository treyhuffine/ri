/** Which team a page shows inside My Ri (docs/homes-spec.md §3.2, P7.1). The server reads it from a `/space/<team>` address. */

import type { TeamConnectionStatus } from '@/db/types';

export interface SpacePage {
  id: string;
  /** The team's name, or null when this Ri isn't connected to it. */
  name: string | null;
  status: TeamConnectionStatus | null;
}
