/** A voice note or a photo is in the stream before anything reads it, so Ri stopping meanwhile loses nothing. */
import fs from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VOICE_FAILED, isBeingRead } from '@/lib/stream-triage/placeholder';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

const mocks = vi.hoisted(() => ({ transcribe: vi.fn(), model: vi.fn(), extract: vi.fn(), captured: vi.fn() }));
vi.mock('@/lib/stt/transcribe', () => ({ transcribe: mocks.transcribe, resolveVoiceModel: mocks.model }));
vi.mock('@/lib/capture/extract-image', () => ({ extractImageContent: mocks.extract }));
vi.mock('@/lib/stream-triage/triggers', () => ({ onStreamCaptured: mocks.captured }));

let home: TestHome;
let q: typeof import('@/lib/db/queries');
let attachmentPath: typeof import('@/lib/attachments/save').attachmentPath;
let POST: typeof import('./route').POST;

beforeEach(async () => {
  vi.clearAllMocks();
  home = await createTestHome({ prefix: 'ri-capture-' });
  q = await import('@/lib/db/queries');
  ({ attachmentPath } = await import('@/lib/attachments/save'));
  ({ POST } = await import('./route'));
  mocks.model.mockResolvedValue('parakeet');
});
afterEach(async () => { await home.cleanup(); });

async function capture(type: string, text?: string) {
  const form = new FormData();
  form.append('file', new Blob(['recording'], { type }), type.startsWith('image/') ? 'garden.png' : 'memo.webm');
  if (text) form.append('text', text);
  const response = await POST(new Request('http://fixture/api/capture', { method: 'POST', body: form }) as never);
  expect(response.status).toBe(201);
  return await response.json() as { item: { id: string }; transcript?: string; extracted?: string; audioSaved?: boolean };
}
/** The one item in the stream, and whether its first file is on disk. */
function saved() {
  const [item] = q.listStream();
  const file = item?.attachments?.[0];
  return { text: item?.rawText ?? null, file: file ? fs.existsSync(attachmentPath(file.fileName)) : false };
}

it('has the recording in the stream while it transcribes, then only the words', async () => {
  let during: ReturnType<typeof saved> | undefined;
  let audio = '';
  mocks.transcribe.mockImplementation(async () => {
    during = saved();
    audio = attachmentPath(q.listStream()[0]!.attachments![0]!.fileName);
    return 'Water the beds';
  });
  const { item, transcript, audioSaved } = await capture('audio/webm');
  expect(during).toEqual({ text: expect.stringMatching(/^\[Voice memo, pending transcription\]/), file: true });
  expect(saved()).toEqual({ text: 'Water the beds', file: false });
  expect(fs.existsSync(audio)).toBe(false);
  expect({ transcript, audioSaved }).toEqual({ transcript: 'Water the beds', audioSaved: false });
  expect(mocks.captured).toHaveBeenCalledExactlyOnceWith(item.id);
});

it.each([
  ['fails', () => mocks.transcribe.mockRejectedValue(new Error('no speech server'))],
  ['hears nothing', () => mocks.transcribe.mockResolvedValue(' ')],
  ['has no provider', () => mocks.model.mockRejectedValue(new Error('none'))],
])('keeps the recording when transcription %s', async (_what, arrange) => {
  arrange();
  const { audioSaved } = await capture('audio/webm');
  expect(audioSaved).toBe(true);
  expect(saved()).toEqual({ text: expect.stringContaining(VOICE_FAILED), file: true });
  expect(mocks.captured).not.toHaveBeenCalled();
});

it('leaves what Retry read meanwhile', async () => {
  mocks.transcribe.mockImplementation(async () => {
    const item = q.listStream()[0]!;
    q.updateStream(item.id, { rawText: `Water the beds\n\n${item.rawText.split('\n\n')[1]}` });
    return 'Water the bed';
  });
  await capture('audio/webm');
  expect(saved()).toEqual({ text: expect.stringMatching(/^Water the beds\n/), file: true });
});

it('has a photo in the stream, with what was written under it, while its content is read', async () => {
  let during: ReturnType<typeof saved> | undefined;
  mocks.extract.mockImplementation(async () => { during = saved(); return 'A plan of six beds'; });
  await capture('image/png', 'For spring');
  expect(during).toEqual({ text: expect.stringMatching(/^\[Images, extraction pending\]\n\nFor spring\n\n!\[/), file: true });
  expect(saved()).toEqual({ text: expect.stringMatching(/^A plan of six beds\n\n!\[/), file: true });
});

it('keeps a photo that could not be read, for a Retry', async () => {
  mocks.extract.mockRejectedValue(new Error('signed out'));
  await capture('image/png', 'For spring');
  expect(saved()).toEqual({ text: expect.stringMatching(/^\[Images, extraction failed\]\n\nFor spring\n\n!\[/), file: true });
});

it('says a capture is being read only while something reads it', () => {
  const at = (rawText: string, minutesAgo: number, source = 'capture') => isBeingRead({ rawText, source, createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
  expect(at('[Voice memo, pending transcription]\n\n[memo](/x)', 1)).toBe(true);
  expect(at('[Images, extraction pending]\n\n![photo](/x)', 1)).toBe(true);
  // Ri stopped in the middle, it failed, or it only ever waited for a Retry.
  expect(at('[Voice memo, pending transcription]\n\n[memo](/x)', 10)).toBe(false);
  expect(at('[Voice memo, transcription failed]\n\n[memo](/x)', 1)).toBe(false);
  expect(at('[Voice memo, pending transcription]\n\n[memo](/x)', 1, 'webhook')).toBe(false);
});
