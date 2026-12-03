# bpm-key-detect

**Tempo (BPM) and musical key detection in plain JavaScript. No dependencies, no WebAssembly, no server.**

It works in browsers, Node, Deno and Bun. You give it mono samples and get back the BPM, the key, the Camelot code for DJ mixing and a confidence for each.

This is the engine behind the free [BPM & Key Finder](https://soundbench.net/bpm-key-finder/) on [SoundBench](https://soundbench.net/), where you can try it on your own songs in the browser.

```js
import { detectFromAudioBuffer } from './index.js';

const ctx = new AudioContext();
const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
const r = await detectFromAudioBuffer(buffer);
// { bpm: 128, key: 'A minor', camelot: '8A', relative: 'C major', tempoConfidence: 0.92, keyConfidence: 0.71, ... }
```

## API

### `detect(samples, sampleRate, options?)`

- `samples`: a `Float32Array` of **mono** samples in the range -1 to 1.
- `sampleRate`: the sample rate of `samples`, such as 44100 or 48000.
- `options`:
  - `maxSeconds` (default 360): only the first N seconds are analyzed.
  - `minBpm` / `maxBpm` (default 50 / 210): the tempo search range.
  - `onProgress(p)`: called with a value from 0 to 1.

It returns a promise. The promise yields to the event loop while it works, so a page stays responsive.

| Field | Meaning |
|---|---|
| `bpm` | Detected tempo, rounded to 0.1 (to a whole number when it is within 0.35 of one) |
| `half`, `double` | Half and double the tempo, for songs that feel twice as slow or fast |
| `tempoConfidence` | 0 to 1: how clearly one tempo stands out |
| `key` | For example `'F# minor'` |
| `relative` | The relative major or minor key |
| `camelot` | Camelot wheel code for harmonic mixing, such as `'11A'` |
| `keyConfidence` | 0 to 1 |
| `alternatives` | The next two most likely keys |
| `chroma` | 12 values (C to B), the share of energy in each pitch class |

### `detectFromAudioBuffer(buffer, options?)`

This is a browser helper. It mixes a Web Audio `AudioBuffer` down to mono and calls `detect`.

### Node

Decode the file with any decoder you like, mix it to mono and call `detect`:

```js
import { detect } from 'bpm-key-detect';
const result = await detect(monoFloat32Samples, 44100);
```

## How it works

**Tempo**
1. The audio is downsampled to 11,025 Hz.
2. A spectral-flux onset envelope is computed: the log-magnitude increase per frequency bin, with 1024-point frames and a hop of 128.
3. A moving average is subtracted from the envelope, and the result is autocorrelated.
4. Each candidate tempo from 50 to 210 BPM is scored by its lag, plus half the score at double the lag and a quarter at half the lag. A soft log-Gaussian weight centered on 120 BPM is applied, which reduces half-tempo and double-tempo mistakes.

**Key**
1. 8192-point spectra are folded into a 12-bin chroma vector, using only 55 Hz to 2 kHz.
2. The chroma vector is correlated with the Krumhansl-Kessler major and minor key profiles in all 12 rotations.

## Limits

- Songs with tempo changes report one average tempo.
- Like every profile-based method, key detection sometimes picks the relative key (C major and A minor share all their notes) or the dominant key. Check the `alternatives` field when the confidence is low.
- Very percussive tracks with little pitched content give a low key confidence.

## Test

```
node test.js
```

The test synthesizes songs with a known tempo and key (drums, chords and a melody) and checks the results.

## License

MIT. Made by the [SoundBench](https://soundbench.net/) team, which also makes a free [online metronome](https://soundbench.net/metronome/), [tap tempo](https://soundbench.net/tap-tempo/) and [guitar tuner](https://soundbench.net/guitar-tuner/) that run in the browser.
