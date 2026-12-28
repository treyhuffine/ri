import { expect, it } from 'vitest';
import { createViewerReadiness } from './viewer-readiness';

it('ignores late settings readiness from the dashboard after a note replaces it', () => {
  const readiness = createViewerReadiness();
  readiness.begin('dashboard');
  readiness.update('dashboard', 'settings', true);
  readiness.reset();
  readiness.begin('note');
  expect(readiness.update('dashboard', 'settings', true)).toBe(false);
  expect(readiness.has('settings')).toBe(false);
  readiness.update('note', 'capture', true);
  expect(readiness.has('capture')).toBe(true);
});

it('ignores the previous document closing settings after the new dashboard registers', () => {
  const readiness = createViewerReadiness();
  readiness.begin('previous-dashboard');
  readiness.begin('new-dashboard');
  readiness.update('new-dashboard', 'settings', true);
  expect(readiness.update('previous-dashboard', 'settings', false)).toBe(false);
  expect(readiness.has('settings')).toBe(true);
  readiness.update('new-dashboard', 'settings', false);
  expect(readiness.has('settings')).toBe(false);
});

it('does not deliver pending capture using a previous page registration', () => {
  const readiness = createViewerReadiness();
  readiness.begin('old-page');
  readiness.update('old-page', 'capture', true);
  readiness.begin('new-page');
  expect(readiness.has('capture')).toBe(false);
  expect(readiness.update('old-page', 'capture', true)).toBe(false);
  expect(readiness.has('capture')).toBe(false);
  readiness.update('new-page', 'capture', true);
  expect(readiness.has('capture')).toBe(true);
});

it('requires a current document and rejects missing or malformed registrations', () => {
  const readiness = createViewerReadiness();
  expect(readiness.update(undefined, 'settings', true)).toBe(false);
  readiness.begin('current');
  for (const id of [undefined, null, {}, 1, 'other']) {
    expect(readiness.update(id, 'settings', true)).toBe(false);
  }
  readiness.update('current', 'settings', true);
  readiness.reset();
  expect(readiness.has('settings')).toBe(false);
  expect(readiness.update('current', 'settings', true)).toBe(false);
});
