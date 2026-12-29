'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';

/** Something the page is waiting on. It sits over the page, where the page's own box would be. */
export function PageBox({ label, actions, children, onAccept, onCancel }: { label: string; actions: ReactNode; children: ReactNode; onAccept: () => void; onCancel?: () => void }) {
  return (
    <div data-over-page className="absolute inset-0 z-20 flex items-start justify-center bg-black/20 p-4 pt-10">
      <form role="alertdialog" aria-modal="true" aria-label={label} className="ri-overlay ri-overlay--dialog flex w-full max-w-sm select-text flex-col gap-3 p-4"
        onSubmit={event => { event.preventDefault(); onAccept(); }}
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' && onCancel) { event.preventDefault(); onCancel(); } }}>
        {children}
        <div className="flex justify-end gap-2">{actions}</div>
      </form>
    </div>
  );
}

/** A site that wants a name and password before it shows anything. With nothing behind it to go back to, there's nothing to cancel. */
export function PasswordBox({ site, realm, onSignIn, onCancel }: { site: string; realm: string; onSignIn: (as: { username: string; password: string }) => void; onCancel?: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  return (
    <PageBox label={`${site} wants a name and password`} onAccept={() => onSignIn({ username, password })} onCancel={onCancel}
      actions={<>{onCancel && <Button type="button" size="md" onClick={onCancel}>Cancel</Button>}<Button type="submit" size="md" variant="primary">Sign in</Button></>}>
      <p className="text-sm font-medium">Sign in to {site}</p>
      {realm && <p className="line-clamp-2 text-sm text-muted-foreground">{realm}</p>}
      <Field autoFocus aria-label="Username" placeholder="Username" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} />
      <Field type="password" aria-label="Password" placeholder="Password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
    </PageBox>
  );
}
