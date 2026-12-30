'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe, PictureInPicture2, X } from 'lucide-react';
import { toast } from 'sonner';
import { ActionPrimitive } from '@/components/ui/button';
import { IconButton } from '@/components/system/icon-button';
import { OverlaySurface } from '@/components/system/overlay';
import { useHomeStorageScope } from '@/components/home/home-context';
import { useBrowserPeek } from '@/hooks/use-browser-peek';
import { apiErrorText } from '@/lib/api/client';
import { canFloat, floatPicture, useFloatingChat } from './floating-picture';

/** Chats it was closed for. It stays closed there until the app is opened again. */
const closed = new Set<string>();

/**
 * What a chat's agent is looking at, live, under the floating tools while it
 * browses. It opens Browser, or floats on top of every other app instead. It
 * takes no part in the page, and is only sent while there's room to show it.
 */
export function BrowserPeek({ chat, onOpen }: { chat: string; onOpen: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(false);
  const [hidden, setHidden] = useState(() => closed.has(chat));
  const picture = useRef<HTMLImageElement>(null);
  const floating = useFloatingChat() === chat;
  const team = useHomeStorageScope() !== null;
  const peek = useBrowserPeek(room && !hidden && !floating && !team ? chat : null);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width > 0));
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);

  const name = peek && (peek.title || peek.url.replace(/^https?:\/\//, ''));
  return (
    <div ref={place} className="[@media(max-height:799px)]:hidden">
      {peek && (
        <OverlaySurface kind="toolbar" role="group" aria-label="What the agent is browsing" className="relative overflow-hidden duration-200 animate-in fade-in">
          <ActionPrimitive type="button" onClick={onOpen} aria-label={`Open Browser: ${name}`} className="block w-full cursor-pointer text-left">
            {/* A frame of a stream: nothing for next/image to resize or keep. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img ref={picture} src={`data:image/jpeg;base64,${peek.data}`} alt="" decoding="sync" draggable={false} className="block aspect-[16/10] w-full border-b border-border bg-white object-cover object-top" />
            <span className="flex h-9 items-center gap-2.5 pl-4 pr-[4.5rem] text-[12px] text-muted-foreground">
              <Globe size={14} className="flex-shrink-0" />
              <span className="truncate">{name}</span>
            </span>
          </ActionPrimitive>
          <div className="absolute bottom-1 right-2 flex">
            {canFloat() && <IconButton size="sm" label="Keep on top of other apps" onClick={() => void floatPicture(chat, picture.current).catch(cause => toast.error(apiErrorText(cause)))}><PictureInPicture2 size={14} /></IconButton>}
            <IconButton size="sm" label="Hide this preview" onClick={() => { closed.add(chat); setHidden(true); }}><X size={14} /></IconButton>
          </div>
        </OverlaySurface>
      )}
    </div>
  );
}
