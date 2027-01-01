import { AuthorizePage } from '@/components/oauth/authorize-page';
import type { AuthorizeView } from '@/lib/oauth/authorize-view';
import { usePageData } from '../page-data';

/** Where another app's "Connect" lands (`src/lib/oauth/authorize-view.ts`). */
export default function Authorize() {
  return <AuthorizePage view={usePageData<AuthorizeView>()[0]} />;
}
