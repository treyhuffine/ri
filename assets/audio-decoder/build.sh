#!/usr/bin/env bash
# Builds ri-audio.wasm, the audio file decoder every platform shares, from a
# pinned FFmpeg release with only its LGPL audio parts. One file runs
# everywhere Node does, so there's nothing to compile per platform.
#
#   assets/audio-decoder/build.sh <work folder> [output file]
#   assets/audio-decoder/build.sh --source <folder>
#
# The second only downloads FFmpeg's source and checks it: a release carries it
# beside the installers, as FFmpeg's license asks.
#
# The first needs emcc on PATH at the version below (https://github.com/emscripten-core/emsdk).
# voice.yml runs it on every change here and compares the result with the
# committed file, byte for byte. Commit the file it makes: the compiler works
# out one constant with the computer's own math library, and a Mac's rounds it
# differently.
set -euo pipefail
FFMPEG_VERSION=9.1
FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
EMSCRIPTEN_VERSION=7.0.5

download() {
  [ -f "$1" ] || curl -fsSL --retry 3 -o "$1" "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz"
  echo "$FFMPEG_SHA256  $1" | shasum -a 256 -c - >/dev/null
}
if [ "${1:-}" = --source ]; then
  mkdir -p "${2:?Name a folder}"
  download "$2/ffmpeg-$FFMPEG_VERSION.tar.xz"
  exit 0
fi

here="$(cd "$(dirname "$0")" && pwd)"
work="${1:?Name a work folder}"
output="${2:-$here/ri-audio.wasm}"
mkdir -p "$work"
work="$(cd "$work" && pwd)"
emcc --version | head -1 | grep -qF " $EMSCRIPTEN_VERSION " || { echo "This build needs Emscripten $EMSCRIPTEN_VERSION" >&2; exit 1; }

archive="$work/ffmpeg-$FFMPEG_VERSION.tar.xz"
download "$archive"
source="$work/ffmpeg-$FFMPEG_VERSION"
rm -rf "$source"
tar -xf "$archive" -C "$work"
cd "$source"

# No GPL or non-free parts, no programs, no network, no files. Reading media
# needs demuxers, parsers and decoders and nothing else.
emconfigure ./configure \
  --target-os=none --arch=x86_32 --enable-cross-compile --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
  --disable-everything --disable-all --disable-autodetect --disable-asm --disable-inline-asm --disable-x86asm \
  --disable-pthreads --disable-network --disable-programs --disable-doc --disable-debug --disable-stripping \
  --enable-avcodec --enable-avformat --enable-swresample \
  --enable-demuxer=aac,aiff,amr,asf,au,caf,flac,loas,matroska,mov,mp3,ogg,w64,wav \
  --enable-parser=aac,aac_latm,amr,flac,mpegaudio,opus,vorbis \
  --enable-decoder=aac,aac_latm,alac,amrnb,amrwb,flac,mp1float,mp2float,mp3float,opus,speex,vorbis,wmav1,wmav2,wmapro,adpcm_ima_qt,adpcm_ima_wav,adpcm_ms,gsm,gsm_ms \
  --enable-decoder=pcm_alaw,pcm_mulaw,pcm_f32be,pcm_f32le,pcm_f64be,pcm_f64le,pcm_s8,pcm_u8,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le \
  --extra-cflags="-O3 -ffile-prefix-map=$work=." >"$work/configure.log" 2>&1 || { tail -20 "$work/configure.log" >&2; exit 1; }
grep -q '^#define CONFIG_GPL 0$' config.h
grep -q '^#define CONFIG_NONFREE 0$' config.h
emmake make -j"$(getconf _NPROCESSORS_ONLN)" >"$work/make.log" 2>&1 || { tail -30 "$work/make.log" >&2; exit 1; }

# A bare module: its only imports are the ones the loader stubs out (decoder.ts).
emcc -O3 "-ffile-prefix-map=$here=." -I. "$here/ri-audio.c" \
  libavformat/libavformat.a libavcodec/libavcodec.a libswresample/libswresample.a libavutil/libavutil.a \
  --no-entry -sSTANDALONE_WASM -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=16MB -sMAXIMUM_MEMORY=1GB -sSTACK_SIZE=1MB \
  -o "$output"
echo "$(shasum -a 256 "$output" | cut -d' ' -f1)  $(wc -c <"$output" | tr -d ' ') bytes"
