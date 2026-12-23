/**
 * Get started in a real browser: its place pinned at the top of Settings'
 * navigation with how much is done, and a checklist whose Set up opens the
 * item's tab, Backups included. The checklist's data is fixed here, since
 * use-setup-checklist.test.ts covers how each item is worked out.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-get-started');

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fixture = await browserFixture(`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {TipProvider} from '@/components/ui/tip';
    import {SettingsNavigation} from '@/components/settings/settings-nav';
    import {GetStartedSection} from '@/components/settings/sections/get-started-section';
    import {SECTIONS,GET_STARTED_SECTION} from '@/components/settings/settings-sections';
    import {useSettingsStore,openSettings} from '@/components/settings/settings-store';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    openSettings('get-started');
    const items=[
      {id:'profile',section:'profile',label:'Tell your assistant about you',hint:'',done:true,dismissed:false},
      {id:'browser',section:'browser',label:'Set up the agent browser',hint:'Pick a browser and sign into sites in the Browser tab any time.',done:false,dismissed:true},
      {id:'backups',section:'backups',label:'Choose where backups go',hint:'Choose a place in the Backups tab any time.',done:false,dismissed:false},
    ];
    function App(){
      const {section}=useSettingsStore();
      const checklist={items,doneCount:1,total:items.length,showGetStarted:true,ready:true,dismiss(){},restore(){}};
      return <div style={{display:'flex',gap:16,padding:16}}>
        <SettingsNavigation active={section} onSelect={openSettings} sections={SECTIONS} pinned={{...GET_STARTED_SECTION,count:'1/3'}}/>
        <main style={{flex:1}}><output data-section>{section}</output>{section==='get-started'&&<GetStartedSection checklist={checklist}/>}</main>
      </div>;
    }
    createRoot(document.getElementById('root')).render(<TipProvider><App/></TipProvider>);
  `, [], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(theme = 'light'): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  testTimeouts(page, 3000);
  page.on('pageerror', error => { throw error; });
  await page.goto(`${fixture.url}/?theme=${theme}`);
  await page.getByText('Choose where backups go').waitFor();
  return page;
}

it('pins Get started with its count, and Set up on Backups opens the Backups tab', async () => {
  for (const theme of ['light', 'dark']) {
    const page = await open(theme);
    try {
      const pinned = page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /Get started/ });
      expect(await pinned.getAttribute('aria-current')).toBe('page');
      expect(await pinned.textContent()).toContain('1/3');
      // A skipped item shows its hint, a done one shows no button.
      await page.getByText('Pick a browser and sign into sites in the Browser tab any time.').waitFor();
      expect(await page.getByRole('listitem').filter({ hasText: 'Tell your assistant about you' }).getByRole('button').count()).toBe(0);
      await page.screenshot({ path: path.join(shots, `get-started-${theme}.png`) });
    } finally { await page.close(); }
  }
  const page = await open();
  try {
    await page.getByRole('listitem').filter({ hasText: 'Choose where backups go' }).getByRole('button', { name: 'Set up' }).click();
    expect(await page.locator('[data-section]').textContent()).toBe('backups');
    expect(await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Backups' }).getAttribute('aria-current')).toBe('page');
  } finally { await page.close(); }
});
