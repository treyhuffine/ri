/**
 * First-run setup is one card in the main chat (docs/main-chat-onboarding.md).
 * The home keeps only that it's finished, and when.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { APP_SHORT_ID } from '@/constants/app';

let tmpDir: string;
let q: typeof import('@/lib/db/queries');
let db: typeof import('@/lib/db');
let schema: typeof import('@/lib/db/schema');

const appRootEnv = `${APP_SHORT_ID.toUpperCase()}_ROOT`;
const dbPathEnv = `${APP_SHORT_ID.toUpperCase()}_DB_PATH`;
const mirrorDisabledEnv = `${APP_SHORT_ID.toUpperCase()}_MIRROR_DISABLED`;
const saveEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-onboarding-'));
  for (const k of [appRootEnv, dbPathEnv, mirrorDisabledEnv]) saveEnv[k] = process.env[k];
  process.env[appRootEnv] = tmpDir;
  process.env[dbPathEnv] = path.join(tmpDir, 'data.db');
  process.env[mirrorDisabledEnv] = '1';
  q = await import('@/lib/db/queries');
  db = await import('@/lib/db');
  schema = await import('@/lib/db/schema');
});

afterAll(() => {
  for (const k of [appRootEnv, dbPathEnv, mirrorDisabledEnv]) {
    if (saveEnv[k] === undefined) delete process.env[k];
    else process.env[k] = saveEnv[k];
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A home that has never been set up. */
function freshHome() {
  db.getDb()
    .update(schema.userState)
    .set({ onboarding: null, coordinatorIntroducedAt: null, onboardedAt: null })
    .where(eq(schema.userState.id, 1))
    .run();
}

beforeEach(freshHome);

describe('finishing first-run setup', () => {
  it('counts a new home as set up and its main chat as introduced', () => {
    const state = q.finishOnboarding();
    expect(state?.coordinatorIntroducedAt).toBeTruthy();
    expect(state?.onboardedAt).toBeTruthy();
    expect(q.getUserState()?.onboardedAt).toBe(state?.onboardedAt);
  });

  it('keeps the first time when it runs again, from a retry or another window', () => {
    db.getDb().update(schema.userState).set({ onboardedAt: '2026-04-30T00:00:00.000Z' }).where(eq(schema.userState.id, 1)).run();
    const first = q.finishOnboarding();
    const second = q.finishOnboarding();
    expect(first?.onboardedAt).toBe('2026-04-30T00:00:00.000Z');
    expect(second).toMatchObject({ onboardedAt: first?.onboardedAt, coordinatorIntroducedAt: first?.coordinatorIntroducedAt });
  });
});
