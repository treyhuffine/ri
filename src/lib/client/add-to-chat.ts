'use client';

/** Putting something from beside a chat into its message box, for the person to say something about and send. */
import { toast } from 'sonner';
import { composerWithin, type ComposerEntry } from '@/components/chat/editor/composer-focus';
import type { AppDraftPart } from './app-chat-intent';

/** Wait for the requested chat to come forward. Never put a private question
 * in a different composer, or send anything on the person's behalf. */
export function addToChat(root: () => Element | null, add: (composer: ComposerEntry) => void, missing: string) {
  let tries = 0;
  const focus = () => {
    const target = root();
    const composer = target && composerWithin(target);
    if (composer && composer.el.contentEditable !== 'false') {
      add(composer);
      // On a narrow agent view or the phone, the chat's pane is still hidden
      // behind what they added it from until React shows it, so focusing above can miss.
      // The insert stays synchronous (a later one would let a quick Space
      // press the button again). Focus once more when the pane is showing.
      requestAnimationFrame(() => {
        if (composer.el.isConnected && !composer.el.contains(document.activeElement)) composer.focus();
      });
    } else if (tries++ < 20 && (!target || target.isConnected)) {
      window.setTimeout(focus, 50);
    } else toast.error(missing);
  };
  focus();
}

/** What they picked in the Browser: a picture, and which part of the page it is. */
export function addPartsToChat(parts: AppDraftPart[], root: () => Element | null) {
  addToChat(root, composer => composer.insertParts?.(parts), 'Open a writable chat to add this to.');
}
