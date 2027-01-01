import { ConnectionRequest, type ConnectionRequestProps } from '@/components/integrations/connect/connection-request';
import { usePageData } from '../page-data';

/** An agent's request for an account (`src/lib/integrations/connect-view.ts`). */
export default function ConnectPage() {
  const [request, reload] = usePageData<ConnectionRequestProps>();
  return <ConnectionRequest {...request} onTried={reload} />;
}
