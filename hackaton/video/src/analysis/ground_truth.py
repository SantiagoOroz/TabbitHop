"""Chord ground truth for the metrics: an INDEPENDENT scan (scipy STFT + 24 major/minor triad templates, no app code) of each
guitar recording, cut into chord segments with an onset time. The app's own DSP is then scored against it by
app/tests/realGuitarChords.test.ts. Also copies the recordings as 16-bit mono WAVs next to that test (git-ignored).
usage: python ground_truth.py <wav> [<wav> ...] -> app/tests/fixtures/real-chords/{name}.wav + chords.json"""
import json, shutil, sys
from collections import Counter
from pathlib import Path
import numpy as np, soundfile as sf
from scipy.signal import stft
sys.path.insert(0, str(Path(__file__).parent))
from chords_scan import chroma_frames, label

OUT = Path(__file__).resolve().parents[4] / 'app' / 'tests' / 'fixtures' / 'real-chords'
OUT.mkdir(parents=True, exist_ok=True)
HOP = 0.1
res = {}
for path in sys.argv[1:]:
    p = Path(path); name = p.stem
    x, sr = sf.read(p); x = x if x.ndim == 1 else x.mean(1)
    sf.write(OUT / f'{name}.wav', x, sr, subtype='PCM_16')
    t, C = chroma_frames(x, sr, hop=HOP, win=0.4)
    lab, sc = label(C)
    sm = [Counter(lab[max(0, i - 4):i + 5]).most_common(1)[0][0] for i in range(len(lab))]
    f, tt, Z = stft(x, sr, nperseg=1024, noverlap=768); S = np.log1p(np.abs(Z) * 50)
    flux = np.maximum(0, np.diff(S, axis=1)).sum(0)
    segs = []; cur = sm[0]; st = 0
    for i, l in enumerate(sm + [None]):
        if l == cur: continue
        dur = (i - st) * HOP
        if dur >= 1.2 and float(np.mean(sc[st:i])) >= 0.85:
            t_run = float(t[st])      # centre of the first window of the run
            lo, hi = max(0, t_run - 0.5), t_run + 0.3
            m = (tt[1:] >= lo) & (tt[1:] <= hi)
            onset = float(tt[1:][m][int(np.argmax(flux[m]))]) if m.any() else t_run
            segs.append({'onset': round(onset, 3), 'end': round(float(t[i - 1]), 2), 'chord': cur})
        cur = l; st = i
    res[name] = {'sampleRate': sr, 'segments': segs}
    print(name, len(segs), 'segments;', Counter(s['chord'] for s in segs).most_common(8))
(OUT / 'chords.json').write_text(json.dumps(res, indent=1))
