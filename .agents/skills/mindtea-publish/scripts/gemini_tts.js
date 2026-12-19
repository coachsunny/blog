/**
 * Gemini 3.8 Flash TTS 語音合成器 (Charon 電台沉穩男聲)
 * 用法：node gemini_tts.js <textFile> <outAudioPath> <outVttPath> [--lead-in 0.8]
 */
const fs = require('fs');
const path = require('path');

function loadEnvIfNeeded() {
  if (process.env.GEMINI_API_KEY) return;
  let cur = __dirname;
  while (cur && path.dirname(cur) !== cur) {
    const envPath = path.join(cur, '.env');
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
        if (m && !process.env[m[1]]) {
          process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
      }
      return;
    }
    cur = path.dirname(cur);
  }
}

function getWavDurationSec(buf) {
  // Standard PCM WAV header: sampleRate at byte 24 (uint32LE), byteRate at byte 28 (uint32LE), data size = buf.length - 44
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  const byteRate = buf.readUInt32LE(28);
  if (!byteRate) return null;
  return (buf.length - 44) / byteRate;
}

function formatVttTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = (s % 60).toFixed(3).padStart(6, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${rem}`;
}

/**
 * Split narration into natural subtitle chunks and distribute across audio duration
 * with punctuation pause weighting and optional lead-in offset.
 */
function buildAlignedVtt(text, audioDurationSec, leadInSec = 0.8) {
  const rawChunks = text
    .split(/(?<=[。！？；：])/)
    .flatMap(s => {
      const trimmed = s.trim();
      if (!trimmed) return [];
      if (trimmed.length <= 28) return [trimmed];
      return trimmed.split(/(?<=[，、])/).map(x => x.trim()).filter(Boolean);
    });

  const chunks = rawChunks.length > 0 ? rawChunks : [text.trim()];
  const weights = chunks.map(c => {
    const endPause = /[。！？]$/.test(c) ? 3.0 : (/[，；：、]$/.test(c) ? 1.5 : 0.5);
    return Math.max(4, c.length) + endPause;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let cursor = leadInSec;
  const blocks = ['WEBVTT\n'];
  for (let i = 0; i < chunks.length; i++) {
    const dur = (weights[i] / totalWeight) * audioDurationSec;
    const start = cursor;
    const end = cursor + dur;
    cursor = end;
    blocks.push(`${i + 1}\n${formatVttTime(start)} --> ${formatVttTime(end)}\n${chunks[i]}\n`);
  }
  return blocks.join('\n');
}

async function synthesizeGeminiTts(text, outAudioPath, outVttPath, leadInSec = 0.8) {
  loadEnvIfNeeded();
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('缺少 GEMINI_API_KEY');

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': key
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-tts',
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{
            type: 'speech_metadata',
            style: 'warm, calm, unhurried Taiwanese male life coach and late-night radio podcast host, natural breathing pauses between sentences, gentle and empathetic'
          }]
        }]
      }],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice: 'Charon' }]
      }
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Gemini TTS 失敗 (${res.status}): ${JSON.stringify(data)}`);
  }

  const audio = (data.outputs || []).find(o => o.type === 'audio')
    || (data.steps || []).flatMap(s => s.content || []).find(c => c.type === 'audio');
  if (!audio || !audio.data) {
    throw new Error('Gemini TTS 未回傳音訊資料');
  }

  const wavBuf = Buffer.from(audio.data, 'base64');
  fs.writeFileSync(outAudioPath, wavBuf);
  const dur = getWavDurationSec(wavBuf) || Math.max(15, text.length / 4.2);

  if (outVttPath) {
    const vtt = buildAlignedVtt(text, dur, leadInSec);
    fs.writeFileSync(outVttPath, vtt, 'utf8');
  }
  return { duration: dur, bytes: wavBuf.length };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const leadIdx = args.indexOf('--lead-in');
  const leadIn = leadIdx !== -1 ? parseFloat(args[leadIdx + 1]) : 0.8;
  const pos = args.filter((a, i) => !a.startsWith('--') && (leadIdx === -1 || i !== leadIdx + 1));
  const [textFile, outAudio, outVtt] = pos;
  if (!textFile || !outAudio) {
    console.error('Usage: node gemini_tts.js <textFile> <outAudioPath> [outVttPath] [--lead-in 0.8]');
    process.exit(1);
  }
  const text = fs.readFileSync(textFile, 'utf8').trim();
  synthesizeGeminiTts(text, outAudio, outVtt, leadIn)
    .then(r => console.log(`[Gemini TTS] Success (Charon): ${r.duration.toFixed(2)}s, ${r.bytes} bytes`))
    .catch(err => {
      console.error('❌ [Gemini TTS] Error:', err.message);
      process.exit(1);
    });
}

module.exports = { synthesizeGeminiTts, buildAlignedVtt };
