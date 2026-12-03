/**
 * bpm-key-detect: tempo (BPM) and musical key detection for audio, in plain JavaScript.
 * No dependencies; works in browsers, Node, Deno and Bun.
 *
 * Tempo: spectral-flux onset envelope, then autocorrelation with a soft preference for 80-160 BPM.
 * Key: chroma from a long-window spectrum, matched against the Krumhansl-Kessler key profiles.
 *
 * Extracted from the BPM & Key Finder at https://soundbench.net/bpm-key-finder/
 * MIT License, (c) SoundBench
 */

const SR = 11025; // analysis rate: enough for onsets and for pitches up to 2 kHz

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const KEY_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const CAMELOT_MAJ = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MIN = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const tick = () => new Promise((r) => setTimeout(r, 0));

// in-place radix-2 FFT (n must be a power of two)
const fftCache = {};
function fft(n) {
  if (fftCache[n]) return fftCache[n];
  const levels = Math.log2(n), cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), rev = new Uint32Array(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1); rev[i] = r; }
  return (fftCache[n] = (re, im) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half, tre = re[l] * cos[k] + im[l] * sin[k], tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim; re[j] += tre; im[j] += tim;
        }
      }
    }
  });
}

// downsample to the analysis rate: box filter over the ratio (a cheap anti-alias), then linear interpolation
function resample(x, from) {
  if (from === SR) return x;
  const ratio = from / SR, out = new Float32Array(Math.floor(x.length / ratio)), w = Math.max(1, Math.round(ratio));
  const sm = new Float32Array(x.length);
  let acc = 0;
  for (let i = 0; i < x.length; i++) { acc += x[i]; if (i >= w) acc -= x[i - w]; sm[i] = acc / Math.min(i + 1, w); }
  for (let i = 0; i < out.length; i++) {
    const p = i * ratio + (w - 1) / 2, a = Math.floor(p), t = p - a;
    out[i] = (sm[Math.min(a, x.length - 1)] || 0) * (1 - t) + (sm[Math.min(a + 1, x.length - 1)] || 0) * t;
  }
  return out;
}

function corr(a, b) {
  const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return num / Math.sqrt(da * db || 1);
}

/**
 * Detect the tempo and key of mono audio samples.
 * @param {Float32Array} samples mono samples in [-1, 1]
 * @param {number} sampleRate sample rate of `samples`, e.g. 44100
 * @param {{maxSeconds?: number, minBpm?: number, maxBpm?: number, onProgress?: (p: number) => void}} [options]
 * @returns {Promise<{bpm: number, tempoConfidence: number, half: number, double: number, key: string, relative: string,
 *   camelot: string, keyConfidence: number, alternatives: {key: string, camelot: string}[], chroma: number[]}>}
 */
