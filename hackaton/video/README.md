# Demo video (3:48, English)

`TabbitHop-SlayHacks.mp4` is generated and not committed (see `.gitignore`). Everything that makes it lives in `src/`.

**What is real and what is not**
- The app footage is the real app driven by Playwright, with an on-screen cursor and captions. The Progress screen shows a made-up but plausible practice history for an invented player (`src/seed_progress.py`), not anybody's real data.
- Wait Mode (Riptide, where the first chord it hears is wrong and the app says what it heard), Wait Mode on the phone (Wonderwall, eight chords in a row) and the Chord Test run on **real guitar audio**: `fake_guitar.js` plays an acoustic "guitar only" recording into the page as its microphone, so the detection you see ("Heard: G#", "Correct: Em") is the app's own DSP on a real guitar. What you hear is the same recording, in sync. It is a recording played into a virtual microphone, not a live player, and the closing card says so.
- Soundtrack: the guitar-only recordings (Stairway, Riptide, 505 and Wonderwall acoustic karaoke tracks) from `mp3-onlyguitar/`, which are not committed. Narration: Microsoft Edge TTS (`en-US-AndrewNeural`).
- The "why TabbitHop" scene compares it with paid alternatives and shows the app's measured accuracy on the first three recordings (89 of 109 chords; the README also reports the harder Wonderwall one), from `app/tests/realGuitarChords.test.ts`.
- The phone in the mobile scene is a 3D model (three.js, `src/phone.html`). Its screen is the real app recorded at phone size (`src/record_phone.py`), listening to the Wonderwall recording. The strings move with the loudness of that recording, and Hop jumps at the moments the app accepted a chord (`src/analysis/phone_data.py`).
- The Practice scene uses the public-domain hymn Amazing Grace, which ships with its lyrics, to show the lyric line under the chords.
- The "moves" scene (techniques) shows the five pictures the app draws on its ribbon (hammer-on, pull-off, slide, bend, vibrato) and then a real result: the app's own technique detector (`app/src/dsp/technique.ts`) run on the Under the Bridge guitar recording. The orange pitch line, the green pick ticks and the hammer-on / pull-off badges are its real output, scrolling in sync with the audio you hear. The small curves on the five cards are schematic: they show the shape of pitch the detector looks for. It follows single-note lines.
- The "under the hood" scene draws real data (waveform, chromagram, onsets, pitch track) computed from those recordings by `src/analysis/tech_data.py`.

## Rebuild

Needs Python 3.11+ with `playwright`, `edge-tts`, `opencv-python`, `numpy`, `scipy`, `soundfile`, `pillow`; Chrome; and an ffmpeg with libx264 (`winget install Gyan.FFmpeg`).
Put the recordings in `mp3-onlyguitar/` and decode them to `build/audio/{stairway,riptide,505,wonderwall,bridge}.wav` (mono, 44.1 kHz, 16-bit; `ffmpeg -i in.mp3 -ac 1 -ar 44100 out.wav`).
The Slay Hacks logo is not stored in the repo: download the event thumbnail from the Devpost page to `assets/slayhacks-logo.png`.

```powershell
cd app; npm run dev                                            # app on http://localhost:5173
cd ..\hackaton\video\src
$p = "..\build\profile"
python seed_progress.py $p http://localhost:5173/              # invented practice history
python tts.py                                                  # narration -> build/*.mp3 (+ durations)
python analysis/tech_data.py                                   # real analysis data for the tech scene
# real technique data for the moves scene (decode mp3-onlyguitar/Under the bridge... to build/audio/bridge.wav first):
cd ..\..\..\app; $env:MOVES_IN="..\hackaton\video\build\audio\bridge.wav"; $env:MOVES_OUT="..\hackaton\video\build\moves_strip.js"; $env:MOVES_VAR="MOVES_STRIP"; $env:MOVES_FROM="0"; $env:MOVES_TO="26"; npx vitest run tests/dumpMoves.test.ts; cd ..\hackaton\video\src
python record.py $p http://localhost:5173/                     # app in use -> build/app  (close other heavy programs while it runs)
python record_phone.py $p http://localhost:5173/               # app at phone size -> build/phone
python analysis/phone_data.py                                  # when each chord was accepted + loudness, for the 3D scene
npm install three --prefix ..\build\three                      # only the first time
python render_mg.py phone ; python render_mg.py moves ; python render_mg.py logo ; python render_mg.py problem ; python render_mg.py tech ; python render_mg.py why ; python render_mg.py outro
python mix.py                                                  # narration + guitar recordings -> build/mix.wav
python assemble.py                                             # -> ../TabbitHop-SlayHacks.mp4
```

`script.json` holds the narration; scene order and lengths are in `timeline.py`.
