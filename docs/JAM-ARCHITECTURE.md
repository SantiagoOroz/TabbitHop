# Jam Mode: architecture

Jam Mode is the "play anything, Hop names the song" screen of TabbitHop. You strum freely; four small agents running in the browser recognize your chords, work out the key and the loop, search the built-in songbook in every key, and decide what Hop says. Every step goes to a live trace that you can read on screen and export as JSON.

No LLM, no server, no API key: everything is deterministic TypeScript running on the device. That is a design choice. It costs nothing to run, works offline and on a phone, keeps the microphone audio on the device, and makes every decision explainable.

**Try it:** <https://santiagooroz.github.io/TabbitHop/>. Open **Jam**, press **Start jamming** and play.

## The loop

```
 microphone ──► MicCapture (AudioWorklet, hum filter)
                  │ frames (4096 samples every 1024)      │ onsets (spectral flux)
                  ▼                                       ▼
 ┌──────────── Listener ── perceive ───────────────────────────┐
 │ chroma 120–420 ms after each strum (or the last 0.5 s once   │
 │ a second for held chords) ranked against 24 triads           │
 │ GUARD: confidence < 72 % or margin < 0.012 → "unclear", drop │
 └──────────────┬───────────────────────────────────────────────┘
                ▼ ChordEvent {chord, confidence, margin}
 ┌──────────── Analyst ── reason ──────────────────────────────┐
 │ debounced chord changes (one clear strum or two in a row)    │
 │ key (Krumhansl–Kessler on duration-weighted triads)          │
 │ roman numerals, repeating loop (period 2–8)                  │
 └──────────────┬───────────────────────────────────────────────┘
                ▼ last 12 changes (only when they changed)
 ┌──────────── Matcher ── tool: searchSongbook ────────────────┐
 │ every song section × 12 transpositions; score = 35 % chord   │
 │ changes + 20 % 3-chord runs + 25 % precision + 20 % recall;  │
 │ +0.08 same key as the record, +0.04 chord-sheet shapes;      │
 │ ×0.9 for two-chord vamps                                     │
 └──────────────┬───────────────────────────────────────────────┘
                ▼ top 3 {song, section, transpose, capo hint}
 ┌──────────── Coach ── plan / act ────────────────────────────┐
 │ state: waiting | listening | unclear | guessing | matched    │
 │ hysteresis: a new leader must win twice or lead by 0.1       │
 │ GUARDS: silence 5 s, ≥ 60 % unclear strums, one chord 9 s    │
 │ acts: Hop's message and mood, song cards, next-chord tips    │
 └──────────────┬───────────────────────────────────────────────┘
                ▼
        JamSnapshot ──► UI           TraceEntry ──► live log + JSON export
```

## Files

| File | Role |
|---|---|
| `app/src/jam/types.ts` | Contracts: `ChordEvent`, `SongMatch`, `TraceEntry`, `JamSnapshot` |
| `app/src/jam/listener.ts` | Listener perception: chroma windows, 24-triad ranking, held-chord reads, adaptive noise floor |
| `app/src/jam/theory.ts` | Chord-name parsing, key estimation, roman numerals, loop detection |
| `app/src/jam/songbook.ts` | Matcher tool: songbook index (shapes + capo + tuning = sounding chords), transposition-invariant search, next-chord statistics |
| `app/src/jam/session.ts` | `JamSession`: the agents, their shared memory, guards, hysteresis, trace, `analyze()` for offline runs |
| `app/src/ui/views/jam.ts` | The screen: Hop, current chord, progression ribbon, song cards, trace panel and JSON export |
| `app/tests/jam.test.ts` | Unit tests and the real-recording evaluation |

## State and memory

`JamSession` keeps one shared memory for the four agents: the last 60 clear readings, the last 8 clear/unclear outcomes (for the noise guard), the confirmed chord changes, the key, the loop, the last search results, the song currently shown and its challenger (for hysteresis), and the time of the last sound. Nothing leaves the device.

## Error and edge-case handling

| Situation | What happens | Where |
|---|---|---|
| Ambiguous or noisy strum | Dropped as "unclear", logged with the best guess and the runner-up | Listener guard |
| A single wrong strum in the middle of a chord | Not a chord change unless it is very clear or heard twice | Analyst debounce |
| Too many unclear strums (≥ 60 % of the last 8) | Stops guessing and tells you how to play so it can hear | Coach guard `noise` |
| Silence for 5 s | Pauses, keeps its memory, says it is still listening | Coach guard `silence` |
| One chord for 9 s | Asks for a chord change instead of guessing from one chord | Coach guard `stuck` |
| Several songs share the loop (I–V–vi–IV…) | "Sounds like A or B… they share the I–V–vi–IV loop" instead of a false certainty | Coach `guessing` |
| Results flip between two songs | The shown song only changes after the challenger wins twice or leads by 0.1 | Coach hysteresis |
| Your own progression | "It's not in my songbook, so it's yours", plus the chords that usually come next | Coach + songbook statistics |
| Fingerpicked or held chord with no strums | The Listener reads the last half second once a second | Listener |

## How to test it

```bash
cd app
npm install
npm test               # 327 tests; the real-recording part skips without the recordings
npm run dev            # http://localhost:5173 → Jam
```

Run your own recording through exactly the same pipeline as the microphone: put a WAV file in `app/public/jam-demo/` and open `http://localhost:5173/?jamfile=yourfile.wav`. **Start jamming** then plays it out loud and feeds it to the agents in real time. `JamSession.analyze(samples, sampleRate)` does the same offline.

## Measured on real recordings

`npm test` runs the whole pipeline (onsets, Listener, Analyst, Matcher, Coach) on six real guitar recordings: four studio guitar-only tracks and two phone recordings of the author playing. The test passes when Hop names the right song at some point; the table shows when.

| Recording | What Hop says | First time it names the song |
|---|---|---|
| 505 (studio) | "That's 505 by Arctic Monkeys!" | 15.6 s |
| Wonderwall (studio) | "That's Wonderwall by Oasis! Capo 1 with Em G D A shapes." | 9.9 s (sure at 11.8 s) |
| Fuego, phone recording at 70 bpm | "That's Fuego by Intoxicados!" | 12.4 s |
| Fuego, phone recording, free tempo | Fuego among the candidates; also guessed Wonderwall once, which shares those chords | 17.6 s |
| Riptide (studio) | "Riptide" or "Para No Verme Más": they share the same chords in the same key | 12.3 s |
| Stairway to Heaven (studio, fingerpicked) | Among the candidates for a few seconds; 27 % of strums are unclear | 11.2 s |

Limits: the songbook has 82 songs, mostly reduced to major and minor triads; fingerpicking is much harder than strumming; and the recordings are not in the repository, because they are not ours to publish (the two phone recordings are the author's).

## Third-party code

The Jam agents use only this repository's code. The rest of TabbitHop builds on open-source libraries credited in the README ("Built on"): alphaTab, pitchy, Dexie, Signalsmith Stretch, Vite and Vitest.
