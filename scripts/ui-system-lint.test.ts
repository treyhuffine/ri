import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { uiSystemAllowlist } from './eslint/ui-system-allowlist.mjs';

// Run the real flat config, including import bindings and the reasoned allowlist.
const eslint = new ESLint({ cwd: process.cwd() });
const probe = 'src/components/ui-system-strict-probe.tsx';
const systemImport = `import { Card as Panel } from '@/components/system/card';`;
async function messages(source: string, filePath = probe) {
  const [result] = await eslint.lintText(source, { filePath: path.resolve(filePath) });
  expect(result.messages.filter(message => message.fatal)).toEqual([]);
  return result.messages.filter(message => message.ruleId?.startsWith('ui-system/') || message.ruleId === 'no-restricted-syntax');
}
const component = (jsx: string, owner = 'Probe') => `export function ${owner}() { return (${jsx}); }`;

describe('strict UI system lint', () => {
  it.each(['button', 'input', 'select', 'textarea'])('rejects raw %s even with an old drawing hook', async element => {
    const result = await messages(component(`<${element} data-slot="action-button" />`));
    expect(result.map(value => value.ruleId)).toEqual(['ui-system/native-controls']);
  });
  it('rejects a manual dialog independently of its tag', async () => {
    expect((await messages(component('<section role="dialog" aria-modal />'))).map(value => value.ruleId)).toEqual(['ui-system/native-controls']);
  });
  it.each(['bg-card', 'border-border', 'rounded-md', 'h-8', 'text-xs', 'hover:bg-muted/50', 'md:h-[calc(100vh-2rem)]', 'font-medium', 'px-4'])('rejects owned drawing: %s', async utility => {
    const result = await messages(systemImport + component(`<Panel className="${utility}" />`));
    expect(result.map(value => value.ruleId)).toEqual(['ui-system/drawing-classes']);
  });
  it.each([
    `const paint = 'bg-card'; export function Probe() { return <Panel className={paint} />; }`,
    `export function Probe() { return <Panel className={cn('flex', active && 'rounded-lg')} />; }`,
    'export function Probe() { return <Panel className={`flex ${active ? "text-xs" : "text-sm"}`} />; }',
    `const looks = { light: { frame: 'bg-card', icon: 'text-red-500' }, dark: { frame: 'rounded-lg' } }; export function Probe() { return <Panel className={looks[tone].frame} />; }`,
    `export function Probe() { return <Wrapper action={<Panel className="border" />} />; }`,
  ])('follows aliases, expressions and nested props', async source => {
    expect((await messages(systemImport + source)).map(value => value.ruleId)).toEqual(['ui-system/drawing-classes']);
  });
  it.each(['controlClassName', 'labelClassName'])('rejects drawing in field %s', async prop => {
    expect((await messages(`import { Field } from '@/components/system/field';` + component(`<Field ${prop}="text-xs" />`))).map(value => value.ruleId)).toEqual(['ui-system/drawing-classes']);
  });
  it('follows namespace imports', async () => {
    expect((await messages(`import * as Cards from '@/components/system/card';` + component('<Cards.Card className="bg-card" />'))).map(value => value.ruleId)).toEqual(['ui-system/drawing-classes']);
  });
  it('permits layout, with no false match from a sibling object property', async () => {
    expect(await messages(systemImport + `const look = { layout: 'flex w-full gap-2 min-h-0 max-h-[90vh] text-left text-balance overflow-hidden', icon: 'text-red-500' };` + component('<Panel className={look.layout} />'))).toEqual([]);
  });
  it.each(uiSystemAllowlist.flatMap(entry => entry.elements.map(element => ({ entry, element }))))('permits the reviewed $entry.id $element boundary', async ({ entry, element }) => {
    expect(entry.reason.length).toBeGreaterThan(15);
    expect(['primitive', 'navigation', 'progress', 'visualization', 'completion', 'drag', 'tree', 'image/color', 'consent', 'transport', 'diagnostic', 'test']).toContain(entry.category);
    const file = entry.file ?? (entry.prefix ? `${entry.prefix}strict-probe.tsx` : `src/components/strict-probe${entry.suffix}`);
    const attrs = Object.entries(entry.attributes ?? {}).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ');
    const tag = element === 'dialog-role' ? 'div' : element;
    const role = element === 'dialog-role' ? 'role="dialog"' : '';
    expect(await messages(component(`<${tag} ${attrs} ${role} />`, entry.owner), file)).toEqual([]);
  });
  it('does not let a reviewed owner silently grow another native declaration', async () => {
    const entry = uiSystemAllowlist.find(value => value.owner && value.elements.includes('button') && value.maxMatches === 1)!;
    const attrs = Object.entries(entry.attributes ?? {}).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ');
    const jsx = `<button ${attrs} />`;
    const result = await messages(component(`<>${jsx}${jsx}</>`, entry.owner), entry.file);
    expect(result.map(value => value.ruleId)).toEqual(['ui-system/native-controls']);
    expect(result[0].message).toContain('exceeds');
  });
  it.each(['CREATE', 'DUE TODAY', 'GO TO', '100% READY'])('keeps the ALL-CAPS rule: %s', async label => {
    expect((await messages(component(`<span>${label}</span>`))).map(value => value.message)).toEqual([expect.stringContaining('sentence case')]);
  });
  it.each([probe, 'src/interface/pages/execution-chat.tsx', 'src/interface/pages/integrations-test.tsx', 'src/components/ui/strict-probe.tsx'])('keeps title restrictions in %s', async file => {
    expect((await messages(component('<div title="More information" />'), file)).map(value => value.message)).toEqual([expect.stringContaining('Use <Tip')]);
    expect((await messages(component('<Button title="More information" />'), file)).map(value => value.message)).toEqual([expect.stringContaining('passes title to the DOM')]);
    expect(await messages(component('<iframe title="Preview" />'), file)).toEqual([]);
  });
  it.each([
    '<span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">Approved</span>',
    `<span className={cn('inline-flex rounded-full', active ? 'pl-2 pr-1' : 'px-1')}>3</span>`,
    `const LOOK = 'min-w-[18px] rounded-full px-1'; export function Probe() { return <span className={LOOK}>2</span>; }`,
  ])('rejects a hand-drawn pill: %s', async source => {
    const code = source.startsWith('const') ? source : component(source);
    expect((await messages(code)).map(value => value.ruleId)).toEqual(['ui-system/hand-drawn-pills']);
  });
  it.each(['<span className="size-2 rounded-full bg-amber-500" />', '<div className="rounded-md px-2">Row</div>', '<div className="rounded-full p-1"><svg /></div>'])('keeps dots, rectangles and padded circles: %s', async jsx => {
    expect(await messages(component(jsx))).toEqual([]);
  });
  it.each([
    '<div className="fixed inset-x-0 bottom-0">Bar</div>',
    '<div className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] right-4 md:bottom-4">Card</div>',
    `<div className={cn('fixed right-0', open && 'inset-y-0')}>Panel</div>`,
    '<div className="fixed inset-x-0 bottom-0 pb-4">Bar</div>',
    '<div className="fixed inset-x-0 bottom-0 pt-[env(safe-area-inset-bottom)]">Bar</div>',
  ])('rejects what the home indicator would cover: %s', async jsx => {
    expect((await messages(component(jsx))).map(value => value.ruleId)).toEqual(['ui-system/screen-edges']);
  });
  it.each([
    '<div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4">Card</div>',
    '<div className="fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]">Bar</div>',
    '<div className="fixed inset-y-0 right-0 py-[max(1rem,env(safe-area-inset-bottom))]">Panel</div>',
    '<div className="fixed inset-0 z-50" />',
    '<div className="absolute bottom-0" />',
    '<SheetFrame className="fixed top-0 right-0 bottom-0" />',
  ])('keeps what makes room, scrims, in-page bars and sheets: %s', async jsx => {
    expect(await messages(component(jsx))).toEqual([]);
  });
  it('keeps ordinary content and owned primitives available', async () => {
    expect(await messages(component('<div className="border rounded-md">Use HTTP for this connection.</div>'))).toEqual([]);
    expect(await messages(systemImport + component('<Panel />'))).toEqual([]);
  });
});
