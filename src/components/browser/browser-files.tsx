'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import type { BrowserViewHandle } from '@/hooks/use-browser-view';
import { apiErrorText } from '@/lib/api/client';
import type { BrowserViewChooser, BrowserViewPoint } from '@/lib/browser/viewer-contract';
import { PageBox } from './page-box';

/** Files on their way to the Home, for the page. */
export interface Sending { name: string; done: number; stop: () => void }

/** Give the page files from this device: the ones it asked for, or ones dropped on it. */
export function useSendFiles({ upload, run }: BrowserViewHandle) {
  const [sending, setSending] = useState<Sending | null>(null);
  /** The request they already picked files for. */
  const [answered, setAnswered] = useState<string | null>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  const send = useCallback(async (files: File[], give: (batch: string) => ReturnType<typeof run>, stopped: () => void, batch: string = crypto.randomUUID()): Promise<boolean> => {
    current.current?.abort();
    const abort = current.current = new AbortController();
    const stop = () => { abort.abort(); setSending(null); stopped(); };
    const show = (done: number) => { if (!abort.signal.aborted) setSending({ name: files.length === 1 ? files[0].name : `${files.length} files`, done, stop }); };
    show(0);
    try { await upload(batch, files, show, abort.signal); return await give(batch); }
    catch (error) {
      if (!abort.signal.aborted) toast.error(apiErrorText(error));
      return abort.signal.aborted;
    } finally { if (current.current === abort) setSending(null); }
  }, [upload]);
  const refuse = useCallback((chooser: string) => { setAnswered(chooser); void run({ kind: 'choose-files', chooser, batch: null }); }, [run]);

  return {
    sending, answered, refuse,
    give: useCallback((chooser: string, files: File[]) => {
      setAnswered(chooser);
      void send(files, batch => run({ kind: 'choose-files', chooser, batch }), () => refuse(chooser)).then(given => { if (!given) setAnswered(null); });
    }, [send, run, refuse]),
    drop: useCallback((files: File[], at: BrowserViewPoint) => {
      const batch = crypto.randomUUID();
      void run({ kind: 'hold-drop', batch, ...at }).then(held => { if (held) void send(files, batch => run({ kind: 'drop-files', batch }), () => {}, batch); });
    }, [send, run]),
  };
}

/**
 * The page asked for a file. This device's own picker opens for it, and this
 * is what's behind that: for a picker the browser wouldn't open by itself,
 * and for someone who asked on one device and has the file on another.
 */
export function FileRequest({ chooser, onFiles, onCancel }: { chooser: BrowserViewChooser; onFiles: (files: File[]) => void; onCancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef(onCancel);
  useEffect(() => { cancel.current = onCancel; });
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const cancelled = () => cancel.current();
    element.addEventListener('cancel', cancelled);
    // Only just after a click or tap here. Asked for from another device, it waits for one.
    if (navigator.userActivation?.isActive) element.click();
    return () => element.removeEventListener('cancel', cancelled);
  }, []);
  const site = chooser.site || 'This page';
  if (chooser.folder) {
    return (
      <PageBox label={`${site} wants a folder`} onCancel={onCancel} onAccept={onCancel} actions={<Button type="submit" size="md" variant="primary" autoFocus>OK</Button>}>
        <p className="text-sm font-medium">{site} wants a folder</p>
        <p className="text-sm text-muted-foreground">Ri can send it files, but not a whole folder. Look for a way to add files instead.</p>
      </PageBox>
    );
  }
  return (
    <PageBox label={`${site} wants ${chooser.multiple ? 'files' : 'a file'}`} onCancel={onCancel} onAccept={() => input.current?.click()}
      actions={<><Button type="button" size="md" onClick={onCancel}>Cancel</Button><Button type="submit" size="md" variant="primary" autoFocus>{chooser.multiple ? 'Choose files' : 'Choose a file'}</Button></>}>
      <p className="text-sm font-medium">{site} wants {chooser.multiple ? 'files' : 'a file'}</p>
      <p className="text-sm text-muted-foreground">Pick from this device.</p>
      <input ref={input} type="file" className="hidden" aria-label="Files for the page" multiple={chooser.multiple} accept={chooser.accept || undefined}
        onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) onFiles(files); }} />
    </PageBox>
  );
}

export function SendingFiles({ sending: { name, done, stop } }: { sending: Sending }) {
  return (
    <PageBox label={`Sending ${name}`} onCancel={stop} onAccept={() => {}} actions={<Button type="button" size="md" autoFocus onClick={stop}>Cancel</Button>}>
      <p className="truncate text-sm font-medium">Sending {name}</p>
      <progress className="ri-browser-bar" value={done} max={1} aria-label={`Sending ${name}`} />
    </PageBox>
  );
}
