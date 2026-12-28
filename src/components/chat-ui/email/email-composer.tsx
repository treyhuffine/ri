'use client';
import { Card } from '@/components/system/card';

import { Field } from '@/components/system/field';
import { NativeSelect } from '@/components/system/native-select';
import { TextArea } from '@/components/system/text-area';

import { IconButton } from '@/components/system/icon-button';
import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Copy, Loader2, Mail, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/system/button';

import { useTouchFirst } from '@/hooks/use-touch-first';
import { useEmailDraft } from '@/hooks/use-email-draft';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { emailSendProblem, type EmailDraftFields } from '@/lib/email/validation';
import type { EmailDraft } from '@/db/types';
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { openSettings, useSettingsStore } from '@/components/settings/settings-store';

export function EmailComposer({ id, sessionId, initial }: { id: string; sessionId: string; initial: EmailDraft }) {
  const touch = useTouchFirst();
  const recovery = useQuery({
    ...trpc.email.get.queryOptions({ id, sessionId }),
    enabled: initial.status === 'sending',
    refetchInterval: query => query.state.data?.draft.status === 'sending' ? 2000 : false,
  });
  const live = recovery.data && recovery.data.draft.revision > initial.revision ? recovery.data.draft : initial;
  const editor = useEmailDraft(id, sessionId, live);
  const { draft, confirmed, edits, conflict, save, hasEdits } = editor;
  const accounts = useQuery({ ...trpc.email.accounts.queryOptions(), enabled: draft.status === 'draft' });
  const settings = useSettingsStore();
  const previousSettingsOpen = useRef(settings.open);
  const refetchAccounts = accounts.refetch;
  useEffect(() => {
    const closed = previousSettingsOpen.current && !settings.open;
    previousSettingsOpen.current = settings.open;
    if (closed && draft.status === 'draft') void refetchAccounts();
  }, [settings.open, draft.status, refetchAccounts]);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  useEffect(() => {
    if (copyStatus === 'idle') return;
    const timer = setTimeout(() => setCopyStatus('idle'), 1800);
    return () => clearTimeout(timer);
  }, [copyStatus]);
  const labelId = useId();
  const send = useMutation({
    retry: false,
    mutationFn: () => trpcClient.email.send.mutate({ id, sessionId, expectedRevision: confirmed.revision }),
    onSuccess: result => editor.accept(result.draft),
    onError: error => { setMessage(`${error.message}. Review this draft before trying again`); void recovery.refetch(); },
  });
  const discard = useMutation({
    retry: false,
    mutationFn: () => trpcClient.email.discard.mutate({ id, sessionId, expectedRevision: confirmed.revision }),
    onSuccess: result => editor.accept(result.draft),
    onError: error => setMessage(error.message),
  });
  const busy = save.isPending || send.isPending || discard.isPending;
  const editable = draft.status === 'draft' && !send.isPending && !discard.isPending;
  const problem = emailSendProblem(draft) ?? (accounts.data && !accounts.data.some(account => account.id === draft.connectionId) ? 'Choose an available sending account' : null);
  const field = (name: 'to' | 'cc' | 'bcc' | 'subject', label: string, placeholder: string) => (
    <div className="border-b border-border/60 px-4 py-2.5"><Field
      aria-label={label}
      name={name}
      value={draft[name]}
      disabled={!editable}
      placeholder={placeholder}
      autoComplete="off"
      inputMode={name === 'subject' ? 'text' : 'email'}
      autoCapitalize={name === 'subject' ? 'sentences' : 'none'}
      spellCheck={name === 'subject'}
      maxLength={2000}
      className="min-w-0 flex-1"
      label={label}
      orientation="horizontal"
      labelClassName="w-12 shrink-0 whitespace-nowrap"
      controlClassName="min-w-0 flex-1"
      onChange={(event) => {
        setMessage(null);
        editor.change({ [name]: event.target.value });
      }}
      purpose="embedded"
    /></div>
  );

  if (draft.status === 'discarded' && !hasEdits) return <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground"><Mail size={14} />Email draft discarded</div>;

  return (
    <Card as="section" padding="none" surface="pane" aria-labelledby={labelId} className="my-2 w-full overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-4 py-3">
        {draft.status === 'sent' ? <Check size={15} className="text-green-600" /> : <Mail size={15} className="text-muted-foreground" />}
        <h3 id={labelId} className="flex-1 text-sm font-medium">{draft.status === 'sent' ? 'Email sent' : draft.status === 'uncertain' ? 'Delivery unconfirmed' : draft.status === 'sending' ? 'Sending email' : draft.status === 'discarded' ? 'Email draft discarded' : 'Email draft'}</h3>
        <span aria-live="polite" className="text-[11px] text-muted-foreground">{save.isPending ? 'Saving…' : hasEdits ? 'Unsaved edits' : draft.status === 'draft' ? 'Saved' : ''}</span>
      </div>
      <div className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 text-[13px]">
        {editable ? <NativeSelect
          label="From"
          orientation="horizontal"
          labelClassName="w-12 shrink-0 whitespace-nowrap"
          controlClassName="min-w-0 flex-1"
          id={`${labelId}-from`}
          value={draft.connectionId ?? ''}
          disabled={accounts.isPending || accounts.isError}
          className="min-w-0 flex-1"
          onChange={(event) => editor.change({ connectionId: event.target.value || null })}
          purpose="embedded"
        >
          <option value="">{accounts.isPending ? 'Loading accounts…' : 'Choose an account'}</option>
          {draft.connectionId &&
            !accounts.data?.some((account) => account.id === draft.connectionId) && (
              <option value={draft.connectionId}>Account unavailable</option>
            )}
          {accounts.data?.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label} ({account.provider === 'google' ? 'Gmail' : 'Outlook'})
            </option>
          ))}
        </NativeSelect> : <><span className="w-12 shrink-0 whitespace-nowrap text-xs">From</span><span>{draft.fromLabel ?? accounts.data?.find(account => account.id === draft.connectionId)?.label ?? 'Selected account'}</span></>}
        {editable && <div className="flex gap-2 text-xs text-muted-foreground">
          {!showCc && !draft.cc && <Button
            type="button"
            onClick={() => setShowCc(true)}
            variant="ghost"
            size={touch ? 'touch' : 'sm'}
          >Cc</Button>}
          {!showBcc && !draft.bcc && <Button
            type="button"
            onClick={() => setShowBcc(true)}
            variant="ghost"
            size={touch ? 'touch' : 'sm'}
          >Bcc</Button>}
        </div>}
      </div>
      {editable && accounts.isError && <p role="alert" className="px-4 py-2 text-xs text-destructive">Could not load accounts. <Button
        type="button"
        onClick={() => void accounts.refetch()}
        variant="link"
        size="sm"
      >Try again</Button></p>}
      {editable && !accounts.isPending && !accounts.isError && accounts.data?.length === 0 && <p className="px-4 py-2 text-xs text-muted-foreground">Connect Gmail or Outlook in <Button
        type="button"
        onClick={() => openSettings('plugins', { anchor: 'integrations' })}
        variant="link"
        size="sm"
      >{INTEGRATION_LABELS.plural}</Button> to send this email. You can keep drafting here.</p>}
      {field('to', 'To', 'name@example.com, another@example.com')}
      {(showCc || draft.cc) && field('cc', 'Cc', 'Copy recipients')}
      {(showBcc || draft.bcc) && field('bcc', 'Bcc', 'Hidden recipients')}
      {field('subject', 'Subject', 'Subject')}
      <TextArea
        label="Message"
        labelId={`${labelId}-body-label`}
        labelAction={
          <Button
            type="button"
            aria-label="Copy email body"
            disabled={!draft.body}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(draft.body);
                setCopyStatus('copied');
              } catch {
                setCopyStatus('error');
              }
            }}
            variant="ghost"
            size={touch ? 'touch' : 'xs'}
          >
            {copyStatus === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
            <span role="status">
              {copyStatus === 'copied'
                ? 'Copied'
                : copyStatus === 'error'
                  ? 'Copy failed'
                  : 'Copy body'}
            </span>
          </Button>
        }
        id={`${labelId}-body`}
        name="body"
        value={draft.body}
        disabled={!editable}
        placeholder="Write your message…"
        rows={9}
        maxLength={200_000}
        className="mx-4 my-2 w-[calc(100%_-_2rem)]"
        onChange={(event) => {
          setMessage(null);
          editor.change({ body: event.target.value });
        }}
        purpose="embedded"
        resize="vertical"
      />
      {(conflict || save.isError || hasEdits && !save.isPending) && editable && <div role="alert" className="space-y-2 border-t border-border bg-muted/30 px-4 py-3 text-xs">
        <p>{conflict ? 'This draft changed while you were editing. Your edits are kept here.' : save.error?.message ?? 'Your recovered edits are ready to save.'}</p>
        {conflict && <details><summary className="cursor-pointer">Review saved changes</summary><dl className="mt-2 space-y-2">{(Object.keys(edits) as (keyof EmailDraftFields)[]).map(key => <div key={key}><dt className="font-medium">{key === 'connectionId' ? 'Sending account' : key}</dt><dd className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{key === 'connectionId' ? accounts.data?.find(account => account.id === conflict.connectionId)?.label ?? 'No available account' : conflict[key] || '(empty)'}</dd></div>)}</dl></details>}
        <div className="flex gap-3">
          <Button
            type="button"
            disabled={busy}
            onClick={() => void editor.resolve(true).catch(error => setMessage(error.message))}
            variant="link"
            size="sm"
          >{conflict ? 'Keep my edits' : 'Save edits'}</Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() => void editor.resolve(false).catch(error => setMessage(error.message))}
            variant="link"
            size="sm"
          >Use saved draft</Button>
        </div>
      </div>}
      {hasEdits && draft.status !== 'draft' && <div role="alert" className="space-y-2 border-t border-border px-4 py-3 text-xs">
        <p>This email closed before your local edits were saved. These edits were not sent.</p>
        <details><summary className="cursor-pointer">Your unsent edits</summary><dl className="mt-2 space-y-2">{Object.entries(edits).map(([key, value]) => <div key={key}><dt className="font-medium">{key}</dt><dd className="whitespace-pre-wrap break-words">{value || '(empty)'}</dd></div>)}</dl></details>
        <Button
          type="button"
          onClick={() => void editor.resolve(false).catch(error => setMessage(error.message))}
          variant="link"
          size="sm"
        >Dismiss unsent edits</Button>
      </div>}
      {draft.status !== 'sent' && (message || draft.error) && <p role="alert" className="border-t border-border px-4 py-3 text-xs text-destructive">{message ?? draft.error}</p>}
      {(draft.status === 'sending' || send.isPending) && <p role="status" className="flex items-center gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground"><Loader2 size={13} className="animate-spin" />Waiting for delivery confirmation. Check Sent mail if confirmation does not arrive.</p>}
      {draft.status === 'sent' && <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">Sent{draft.sentAt ? ` on ${new Date(draft.sentAt).toLocaleString()}` : ''}</p>}
      {editable && <div className="flex items-center gap-3 border-t border-border px-4 py-3">
        <Button
          type="button"
          disabled={busy || hasEdits || Boolean(conflict)}
          onClick={() => { if (problem) setMessage(problem); else { setMessage(null); send.mutate(); } }}
          variant="primary"
          size={touch ? 'touch' : 'md'}
        >
          {send.isPending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}Send
        </Button>
        <span className="flex-1 text-[11px] text-muted-foreground">{problem ?? 'Ready to send'}</span>
        <IconButton
          type="button"
          disabled={busy || hasEdits}
          onClick={() => discard.mutate()}
          label="Discard email draft"
          tooltip="Discard this draft"
          variant="ghost"
          size={touch ? 'touch' : 'md'}
        ><Trash2 size={14} /></IconButton>
      </div>}
    </Card>
  );
}
