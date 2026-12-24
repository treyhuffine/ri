# Audio for the voice tests

- `tone.*`: one second of a 440 Hz tone, made with FFmpeg, in each kind of file people attach.
- `speech.ogg`: two sentences read aloud, 5105-28241-0000 and 5105-28241-0001 from
  [LibriSpeech](https://www.openslr.org/12) test-clean (Vassil Panayotov and others), joined and encoded
  as Opus. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The packaged-app checks
  (`desktop/voice-engine-smoke.ts`, `desktop/voice-smoke.ts`) transcribe it with the real models.
