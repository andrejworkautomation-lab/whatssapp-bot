#!/usr/bin/env node
// Offline speech-to-text for WhatsApp voice notes. No API key, no cloud.
//
//   node tools/transcribe.mjs <audio-file> [language]
//
// language: omit for auto-detect, or an ISO code such as sk or en.
// Prints one line of text. Exits non-zero when the audio cannot be decoded.

import fs from 'node:fs';
import decode from 'audio-decode';
import { pipeline } from '@huggingface/transformers';

const file = process.argv[2];
const language = (process.argv[3] || '').trim();

if (!file || !fs.existsSync(file)) {
  console.error('usage: transcribe.mjs <audio-file> [language]');
  process.exit(2);
}

function mono16k(audio) {
  const channels =
    typeof audio.getChannelData === 'function'
      ? Array.from({ length: audio.numberOfChannels || 1 }, (_, i) => audio.getChannelData(i))
      : (audio.channelData ?? []);
  const len = audio.length ?? channels[0]?.length ?? 0;
  if (!len) throw new Error('empty audio');

  const mono = new Float32Array(len);
  for (let c = 0; c < channels.length; c++) {
    const data = channels[c];
    for (let i = 0; i < len; i++) mono[i] += data[i] / channels.length;
  }

  if (audio.sampleRate === 16000) return mono;
  const ratio = audio.sampleRate / 16000;
  const outLen = Math.floor(len / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, len - 1);
    const frac = src - i0;
    out[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
  }
  return out;
}

try {
  const audio = await decode(fs.readFileSync(file));
  const pcm = mono16k(audio);
  if (pcm.length / 16000 < 0.4) {
    console.error('audio too short');
    process.exit(4);
  }

  const asr = await pipeline('automatic-speech-recognition', 'Xenova/whisper-base', {
    dtype: 'q8',
  });
  const options = { chunk_length_s: 30, task: 'transcribe' };
  if (language) options.language = language;
  const result = await asr(pcm, options);
  const text = String(result?.text ?? '').trim();
  if (!text) {
    console.error('no speech detected');
    process.exit(4);
  }
  console.log(text);
  process.exit(0);
} catch (e) {
  console.error(`transcription failed: ${e.message}`);
  process.exit(1);
}
