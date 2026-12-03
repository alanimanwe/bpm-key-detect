// Synthesizes test songs with a known tempo and key and checks that detect() finds them. Run: node test.js
import { detect } from './index.js';

const NOTE = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const hz = (pc, oct) => 440 * Math.pow(2, (pc + 12 * (oct + 1) - 69) / 12);

// drums on every beat + a chord progression (one chord per bar) built from the key's triads
function song({ bpm, chords, tonic, minor, sampleRate = 44100, seconds = 30 }) {
  const n = Math.round(seconds * sampleRate), x = new Float32Array(n), beat = 60 / bpm;
  for (let t = 0; t < seconds; t += beat) {
    const s = Math.round(t * sampleRate);
    for (let i = 0; i < sampleRate * 0.12 && s + i < n; i++) {
      const e = Math.exp(-i / (sampleRate * 0.03));
      x[s + i] += 0.6 * e * Math.sin(2 * Math.PI * (45 + 40 * e) * (i / sampleRate)) + 0.15 * e * (Math.random() * 2 - 1);
    }
  }
  const bar = beat * 4;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate, chord = chords[Math.floor(t / bar) % chords.length];
    let v = 0;
    for (const [pc, oct] of chord) v += Math.sin(2 * Math.PI * hz(pc, oct) * t);
    x[i] += (0.12 * v) / chord.length;
  }
  // a melody in eighth notes that leans on the tonic and the fifth, like most tunes
  const scale = (minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map((s) => (tonic + s) % 12);
  const line = [0, 4, 2, 0, 3, 4, 1, 0], step = beat / 2;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate, k = Math.floor(t / step), pc = scale[line[k % line.length]], local = t - k * step;
    x[i] += 0.08 * Math.sin((Math.PI * local) / step) * Math.sin(2 * Math.PI * hz(pc, 5) * t);
  }
  return { x, sampleRate };
}
const triad = (root, minor, oct = 4) => [[root, oct], [(root + (minor ? 3 : 4)) % 12, oct], [(root + 7) % 12, oct], [root, oct - 1]];

const cases = [
  { name: 'C major, 128 BPM', bpm: 128, tonic: NOTE.C, key: 'C major', chords: [triad(NOTE.C), triad(NOTE.F), triad(NOTE.G), triad(NOTE.C)] },
  { name: 'A minor, 90 BPM', bpm: 90, tonic: NOTE.A, minor: true, key: 'A minor', chords: [triad(NOTE.A, true), triad(NOTE.D, true), triad(NOTE.E), triad(NOTE.A, true)] },
  { name: 'G major, 100 BPM at 48 kHz', bpm: 100, tonic: NOTE.G, key: 'G major', sampleRate: 48000, chords: [triad(NOTE.G), triad(NOTE.C), triad(NOTE.D), triad(NOTE.G)] },
  { name: 'E minor, 140 BPM', bpm: 140, tonic: NOTE.E, minor: true, key: 'E minor', chords: [triad(NOTE.E, true), triad(NOTE.A, true), triad(NOTE.B), triad(NOTE.E, true)] },
];

let failed = 0;
for (const c of cases) {
  const { x, sampleRate } = song(c);
  const r = await detect(x, sampleRate);
  const ok = Math.abs(r.bpm - c.bpm) <= 1 && r.key === c.key;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: got ${r.bpm} BPM, ${r.key} (${r.camelot}), tempo conf ${r.tempoConfidence.toFixed(2)}, key conf ${r.keyConfidence.toFixed(2)}`);
}
if (failed) { console.error(failed + ' failed'); process.exit(1); }
console.log('all passed');
