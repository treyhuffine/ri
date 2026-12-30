/** Who may ask the Home for sign-ins: the person's own app, and nothing else that holds a key. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_CREDENTIAL_HEADER } from '@/lib/actions/session-credential';
import { API_KEY_ID_HEADER, API_KEY_SCOPE_HEADER, CALLER_LOCATION_HEADER, SESSION_CHAT_HEADER } from '@/lib/auth/request-key';

const authority = vi.hoisted(() => ({ team: false }));
vi.mock('@/lib/home/authority', async original => ({ ...await original<typeof import('@/lib/home/authority')>(), isTeamAuthority: () => authority.team }));

let root: string;
const before = process.env.RI_ROOT;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-serve-')); process.env.RI_ROOT = root; authority.team = false; });
afterEach(() => { if (before === undefined) delete process.env.RI_ROOT; else process.env.RI_ROOT = before; fs.rmSync(root, { recursive: true, force: true }); });

const own = { authorization: 'Bearer key', [API_KEY_ID_HEADER]: 'key', [API_KEY_SCOPE_HEADER]: 'viewer', [CALLER_LOCATION_HEADER]: 'elsewhere' };
const without = (name: string) => Object.fromEntries(Object.entries(own).filter(([key]) => key !== name));
const nothing = { store: null, seen: 0, from: 0, changes: [] };
const ask = async (headers: Record<string, string>, body: unknown = nothing, profile = '') => {
  const { answerSignIns } = await import('./serve');
  return answerSignIns(new Request(`http://home.example/api/browser/sign-ins${profile && `?profile=${profile}`}`, { method: 'POST', headers, body: JSON.stringify(body) }));
};

it('answers the person\'s own app', async () => {
  const response = await ask(own);
  expect([response.status, response.headers.get('cache-control')]).toEqual([200, 'no-store']);
  expect(await response.json()).toMatchObject({ rev: 0, changes: [] });
});

it.each([
  ['a page, which only has the session cookie', { ...without('authorization'), cookie: 'ri_session=key' }],
  ['an agent\'s chat', { ...own, [SESSION_CREDENTIAL_HEADER]: 'anything' }],
  ['a session on another device', { ...own, [API_KEY_SCOPE_HEADER]: 'session', [SESSION_CHAT_HEADER]: 'chat' }],
  ['a device\'s worker', { ...own, [API_KEY_SCOPE_HEADER]: 'worker' }],
  ['a connected AI app', { ...own, [API_KEY_SCOPE_HEADER]: 'ai_client' }],
  ['a caller with no key', { authorization: 'Bearer key' }],
])('refuses %s', async (_who, headers) => {
  const { followSignIns } = await import('./serve');
  expect((await ask(headers as Record<string, string>)).status).toBe(403);
  expect(followSignIns(new Request('http://home.example/api/browser/sign-ins', { headers: headers as Record<string, string> })).status).toBe(403);
});

it('has none in a team, or with the browser turned off', async () => {
  authority.team = true;
  expect((await ask(own)).status).toBe(403);
  authority.team = false;
  const { writeAuthConfig, readAuthConfig } = await import('@/lib/auth/config-file');
  writeAuthConfig({ ...readAuthConfig()!, browserEnabled: false });
  expect((await ask(own)).status).toBe(409);
});

it('refuses what it can\'t read, and keeps where they have been', async () => {
  expect((await ask(own, { changes: 'all' })).status).toBe(400);
  expect((await ask(own, { ...nothing, visits: [{ url: 'https://northwind.example/plans', title: 'Plans' }, { url: 'file:///etc/hosts', title: 'No' }] })).status).toBe(200);
  const { listBrowserHistory } = await import('../history');
  expect(listBrowserHistory('agent').map(({ title }) => title)).toEqual(['Plans']);
});

it('has a change on disk by the time it says so', async () => {
  const { signInStore } = await import('./store');
  const { cookieKey, cookieValue } = await import('./model');
  const { getBrowserProfileDir } = await import('@/lib/config/paths');
  const cookie = { name: 'sid', value: 'x', domain: 'northwind.example', path: '/', expires: null, httpOnly: true, secure: true, sameSite: null, partition: null };
  const { id } = signInStore('agent');
  expect((await ask(own, { store: id, seen: 0, from: null, changes: [{ key: cookieKey(cookie), value: cookieValue(cookie), age: 0 }] })).status).toBe(200);
  expect(JSON.parse(fs.readFileSync(path.join(getBrowserProfileDir('agent'), 'ri-sign-ins.json'), 'utf8')).entries).toHaveLength(1);
});

it('says when there is something new, and stops when nobody listens', async () => {
  const { followSignIns } = await import('./serve');
  const { signInStore, exchangeSignIns } = await import('./store');
  const { cookieKey, cookieValue } = await import('./model');
  const leaving = new AbortController();
  const response = followSignIns(new Request('http://home.example/api/browser/sign-ins', { headers: own, signal: leaving.signal }));
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const store = signInStore('agent');
  expect(JSON.parse((await reader.read()).value!.slice(6))).toEqual({ store: store.id, rev: 0 });
  const cookie = { name: 'sid', value: 'x', domain: 'northwind.example', path: '/', expires: null, httpOnly: true, secure: true, sameSite: null, partition: null };
  exchangeSignIns(store, { store: store.id, seen: 0, from: null, changes: [{ key: cookieKey(cookie), value: cookieValue(cookie), age: 0 }] });
  const said = (await reader.read()).value!;
  expect(JSON.parse(said.slice(6))).toEqual({ store: store.id, rev: 1 });
  expect(said).not.toContain('northwind');
  leaving.abort();
  expect((await reader.read()).done).toBe(true);
  expect(store.listeners.size).toBe(0);
});

it('keeps each of their profiles apart, and says so once one is deleted', async () => {
  const { followSignIns } = await import('./serve');
  const { signInStore } = await import('./store');
  const { cookieKey, cookieValue } = await import('./model');
  const { createProfile, deleteProfile } = await import('../manage-profiles');
  const { profile: id } = createProfile('Work');
  const cookie = { name: 'sid', value: 'x', domain: 'northwind.example', path: '/', expires: null, httpOnly: true, secure: true, sameSite: null, partition: null };
  const change = { store: signInStore(id).id, seen: 0, from: null, changes: [{ key: cookieKey(cookie), value: cookieValue(cookie), age: 0 }] };
  const theirs = signInStore('agent').rev;
  expect((await ask(own, change, id)).status).toBe(200);
  expect([signInStore(id).entries.size, signInStore('agent').rev]).toEqual([1, theirs]);

  const following = followSignIns(new Request(`http://home.example/api/browser/sign-ins?profile=${id}`, { headers: own }));
  const reader = following.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  await deleteProfile(id);
  // It's told at once by the end of this, and finds out why when it asks.
  await vi.waitFor(async () => expect((await reader.read()).done).toBe(true));
  expect((await ask(own, change, id)).status).toBe(410);
  expect(followSignIns(new Request(`http://home.example/api/browser/sign-ins?profile=${id}`, { headers: own })).status).toBe(410);
  // Only ever theirs: not Incognito, and not an agent's from before they were shared.
  for (const other of ['incognito', 'ws-planning', '../agent']) expect((await ask(own, nothing, other)).status).toBe(410);
});
