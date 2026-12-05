# Contributing to TabbitHop

Thanks for helping a rabbit learn guitar. The most useful contributions come straight from the project's own measurements. See [Accuracy](README.md#accuracy-and-where-you-can-help) for the current weak spots.

## Set up

```bash
cd app
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest
npm run build    # type-check + production build
```

Chrome or Edge, Node.js 20+. Use headphones if you play along with a backing track.

## Where to start

| Focus | Files | Good first step |
|---|---|---|
| Chord recognition (41 % top-1) | `app/src/dsp/chroma.ts`, `app/src/music/chords.ts` | Add a failing test for D versus G, then improve the templates |
| Missed soft notes | `app/src/dsp/gate.ts`, `app/src/dsp/onset.ts` | Make the gate threshold adapt to the room floor and the player's dynamics |
| Real-guitar coverage | `app/tests/` | Add recordings and expected notes or chords (see below) |
| English UI | `app/src/ui/` | Extract the Spanish strings of one view into a small translation table |
| More built-in songs | `app/src/library/builtin/` | Add one song you wrote or have the rights to share |

## Measure before and after

Open **Micrófono y calibración**, run the note and chord trials, and export the results. When you change the DSP, include the before and after numbers in your pull request: accuracy, median cents error, and latency. A change that cannot be measured is hard to review.

## Test recordings

Recordings of a person's own guitar are personal and are **not** committed by default (`app/tests/fixtures/` is git-ignored). To contribute a recording to the shared corpus, open an issue first: say what guitar, microphone and room it was made in, and confirm you own it. Never commit copyrighted songs. Short, original, single-note and chord takes are ideal.

To score your own recordings with `app/tests/realGuitarChords.test.ts`, put 16-bit mono WAVs and a `chords.json` (`{ "name": { "sampleRate": 44100, "segments": [{ "onset": 1.2, "end": 4.0, "chord": "Em" }] } }`) in `app/tests/fixtures/real-chords/` and run `npx vitest run tests/realGuitarChords.test.ts`. `hackaton/video/src/analysis/ground_truth.py` can draft the chord list for you; check it by ear.

## Pull requests

- Keep them small and focused, with tests for new logic.
- `npm test` and `npm run build` must pass.
- Do not commit personal data, API keys, or music you do not have the rights to share.
- Be kind. This is a friendly project for people who are learning.
