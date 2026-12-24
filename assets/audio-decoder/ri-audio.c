/*
 * Turns a recording or an audio attachment into 16 kHz mono 16-bit samples,
 * which is what the speech engine takes. FFmpeg's demuxers, decoders and
 * resampler do the work. This file only feeds them bytes from memory and
 * hands the samples back, so a file can't reach the disk or the network: the
 * WebAssembly module has no way to ask for either.
 */
#include <stdint.h>
#include <string.h>
#include <emscripten/emscripten.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>

#define RATE 16000
#define IO_BUFFER 65536

/* What went wrong, for the caller to turn into words. */
enum { RI_OK = 0, RI_UNREADABLE = -1, RI_NO_AUDIO = -2, RI_NO_DECODER = -3, RI_MEMORY = -4, RI_DAMAGED = -5 };

static const uint8_t *input;
static int64_t input_size, input_at;
static AVFormatContext *format;
static AVIOContext *io;
static AVCodecContext *codec;
static SwrContext *swr;
static AVPacket *packet;
static AVFrame *frame;
static int stream_index, flushing, finished;
static int64_t decoded_frames;
/* The shape the resampler was set up for. A stream can change it part way. */
static int swr_rate, swr_format;
static AVChannelLayout swr_layout;

static int read_input(void *opaque, uint8_t *buffer, int size) {
  int64_t left = input_size - input_at;
  if (left <= 0) return AVERROR_EOF;
  if (size > left) size = (int)left;
  memcpy(buffer, input + input_at, size);
  input_at += size;
  return size;
}

static int64_t seek_input(void *opaque, int64_t offset, int whence) {
  if (whence == AVSEEK_SIZE) return input_size;
  whence &= ~AVSEEK_FORCE;
  int64_t base = whence == SEEK_CUR ? input_at : whence == SEEK_END ? input_size : 0;
  if (offset < -base || base + offset > input_size) return AVERROR(EINVAL);
  return input_at = base + offset;
}

EMSCRIPTEN_KEEPALIVE void *ri_alloc(int size) { return av_malloc(size); }

EMSCRIPTEN_KEEPALIVE int ri_open(const uint8_t *data, int size) {
  av_log_set_level(AV_LOG_QUIET);
  input = data; input_size = size; input_at = 0;
  uint8_t *buffer = av_malloc(IO_BUFFER);
  if (!buffer) return RI_MEMORY;
  io = avio_alloc_context(buffer, IO_BUFFER, 0, NULL, read_input, NULL, seek_input);
  format = avformat_alloc_context();
  packet = av_packet_alloc();
  frame = av_frame_alloc();
  if (!io || !format || !packet || !frame) return RI_MEMORY;
  format->pb = io;
  format->flags |= AVFMT_FLAG_CUSTOM_IO;
  if (avformat_open_input(&format, NULL, NULL, NULL) < 0) return RI_UNREADABLE;
  if (avformat_find_stream_info(format, NULL) < 0) return RI_UNREADABLE;
  const AVCodec *decoder = NULL;
  stream_index = av_find_best_stream(format, AVMEDIA_TYPE_AUDIO, -1, -1, &decoder, 0);
  if (stream_index == AVERROR_DECODER_NOT_FOUND) return RI_NO_DECODER;
  if (stream_index < 0) return RI_NO_AUDIO;
  for (unsigned i = 0; i < format->nb_streams; i++)
    if ((int)i != stream_index) format->streams[i]->discard = AVDISCARD_ALL;
  codec = avcodec_alloc_context3(decoder);
  if (!codec) return RI_MEMORY;
  AVStream *stream = format->streams[stream_index];
  if (avcodec_parameters_to_context(codec, stream->codecpar) < 0) return RI_UNREADABLE;
  codec->pkt_timebase = stream->time_base;
  if (avcodec_open2(codec, decoder, NULL) < 0) return RI_NO_DECODER;
  return RI_OK;
}

/* Seconds in the file by its own account, or -1. A hint only: headers lie. */
EMSCRIPTEN_KEEPALIVE double ri_duration(void) {
  return format && format->duration != AV_NOPTS_VALUE ? (double)format->duration / AV_TIME_BASE : -1;
}

static int resampler_for(const AVFrame *f) {
  if (swr && swr_rate == f->sample_rate && swr_format == f->format && !av_channel_layout_compare(&swr_layout, &f->ch_layout)) return RI_OK;
  swr_free(&swr);
  if (f->sample_rate <= 0 || f->ch_layout.nb_channels <= 0) return RI_DAMAGED;
  AVChannelLayout mono = AV_CHANNEL_LAYOUT_MONO, from = {0};
  /* A file can leave its speaker positions out. Assume the usual ones. */
  if (f->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC) av_channel_layout_default(&from, f->ch_layout.nb_channels);
  else if (av_channel_layout_copy(&from, &f->ch_layout) < 0) return RI_MEMORY;
  int result = swr_alloc_set_opts2(&swr, &mono, AV_SAMPLE_FMT_S16, RATE, &from, f->format, f->sample_rate, 0, NULL);
  av_channel_layout_uninit(&from);
  if (result < 0 || swr_init(swr) < 0) return RI_DAMAGED;
  swr_rate = f->sample_rate; swr_format = f->format;
  av_channel_layout_uninit(&swr_layout);
  return av_channel_layout_copy(&swr_layout, &f->ch_layout) < 0 ? RI_MEMORY : RI_OK;
}

/*
 * Fills `out` with up to `capacity` samples. 0 means the end, below 0 an error.
 * Damaged packets are skipped, as any player does, and a file with no
 * playable audio at all is an error.
 */
EMSCRIPTEN_KEEPALIVE int ri_read(int16_t *out, int capacity) {
  uint8_t *target[1] = {(uint8_t *)out};
  while (!finished) {
    /* Samples the resampler still holds from the last frame. */
    if (swr && swr_get_out_samples(swr, 0) >= capacity) {
      int n = swr_convert(swr, target, capacity, NULL, 0);
      if (n) return n < 0 ? RI_DAMAGED : n;
    }
    int got = avcodec_receive_frame(codec, frame);
    if (got == 0) {
      SwrContext *before = swr;
      int ready = resampler_for(frame);
      if (ready < 0) { av_frame_unref(frame); if (!before) return ready; continue; }
      decoded_frames++;
      int n = swr_convert(swr, target, capacity, (const uint8_t *const *)frame->extended_data, frame->nb_samples);
      av_frame_unref(frame);
      if (n < 0) return RI_DAMAGED;
      if (n) return n;
      continue;
    }
    if (got == AVERROR_EOF || (flushing && got != AVERROR(EAGAIN))) { finished = 1; break; }
    if (flushing) { finished = 1; break; }
    int read = av_read_frame(format, packet);
    if (read < 0) { flushing = 1; avcodec_send_packet(codec, NULL); continue; }
    if (packet->stream_index == stream_index) avcodec_send_packet(codec, packet);
    av_packet_unref(packet);
  }
  if (!decoded_frames) return RI_DAMAGED;
  return swr ? swr_convert(swr, target, capacity, NULL, 0) : 0;
}
