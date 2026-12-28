import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveEndedChats, takeEndedChats } from './ended-chats';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-ended-chats-')); vi.stubEnv('RI_ROOT', root); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it('hands the list over once', () => {
  saveEndedChats(['one', 'two']);
  expect([...takeEndedChats()]).toEqual(['one', 'two']);
  expect(takeEndedChats().size).toBe(0);
  expect(fs.readdirSync(root)).toEqual([]);
});

it('starts nothing from a day ago, or from a file it cannot read', () => {
  saveEndedChats(['one'], Date.now() - 25 * 60 * 60_000);
  expect(takeEndedChats().size).toBe(0);
  saveEndedChats(['one']);
  fs.writeFileSync(path.join(root, fs.readdirSync(root)[0]!), 'half a fi');
  expect(takeEndedChats().size).toBe(0);
  expect(fs.readdirSync(root)).toEqual([]);
});

it('leaves no file when no chat was working', () => {
  saveEndedChats([]);
  expect(fs.readdirSync(root)).toEqual([]);
});
