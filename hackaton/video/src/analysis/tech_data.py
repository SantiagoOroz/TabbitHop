"""Real analysis data for the "under the hood" scene: waveform, chromagram frames, onsets and a pitch track,
computed from the guitar recordings. Writes build/tech_data.js (loaded by mg.html)."""
import json, sys
from pathlib import Path
import numpy as np, soundfile as sf
sys.path.insert(0, str(Path(__file__).parent))
from chords_scan import chroma_frames, label, NOTES

B = Path(__file__).parent.parent.parent / 'build'
FPS = 30

def load(name, t0, t1):
    x, sr = sf.read(B / 'audio' / f'{name}.wav'); x = x if x.ndim == 1 else x.mean(1)
    return x[int(t0 * sr):int(t1 * sr)], sr

# --- chromagram + chord + onsets from the Riptide strumming (a clean 7-second stretch at the G# -> C# -> A#m changes)
x, sr = load('riptide', 11.2, 18.2)
t, C = chroma_frames(x, sr, hop=1 / FPS, win=0.25)
Cn = C / (C.max(0, keepdims=True) + 1e-12)
chord, score = label(C)
# onsets: half-wave rectified spectral flux of a log-magnitude STFT
from scipy.signal import stft, find_peaks
f, tt, Z = stft(x, sr, nperseg=1024, noverlap=768)
S = np.log1p(np.abs(Z) * 50); flux = np.maximum(0, np.diff(S, axis=1)).sum(0); flux = flux / flux.max()
pk, _ = find_peaks(flux, height=0.28, distance=int(0.12 / (tt[1] - tt[0])))
onsets = [round(float(tt[i + 1]), 3) for i in pk]
# waveform peaks
n = 700; seg = len(x) // n
wave = [[round(float(x[i * seg:(i + 1) * seg].min()), 3), round(float(x[i * seg:(i + 1) * seg].max()), 3)] for i in range(n)]

# --- pitch track from the Stairway fingerpicking (monophonic enough): autocorrelation per frame
y, sr2 = load('stairway', 2.0, 8.0)
hop = int(sr2 / FPS); win = 4096; track = []
for i in range(0, len(y) - win, hop):
    fr = y[i:i + win] * np.hanning(win); ac = np.correlate(fr, fr, 'full')[win - 1:]
    lo, hi = int(sr2 / 500), int(sr2 / 80)
    k = lo + int(np.argmax(ac[lo:hi])); conf = ac[k] / (ac[0] + 1e-12)
    if 1 < k < len(ac) - 2 and conf > 0.8 and ac[0] > 1e-4:
        a0, b0, c0 = ac[k - 1], ac[k], ac[k + 1]; d = 0.5 * (a0 - c0) / (a0 - 2 * b0 + c0 + 1e-12); fq = sr2 / (k + d)
        m = 69 + 12 * np.log2(fq / 440); track.append([round(i / sr2, 3), round(float(fq), 2), int(round(m)), round(float((m - round(m)) * 100), 1)])
    else: track.append([round(i / sr2, 3), None, None, None])
good = [p for p in track if p[1]]
print('pitch frames', len(good), 'of', len(track), 'median |cents|', float(np.median([abs(p[3]) for p in good])) if good else None)
data = {'fps': FPS, 'chroma': [[round(float(v), 3) for v in Cn[:, i]] for i in range(Cn.shape[1])], 'chord': chord,
        'onsets': onsets, 'wave': wave, 'wave_dur': 7.0, 'pitch': track, 'notes': NOTES}
(B / 'tech_data.js').write_text('window.TECH=' + json.dumps(data) + ';', encoding='utf-8')
print('chroma frames', Cn.shape[1], 'onsets', len(onsets), 'pitch frames', len(track), 'chords', sorted(set(chord)))
