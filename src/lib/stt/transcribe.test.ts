import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const ENGLISH = 'local/parakeet-unified-en-0.6b';
const V3 = 'local/parakeet-tdt-0.6b-v3';
const has = (...ids: string[]) => ({ models: [ENGLISH, V3].map((id): { id: string; installed: boolean; error?: string } => ({ id, installed: ids.includes(id) })), helperAvailable: true, phase: 'installed' as string, needsNewModel: false });
const mock = vi.hoisted(() => ({ preferences: { enabled: false, cloudFallback: false }, status: {} as object, transcribe: vi.fn() }));
vi.mock('./managed/manager', () => ({ speechPreferences: () => mock.preferences, spell: (text: string) => text.replace('rye', 'Ri'), managedSpeech: () => ({ status: () => mock.status, transcribe: mock.transcribe }) }));
beforeEach(() => { vi.resetModules(); vi.stubEnv('GROQ_API_KEY', 'test-key'); mock.preferences = { enabled: false, cloudFallback: false }; mock.status = { ...has(), helperAvailable: false }; mock.transcribe.mockReset(); vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('requires explicit permission before automatic cloud transcription', async () => {
  const { pickProvider } = await import('./transcribe');
  await expect(pickProvider()).rejects.toThrow('allow automatic Groq fallback');
  mock.preferences.cloudFallback = true;
  await expect(pickProvider()).resolves.toBe('groq/whisper-large-v3-turbo');
});
it('explicitly selected local speech never sends audio to cloud after a failure', async () => {
  mock.preferences = { enabled: true, cloudFallback: true };
  mock.transcribe.mockRejectedValue(new Error('helper unavailable'));
  const { transcribe } = await import('./transcribe');
  await expect(transcribe(new Blob(['audio']), 'local/parakeet-tdt-0.6b-v3')).rejects.toThrow('helper unavailable');
  expect(fetch).not.toHaveBeenCalled();
});
it('explicit Groq selection is itself permission to send the recording', async () => {
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ text: 'hello' })));
  const { transcribe } = await import('./transcribe');
  await expect(transcribe(new Blob(['audio']), 'groq/whisper-large-v3-turbo')).resolves.toBe('hello');
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
});
it('an installed enabled helper is available without waking the model', async () => {
  mock.preferences.enabled = true; mock.status = has(V3);
  const { isLocalAvailable } = await import('./transcribe');
  expect(await isLocalAvailable()).toBe(true);
  expect(mock.transcribe).not.toHaveBeenCalled();
});

it('passes on the model that was asked for, and never another one', async () => {
  mock.preferences.enabled = true; mock.status = has(ENGLISH, V3);
  mock.transcribe.mockResolvedValue('heard');
  const { transcribe } = await import('./transcribe');
  await expect(transcribe(new Blob(['audio']), ENGLISH)).resolves.toBe('heard');
  expect(mock.transcribe.mock.calls[0][1]).toBe(ENGLISH);
  expect(fetch).not.toHaveBeenCalled();
});

it('without a choice, prefers the downloaded model that knows more languages', async () => {
  mock.preferences.enabled = true;
  const { pickProvider, resolveVoiceModel } = await import('./transcribe');
  mock.status = has(ENGLISH, V3);
  await expect(pickProvider()).resolves.toBe(V3);
  mock.status = has(ENGLISH);
  await expect(pickProvider()).resolves.toBe(ENGLISH);
  await expect(resolveVoiceModel(null)).resolves.toBe(ENGLISH);
  // A choice stays a choice, downloaded or not.
  await expect(resolveVoiceModel(V3)).resolves.toBe(V3);
});

it('says which models are here, and why local speech can’t be used', async () => {
  mock.preferences.enabled = true; mock.status = has(ENGLISH);
  const { getProviderStatus } = await import('./transcribe');
  await expect(getProviderStatus()).resolves.toMatchObject({ local: { available: true, managedModels: [ENGLISH] } });
  mock.status = { ...has(), needsNewModel: true };
  await expect(getProviderStatus()).resolves.toMatchObject({ local: { available: false, managedModels: [], reason: expect.stringContaining('Download a model') } });
});

