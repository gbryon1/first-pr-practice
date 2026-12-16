// Runs local AI models off the main thread: Whisper for captions, matting models for background removal.
// Models are downloaded once from the Hugging Face hub into the app's data folder, then work offline.
import { parentPort, workerData } from 'node:worker_threads';

const FAKE = process.env.CLIPFORGE_FAKE_AI === '1';
let T = null;
async function lib() {
  if (!T) {
    T = await import('@huggingface/transformers');
    T.env.cacheDir = workerData.cacheDir;
    T.env.allowRemoteModels = true;
  }
  return T;
}

const progress = (id, stage) => (p) => {
  if (p && p.status === 'progress' && p.total) {
    parentPort.postMessage({ id, type: 'progress', stage, file: p.file, progress: p.loaded / p.total });
  }
};

let asr = null;
let asrModel = null;
let seg = null;
let segModel = null;

async function transcribe({ id, audio, model, language }) {
  if (FAKE) {
    const dur = audio.length / 16000;
    const chunks = [];
    for (let t = 0; t + 1.5 <= dur; t += 2) chunks.push({ timestamp: [t, t + 1.5], text: ` Caption at ${t.toFixed(0)} seconds` });
    return { chunks };
  }
  const { pipeline } = await lib();
  if (!asr || asrModel !== model) {
    asr = await pipeline('automatic-speech-recognition', model, { dtype: 'q8', progress_callback: progress(id, 'Downloading speech model') });
    asrModel = model;
  }
  parentPort.postMessage({ id, type: 'progress', stage: 'Transcribing', progress: 0 });
  const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: 'transcribe' };
  if (language && language !== 'auto') opts.language = language;
  return asr(audio, opts);
}

async function segment({ id, data, width, height, model }) {
  if (FAKE) {
    const m = new Uint8Array(width * height);
    for (let i = 0; i < m.length; i++) {
      const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
      m[i] = l > 100 ? 255 : 0;
    }
    return m;
  }
  const { pipeline, RawImage } = await lib();
  if (!seg || segModel !== model) {
    seg = await pipeline('background-removal', model, { dtype: 'fp32', progress_callback: progress(id, 'Downloading background model') });
    segModel = model;
  }
  const img = new RawImage(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height, 4);
  const out = await seg(img);
  const rgba = out.channels === 4 ? out : out.rgba();
  const m = new Uint8Array(width * height);
  const src = rgba.width === width && rgba.height === height ? rgba : await rgba.resize(width, height);
  for (let i = 0; i < m.length; i++) m[i] = src.data[i * 4 + 3];
  return m;
}

parentPort.on('message', async (msg) => {
  try {
    let result;
    if (msg.type === 'transcribe') result = await transcribe(msg);
    else if (msg.type === 'segment') result = await segment(msg);
    else throw new Error(`Unknown task ${msg.type}`);
    parentPort.postMessage({ id: msg.id, type: 'done', result });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, type: 'error', error: String(e && e.message ? e.message : e) });
  }
});
