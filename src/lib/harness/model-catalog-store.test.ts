import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { getAppRoot } from '@/lib/config/paths';
import { modelCatalogIdentity } from './model-catalog-store';

it('ignores Claude bookkeeping updates while detecting a different signed-in account', () => {
  const native = fs.mkdtempSync(path.join(getAppRoot(), 'claude-native-'));
  const file = path.join(native, '.claude.json');
  const context = { env: { HOME: native } };
  fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'first' }, numStartups: 1 }));
  const first = modelCatalogIdentity('claude', native, context);
  fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'first' }, numStartups: 2 }));
  expect(modelCatalogIdentity('claude', native, context).account).toBe(first.account);
  fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'second' }, numStartups: 2 }));
  expect(modelCatalogIdentity('claude', native, context).account).not.toBe(first.account);
});