export async function detect(samples, sampleRate, options = {}) {
  const { maxSeconds = 360, minBpm = 50, maxBpm = 210, onProgress } = options;
  const limited = samples.subarray(0, Math.round(Math.min(samples.length / sampleRate, maxSeconds) * sampleRate));
  const mono = resample(limited, sampleRate);

  // --- tempo
  const N = 1024, H = 128, fps = SR / H, f1 = fft(N), half = N / 2;
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const frames = Math.max(0, Math.floor((mono.length - N) / H));
  const env = new Float32Array(frames), prev = new Float32Array(half), re = new Float32Array(N), im = new Float32Array(N);
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    for (let i = 0; i < N; i++) { re[i] = mono[o + i] * win[i]; im[i] = 0; }
    f1(re, im);
    let flux = 0;
    for (let b = 1; b < half; b++) { const m = Math.log1p(100 * Math.hypot(re[b], im[b])), d = m - prev[b]; if (d > 0) flux += d; prev[b] = m; }
    env[f] = flux;
    if (f % 2000 === 0) { onProgress && onProgress((f / frames) * 0.6); await tick(); }
  }
  const avgW = Math.round(fps * 0.4), on = new Float32Array(frames);
  let run = 0;
  for (let f = 0; f < frames; f++) { run += env[f]; if (f >= avgW) run -= env[f - avgW]; const v = env[f] - run / Math.min(f + 1, avgW); on[f] = v > 0 ? v : 0; }
  const minLag = Math.floor((60 * fps) / maxBpm), maxLag = Math.ceil((60 * fps) / minBpm);
  const acf = new Float32Array(maxLag * 2 + 2);
  for (let lag = Math.max(1, minLag - 1); lag < acf.length; lag++) { let s = 0; for (let f = 0; f + lag < frames; f++) s += on[f] * on[f + lag]; acf[lag] = s / (frames - lag || 1); }
  const at = (lag) => { const l = Math.floor(lag), t = lag - l; return l + 1 < acf.length ? acf[l] * (1 - t) + acf[l + 1] * t : 0; };
  let best = 0, bestScore = -1;
  const scores = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.1) {
    const lag = (60 * fps) / bpm;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const s = (at(lag) + 0.5 * at(lag * 2) + 0.25 * (lag / 2 >= minLag ? at(lag / 2) : 0)) * w;
    scores.push(s);
    if (s > bestScore) { bestScore = s; best = bpm; }
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const tempoConfidence = clamp((bestScore / (mean || 1) - 1) / 3, 0, 1);
  let bpm = Math.round(best * 10) / 10;
  if (Math.abs(bpm - Math.round(bpm)) < 0.35) bpm = Math.round(bpm);

  // --- key
  const KN = 8192, KH = 4096, f2 = fft(KN), kwin = new Float32Array(KN);
  for (let i = 0; i < KN; i++) kwin[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / KN);
  const chroma = new Float64Array(12), kre = new Float32Array(KN), kim = new Float32Array(KN);
  const binPc = new Int8Array(KN / 2).fill(-1);
  for (let b = 1; b < KN / 2; b++) { const f = (b * SR) / KN; if (f >= 55 && f <= 2000) binPc[b] = ((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12; }
  const kFrames = Math.max(0, Math.floor((mono.length - KN) / KH));
  for (let f = 0; f < kFrames; f++) {
    const o = f * KH;
    for (let i = 0; i < KN; i++) { kre[i] = mono[o + i] * kwin[i]; kim[i] = 0; }
    f2(kre, kim);
    const frame = new Float64Array(12);
    for (let b = 1; b < KN / 2; b++) if (binPc[b] >= 0) frame[binPc[b]] += Math.sqrt(Math.hypot(kre[b], kim[b]));
    const tot = frame.reduce((a, x) => a + x, 0);
    if (tot > 0) for (let k = 0; k < 12; k++) chroma[k] += frame[k] / tot;
    if (f % 60 === 0) { onProgress && onProgress(0.6 + (f / kFrames) * 0.4); await tick(); }
  }
  const keys = [];
  for (let k = 0; k < 12; k++) {
    const rot = (p) => p.map((_, i) => p[(i - k + 12) % 12]);
    keys.push({ tonic: k, minor: false, r: corr(Array.from(chroma), rot(MAJOR)) });
    keys.push({ tonic: k, minor: true, r: corr(Array.from(chroma), rot(MINOR)) });
  }
  keys.sort((a, b) => b.r - a.r);
  onProgress && onProgress(1);
  const name = (k) => KEY_NAMES[k.tonic] + (k.minor ? ' minor' : ' major');
  const relative = (k) => (k.minor ? KEY_NAMES[(k.tonic + 3) % 12] + ' major' : KEY_NAMES[(k.tonic + 9) % 12] + ' minor');
  const camelot = (k) => (k.minor ? CAMELOT_MIN : CAMELOT_MAJ)[k.tonic];
  const total = chroma.reduce((a, x) => a + x, 0) || 1;
  return {
    bpm, tempoConfidence, half: Math.round((bpm / 2) * 10) / 10, double: Math.round(bpm * 2 * 10) / 10,
    key: name(keys[0]), relative: relative(keys[0]), camelot: camelot(keys[0]),
    keyConfidence: clamp((keys[0].r - keys[1].r) * 6 + keys[0].r * 0.5, 0, 1),
    alternatives: keys.slice(1, 3).map((k) => ({ key: name(k), camelot: camelot(k) })),
    chroma: Array.from(chroma, (x) => x / total),
  };
}

/**
 * Browser helper: detect tempo and key from an AudioBuffer (e.g. from AudioContext.decodeAudioData).
 * @param {AudioBuffer} buffer
 * @param {Parameters<typeof detect>[2]} [options]
 */
export function detectFromAudioBuffer(buffer, options) {
  const mono = new Float32Array(buffer.length), ch = buffer.numberOfChannels;
  for (let c = 0; c < ch; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / ch; }
  return detect(mono, buffer.sampleRate, options);
}
