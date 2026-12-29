import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { setRemoteBaseUrl } from '@/lib/auth/bootstrap';
import { APP_ROOT_ENV } from '@/lib/config/paths';
import { assertNavigable } from './confine';
import { ownAddresses } from './own-addresses';

let root: string;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-own-addresses-'));
  vi.stubEnv(APP_ROOT_ENV, root);
  vi.stubEnv('PORT', '4999');
});
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it('knows where the person\'s other devices reach this Ri', () => {
  const open = (address: string) => () => assertNavigable(address, ownAddresses());
  expect(open('http://localhost:4999/tasks')).toThrow('Ri itself');
  expect(open('https://ri.northwind.com/tasks')).not.toThrow();
  setRemoteBaseUrl('https://ri.northwind.com');
  expect(open('https://ri.northwind.com/tasks')).toThrow('Ri itself');
  expect(open('https://northwind.com/')).not.toThrow();
});
