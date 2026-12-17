<div align="center">

<img src="docs/img/banner.svg" alt="TabbitHop: learn your songs, one little hop at a time" width="100%">

<br>

[![License: MIT](https://img.shields.io/badge/license-MIT-FF7A2F?style=for-the-badge)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](app/tsconfig.json)
[![Runs in your browser](https://img.shields.io/badge/runs%20in-your%20browser-3CCB8D?style=for-the-badge)](#privacy)
[![No backend](https://img.shields.io/badge/backend-none-1E2A4A?style=for-the-badge)](#privacy)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-FFD166?style=for-the-badge&labelColor=1E2A4A)](CONTRIBUTING.md)

**A free guitar coach that listens while you play.**
Bring your own songs. TabbitHop tells you which chord you missed, which bar trips you up, and what to practice next.

**[▶ Try it in your browser](https://santiagooroz.github.io/TabbitHop/)** · [Quick start](#quick-start) · [How it works](#how-it-works) · [Accuracy](#accuracy-and-where-you-can-help) · [Contributing](CONTRIBUTING.md)

</div>

---

## Why

Learning guitar alone means practicing blind. You repeat a song, but you never know which bar keeps tripping you up, which note rang false, or whether you are actually improving. A teacher would tell you. Most of us do not have one.

TabbitHop is that teacher's ear, running entirely in your browser: **it shows you what to play, listens, and gives feedback in real time.** Hop, the rabbit, plans a short route every day (warm up, change chords, review, play), one little hop at a time.

> The interface comes in English and Spanish (switch in Settings). More languages are welcome: see the [open invitations](#accuracy-and-where-you-can-help) below.

## See it in action

<table>
<tr>
<td width="50%"><img src="docs/img/hoy.jpg" alt="Today: the daily route planned by Hop"><br><sub><b>Today.</b> A four-jump route: warm-up, chord changes, review, your song.</sub></td>
<td width="50%"><img src="docs/img/canciones.jpg" alt="Songs ordered by difficulty"><br><sub><b>Songs.</b> Every song is scored 1 to 10 from its chords. Bring any chord sheet, tab or audio.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/img/espera.jpg" alt="Wait Mode listening to a chord"><br><sub><b>Wait Mode.</b> It shows the chord, listens, and only moves on when it hears you play it right. Play the wrong one and it says what it heard.</sub></td>
<td width="50%"><img src="docs/img/progreso.jpg" alt="Progress with a heat map of the bars where you stumble"><br><sub><b>Progress.</b> Score over time and a heat map of the bars where you stumble, with a one-tap practice shortcut.</sub></td>
</tr>
</table>

## What it does

- **Listens and reacts.** Wait Mode, speed trainer, chord-change and rhythm trainers, all verified against your microphone.
- **Jam Mode: play anything, Hop names the song.** Strum freely and four small on-device agents (Listener, Analyst, Matcher, Coach) recognize your chords, find the key and the loop, search the built-in songbook in any key, and tell you which song you are playing and how to play it (capo and shapes). Every decision is shown in a live, exportable trace ([architecture](docs/JAM-ARCHITECTURE.md)). On real recordings it names 505, Wonderwall and Fuego, and puts Riptide and Stairway to Heaven among its guesses.
- **Your songs, not a fixed catalog.** Import Guitar Pro / MusicXML / alphaTex tabs, audio files, Cifra Club chord sheets, or a folder of separated stems.
- **Automatic easy version.** Too hard? It rebuilds the song with open chords only, adding a capo where that saves you a barre.
- **Difficulty from the music itself.** A 1 to 10 score computed from the chords in each song.
- **Practice what matters.** Spaced repetition, a per-bar error heat map, and "practice bars 3 to 4" shortcuts.
- **Slow it down without chipmunks.** 25 to 150 % speed and plus or minus 6 semitones of pitch, with a time-stretch that keeps the sound natural.
- **Private by design.** No account, no server, no upload.

## How it works

```
 guitar ──► microphone ──► Web Audio ──┬─► pitch detection   (McLeod method)   ─► note, Hz, cents
                                       ├─► chromagram        (12 pitch classes) ─► chord match
                                       └─► onset detection   (spectral flux)   ─► "you strummed now"
                                                          │
 tab / chord sheet ──► what SHOULD sound at this beat ────┴─► compare ─► score, feedback, heat map
```

The key idea that keeps this tractable: transcribing arbitrary audio is hard, but **the app almost always knows what should be playing** (it comes from the tab or chord sheet). So the problem changes from *"what is sounding?"* to *"is the expected thing sounding, and when?"*, which is far easier and far more robust. More in [docs/02-arquitectura.md](docs/02-arquitectura.md).

| Piece | What it does | Where |
|---|---|---|
| Pitch detection | Single notes, within a few cents | [`app/src/dsp/pitch.ts`](app/src/dsp/pitch.ts) |
| Chromagram chords | Scores each candidate chord against the pitch-class energy | [`app/src/dsp/chroma.ts`](app/src/dsp/chroma.ts) |
| Onset detection | Detects strums and note attacks | [`app/src/dsp/onset.ts`](app/src/dsp/onset.ts) |
| Technique detection | Hammer-on, pull-off, slide, bend and vibrato from the audio of a single-note line (not on strummed chords) | [`app/src/dsp/technique.ts`](app/src/dsp/technique.ts) |
| Noise gate and hum filter | Opens on real playing, rejects room noise and mains hum | [`app/src/dsp/gate.ts`](app/src/dsp/gate.ts), [`filters.ts`](app/src/dsp/filters.ts) |
| Matcher and scoring | Compares what you played with what was expected | [`app/src/practice/`](app/src/practice) |
| Error heat map | Weighted per-bar error rate, recent attempts count more | [`app/src/practice/heatmap.ts`](app/src/practice/heatmap.ts) |
| Offline song prep (optional) | Demucs separates guitar, vocals, drums, bass, piano; Beat This! finds beats and bars | [`tools/`](tools) |

Everything in the table except the optional song-prep script runs live in the browser.

## Accuracy, and where you can help

Chord recognition is the part of the app with the most room to improve, so here is how it does on real guitar. These numbers come from [`app/tests/realGuitarChords.test.ts`](app/tests/realGuitarChords.test.ts), which runs the app's own DSP (the same chroma frames the live app reads, 150-400 ms after each strum) over three acoustic "guitar only" recordings and scores it against chords found by an independent scan (SciPy and 24 major/minor triad templates, no app code, in [`hackaton/video/src/analysis/ground_truth.py`](hackaton/video/src/analysis/ground_truth.py)).

| Recording | Chords found | Played chord accepted (Wait / Play mode, cosine >= 0.8) | Wrong chord rejected |
|---|---|---|---|
| Strummed pop song, capo 1 (A#m, G#, C#, F#) | 40 strums | **37 of 40** (93 %) | **118 of 120** (98 %) |
| Strummed song with Dm and Em | 52 strums | **45 of 52** (87 %) | **49 of 52** (94 %) |
| Fingerpicked arpeggios (Am, D, C, F) | 17 chords | **7 of 17** (41 %) | **48 of 51** (94 %) |
| **All three together** | **109 chords** | **89 of 109** (82 %) | **215 of 223** (96 %) |

A fourth recording, a slow strummed Wonderwall (Em7, G, Dsus4, A7sus4 with a capo on the 1st fret), is harder because its chords are 7ths and suspended chords that overlap each other: **15 of 22** accepted (68 %), and 46 of 66 wrong chords rejected. Counting it too, the total drops to **104 of 131** (79 %) accepted and **261 of 289** (90 %) rejected, so the three-recording table above is the flattering version. The video keeps the 82 % figure for that reason; the full results are in `app/tests/fixtures/real-chords/results.json` when you run the test.

On the open chords the Chord Test knows (Dm, Em, Am, D, C...), it ranks the right chord first in **58 of 69** strums (84 %). Dm is its weakest chord (20 of 26 accepted): its notes overlap with F and Bb chords.

What these numbers are, and are not:

- **Real audio, but friendly conditions.** Clean studio-style guitar tracks, not a microphone in your room, and only the segments where the independent scan was confident (a chord held for at least 1.2 s). A real room, a cheap microphone and a tired hand will do worse.
- **Strums, not picking.** Fingerpicked arpeggios spread a chord over time, so a 250 ms window sees only part of it. The 41 % is a real limitation, not a typo.
- **One scan is not a human transcription.** The reference chords come from a second algorithm, and some of them are probably wrong. Treat the numbers as a regression check, not a benchmark.
- **The recordings are not in this repository** (they are not ours to publish), so the test skips itself unless you add your own; see [CONTRIBUTING.md](CONTRIBUTING.md).

### Three places to make a real difference

1. **Smarter chord templates** ([`chroma.ts`](app/src/dsp/chroma.ts)). Chord recognition is the bottleneck. Ideas: voicing-aware templates for open chords, harmonic weighting, a better Dm versus F separation, temporal smoothing across a strum.
2. **Picked notes and arpeggios** ([`chroma.ts`](app/src/dsp/chroma.ts), [`matcher.ts`](app/src/practice/matcher.ts)). A chord played one string at a time is recognized far worse than a strum. Accumulate the chroma over the whole beat instead of a fixed 250 ms window.
3. **A real-guitar test corpus** ([`app/tests/`](app/tests)). Record acoustic and electric guitars, in different rooms and with different microphones, then replay them through the DSP tests. See [CONTRIBUTING.md](CONTRIBUTING.md) for how recordings are used.

Also open: more languages (the UI is English and Spanish today), more built-in songs, and a mobile layout (the design is desktop-first).

You can measure your own guitar too: *Microphone & calibration* runs single-note and chord trials in the app and exports the JSON.

## Quick start

**No install:** open [santiagooroz.github.io/TabbitHop](https://santiagooroz.github.io/TabbitHop/) in Chrome or Edge, allow the microphone, and play. No account needed.

To run it locally you need Node.js 20 or newer and Chrome or Edge.

```bash
git clone https://github.com/SantiagoOroz/TabbitHop.git
cd TabbitHop/app
npm install
npm run dev        # open http://localhost:5173
```

First run, once: open **Microphone & calibration**, run the diagnostic and then the latency calibration. Use headphones when playing along with a backing track, otherwise the microphone hears the track and "plays for you".

```bash
npm test           # unit tests (Vitest)
npm run build      # type-check and production build
```

Full usage guide, every section of the app, and the Cifra Club import flow: [app/README.md](app/README.md).

### Android

The same app also builds as an Android APK with Capacitor (`app/android/`). Everything still runs on the phone, with no server:

```bash
cd app
npm run android                      # build the web app and copy it into android/
cd android && ./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Needs JDK 21 and the Android SDK (platform 36).

## Project layout

```
app/                the web app (TypeScript + Vite)
  src/dsp/          pitch, chroma, onset, technique, gate, filters, diagnostics
  src/practice/     matcher, scoring, heat map, trainers, spaced repetition
  src/music/        notes, chords, strumming patterns
  src/library/      tab, audio and Cifra Club import, song difficulty
  src/ui/           views and components
  tests/            Vitest suites
tools/              optional offline song preparation (Demucs + Beat This!)
docs/               design decisions, alternatives, architecture, roadmap, risks
marca/              brand explorations
```

## Built on

[alphaTab](https://github.com/CoderLine/alphaTab) (tab rendering and playback) ·
[pitchy](https://github.com/ianprime0509/pitchy) (McLeod pitch detection) ·
[Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) (time and pitch shifting) ·
[Dexie](https://dexie.org) (IndexedDB) ·
[Demucs](https://github.com/adefossez/demucs) and [Beat This!](https://github.com/CPJKU/beat_this) (offline song prep) ·
[Vite](https://vite.dev) and [Vitest](https://vitest.dev).
Check each project's license; the bundled SoundFont has its own in [`app/public/soundfont/`](app/public/soundfont).

## Privacy

Your songs, attempts and recordings live in your browser's IndexedDB. Audio from the microphone is analysed on your device and is never uploaded. There is no backend, no account and no analytics.

## Known limitations

- Chord recognition is the weakest part, especially for fingerpicked chords (see the numbers above).
- Accuracy has only been measured on clean recordings, not yet on a microphone in a real room.
- The layout is designed for desktop first; the Android build works but is less polished.
- Included demo songs are covers and tabs bundled for demonstration; bring your own for anything else.

## License

[MIT](LICENSE). Songs, tabs and audio you import remain the property of their authors and never leave your browser.
