# Audio decoder

`ri-audio.wasm` turns an audio file (M4A, MP3, Ogg, WebM, WAV, FLAC, AIFF, CAF, AMR, WMA and others) into
the 16 kHz samples Ri's speech models read. `src/lib/stt/managed/decoder.ts` runs it, in a process of its own.

It is [FFmpeg](https://ffmpeg.org) 9.1, unmodified, with a small wrapper (`ri-audio.c`), compiled to
WebAssembly. Only FFmpeg's LGPL audio parts are built in: no GPL or non-free code, no video, no encoders, no
network and no file access.

- FFmpeg is copyright (c) 2000-2026 the FFmpeg developers, licensed under the GNU Lesser General Public
  License, version 2.1 or later (`COPYING.LGPLv2.1`).
- The C library Emscripten links in is musl, copyright (c) 2005-2020 Rich Felker and others, under the MIT
  license (`COPYRIGHT.musl`).
- `ri-audio.c` and `build.sh` are part of Ri.

To rebuild it or use a changed FFmpeg, run `build.sh`, which downloads the exact source from
https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz and checks its hash. The same source is attached to every Ri
release, beside the installers. Any file with the same exports takes its
place. CI rebuilds it when something here changes, and compares the result with the committed file
(`.github/workflows/voice.yml`).
