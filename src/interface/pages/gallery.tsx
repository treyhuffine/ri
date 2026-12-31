import { useEffect } from 'react';
import { ChatUiGallery } from '@/components/chat-ui/gallery/gallery';
import { APP_NAME } from '@/constants/app';

/** The one page with a title of its own, which Next reads from the page's metadata. */
export default function GalleryPage() {
  useEffect(() => {
    document.title = `Chat UI gallery · ${APP_NAME}`;
    return () => { document.title = APP_NAME; };
  }, []);
  return <ChatUiGallery />;
}