it('says when a download is all it takes to speak, and how far it is', async () => {
  const { getProviderStatus } = await import('./transcribe');
  const local = async () => (await getProviderStatus()).local;
  // Nothing was ever set up.
  mock.status = { ...has(), phase: 'not-installed', spellings: [{ word: 'Ri' }] };
  expect(await local()).toMatchObject({ available: false, setup: { phase: 'not-installed' } });
  expect((await local()).setup).not.toHaveProperty('spellings');
  // This computer has no engine to run one.
  mock.status = { ...has(), helperAvailable: false, unavailable: 'No build for it.' };
  expect(await local()).toMatchObject({ available: false, reason: 'No build for it.' });
  expect(await local()).not.toHaveProperty('setup');
  // They run their own service, and it's down.
  vi.stubEnv('LOCAL_SPEECH_TO_TEXT_URL', 'http://localhost:1');
  mock.status = has();
  expect(await local()).toMatchObject({ available: false, reason: expect.stringContaining('isn’t answering') });
  expect(await local()).not.toHaveProperty('setup');
  // Once speech is on in Ri, that service isn't used any more.
  mock.preferences.enabled = true;
  expect(await local()).toMatchObject({ available: false, setup: {}, managedModels: [] });
});

it('never says a model is in and can’t be used, when it came while the old service was asked', async () => {
  const { getProviderStatus } = await import('./transcribe');
  mock.status = has();
  vi.mocked(fetch).mockImplementation(async () => { mock.preferences.enabled = true; mock.status = has(ENGLISH); throw new Error('Nothing there'); });
  expect((await getProviderStatus()).local).toMatchObject({ available: true, managedModels: [ENGLISH] });
});

it('goes on with the model that works, but never puts English in for the one that knows other languages', async () => {
  mock.preferences.enabled = true;
  const broken = (at: number) => { const status = has(ENGLISH, V3); status.models[at].error = 'It’s damaged.'; return status; };
  mock.status = broken(0);
  const { getProviderStatus, pickProvider } = await import('./transcribe');
  await expect(pickProvider()).resolves.toBe(V3);
  await expect(getProviderStatus()).resolves.toMatchObject({ local: { available: true, modelProblems: { [ENGLISH]: 'It’s damaged.' } } });
  mock.status = broken(1);
  await expect(pickProvider()).rejects.toThrow('It’s damaged.');
});

it('never sends a file to Groq for someone who chose something else', async () => {
  mock.preferences = { enabled: true, cloudFallback: true };
  const { pickProvider } = await import('./transcribe');
  mock.status = has(ENGLISH, V3);
  await expect(pickProvider(ENGLISH)).resolves.toBe(V3);
  (mock.status as ReturnType<typeof has>).models[1].error = 'It’s damaged.';
  // English is what they chose, so it's better than nothing, and than the cloud.
  await expect(pickProvider(ENGLISH)).resolves.toBe(ENGLISH);
  await expect(pickProvider(V3)).rejects.toThrow('It’s damaged.');
  mock.status = { ...has(), helperAvailable: false };
  await expect(pickProvider(ENGLISH)).rejects.toThrow();
  await expect(pickProvider('web/speech-recognition')).rejects.toThrow();
  await expect(pickProvider('groq/whisper-large-v3-turbo')).resolves.toBe('groq/whisper-large-v3-turbo');
  await expect(pickProvider(null)).resolves.toBe('groq/whisper-large-v3-turbo');
});

it('says a new model is needed, wherever the sound came from', async () => {
  mock.preferences.enabled = true; mock.status = { ...has(), needsNewModel: true };
  const { pickProvider } = await import('./transcribe');
  await expect(pickProvider()).rejects.toThrow('Download a model in Voice settings');
});

it('spells words the person’s way after Groq answers, and never tells Groq', async () => {
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ text: 'ask rye' })));
  const { transcribe } = await import('./transcribe');
  await expect(transcribe(new Blob(['audio']), 'groq/whisper-large-v3-turbo')).resolves.toBe('ask Ri');
  const body = vi.mocked(fetch).mock.calls[0][1]!.body as FormData;
  expect([...body.keys()].sort()).toEqual(['file', 'model', 'response_format']);
});
