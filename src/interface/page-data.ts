import { useCallback, useState } from 'react';
import { PAGE_CONTEXT_ID, readPageContext, type PageContext } from './page-context';

/**
 * What the Home worked out for this page alone (`PageContext.data`), and a way
 * to ask again without leaving the page. Only the addresses in `LOADED_PAGES`
 * have any (`routes.ts`).
 */
export function usePageData<Data>(): [data: Data, reload: () => void] {
  const [data, setData] = useState(() => readPageContext().data as Data);
  const reload = useCallback(() => {
    void fetch(window.location.href).then(answer => answer.text()).then(html => {
      const page = new DOMParser().parseFromString(html, 'text/html').getElementById(PAGE_CONTEXT_ID);
      if (page) setData((JSON.parse(page.textContent!) as PageContext).data as Data);
    }, () => { /* What's on screen stays. The next attempt asks again. */ });
  }, []);
  return [data, reload];
}
