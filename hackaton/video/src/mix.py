"""Mixes the soundtrack: narration (edge-tts) over real acoustic-guitar recordings (mp3-onlyguitar/, decoded to build/audio/*.wav).

 - logo: silence + the voice; problem: the Stairway recording (sad, fingerpicked); meet / songs / practice: Riptide (the song changes once the app is presented)
 - wait (Riptide, wrong chord first), phone (Wonderwall) and mic (505) scenes: the recordings, positioned so that what you HEAR is exactly what the app "hears"
   (record.py feeds the same recording to the app's microphone; build/app_timeline.json says when and from where)
 - warm / tech / progress / settings / outro: the 505 recording
usage: python mix.py -> build/mix.wav"""
import glob, json, os, shutil, subprocess
import numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt
from pathlib import Path
import timeline as TL

H = Path(__file__).parent; B = H.parent / 'build'; SR = 44100
FF = os.environ.get('FFMPEG') or next(iter(glob.glob(os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg*', '*', 'bin', 'ffmpeg.exe'))), None) or shutil.which('ffmpeg')
atl = json.loads((B / 'app_timeline.json').read_text())
N = int((TL.TOTAL + 1) * SR)

def voice(vid):
    r = subprocess.run([FF, '-v', 'error', '-i', str(B / f'{vid}.mp3'), '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'], capture_output=True)
    return np.frombuffer(r.stdout, dtype=np.float32)

def env(x, win):
    k = int(win * SR); c = np.cumsum(np.abs(np.pad(x, (k, k))))
    return (c[2 * k:2 * k + len(x)] - c[:len(x)]) / (2 * k)

def smooth(g, attack, release):
    out = np.empty_like(g); y = 0.0
    a = 1 - np.exp(-1 / (attack * SR)); r = 1 - np.exp(-1 / (release * SR))
    for i in range(0, len(g), 8):          # 8-sample steps are plenty for a control signal
        v = g[i]; y += (v - y) * (a if v > y else r); out[i:i + 8] = y
    return out

# ---- narration
vo = np.zeros(N, dtype=np.float32)
for scene, dur, vid in TL.ORDER:
    if not vid: continue
    v = voice(vid); v = v / (np.percentile(np.abs(v), 99.5) + 1e-9) * 0.9
    s = int((TL.START[scene] + TL.VOICE_AT.get(scene, TL.LEAD)) * SR); vo[s:s + len(v)] += v[:N - s]
ve = env(vo, 0.12); duck = smooth((ve > 0.02).astype(np.float32), 0.12, 0.7)       # 1 while someone speaks

# ---- music beds
srcs = {n: sf.read(B / 'audio' / f'{n}.wav')[0].astype(np.float32) for n in ('stairway', 'riptide', '505', 'wonderwall', 'bridge')}
def bed(src, pos0, t0, t1, gain, fin=1.0, fout=1.5, duck_amt=0.7):
    """src audio from `pos0` placed at global time t0 until t1, with fades; the voice ducks it by duck_amt."""
    x = srcs[src]; n = int((t1 - t0) * SR); a = int(pos0 * SR); seg = x[a:a + n]
    seg = np.pad(seg, (0, n - len(seg)))
    rms = np.sqrt(np.mean(seg[: min(len(seg), 20 * SR)] ** 2)) + 1e-9
    seg = seg / rms * 0.09                                    # about -21 dBFS RMS before gains
    f = np.ones(n, dtype=np.float32)
    k = int(fin * SR); f[:k] = np.linspace(0, 1, k) ** 1.5
    k = int(fout * SR); f[-k:] *= np.linspace(1, 0, k) ** 1.5
    out = np.zeros(N, dtype=np.float32); s = int(t0 * SR)
    g = (1 - duck_amt * duck[s:s + n])
    out[s:s + n] = seg * f * gain * g
    return out

S = TL.START; E = {k: S[k] + TL.DUR[k] for k in S}
mus = np.zeros(N, dtype=np.float32)
# Opening: the voice says the name over silence; right after it the sad song starts (Stairway, sparse fingerpicking) and carries the problem.
mus += bed('stairway', 0.0, 3.2, S['meet'] + 1.6, 1.0, fin=1.6, fout=2.4, duck_amt=0.78)
# When the app is presented the song changes to something brighter and strummed: Riptide, through the first three app scenes
mus += bed('riptide', 30.0, S['meet'] - 0.2, E['practice'], 0.95, fin=2.2, fout=0.9, duck_amt=0.72)
# Riptide in the wait scene, 505 in the mic scene: exactly what the app is hearing
for sc in ('wait', 'mic'):
    f = atl['feeds'][sc]; t0 = S[sc] + f['t']; mus += bed(f['src'], f['pos'], t0, E[sc] - 0.2, 1.35, fin=0.15, fout=0.9, duck_amt=0.45)
# Phone scene: Wonderwall, exactly what the phone's app is hearing (record_phone.py); the strings on screen move with it
ph = json.loads((B / 'phone/clips.json').read_text())['practice']
mus += bed('wonderwall', ph['pos'], S['phone'] + TL.PHONE_FEED_AT, E['phone'] + 0.3, 1.45, fin=0.05, fout=1.2, duck_amt=0.5)
# Techniques scene: the Under the Bridge recording from its start, so its real hammer-ons sound exactly when the scene marks them
mus += bed('bridge', TL.MOVES_SRC0, S['moves'] + TL.MOVES_BED_AT, E['moves'] - 0.2, 1.1, fin=0.8, fout=1.0, duck_amt=0.6)
# 505: warm-up / trainers / tech, and the closing scenes
mus += bed('505', 20.0, S['warm'] - 0.1, E['tech'] + 0.2, 1.0, fin=1.2, fout=1.2, duck_amt=0.75)
mus += bed('505', 52.0, S['progress'] - 0.1, S['phone'] + TL.PHONE_FEED_AT - 0.1, 1.0, fin=1.2, fout=1.8, duck_amt=0.75)
mus += bed('riptide', 90.0, S['why'] - 0.3, TL.TOTAL, 0.95, fin=1.8, fout=3.0, duck_amt=0.75)

# a touch of low-cut on the music so the voice sits clean, then mix
sos = butter(2, 90, 'hp', fs=SR, output='sos'); mus = sosfilt(sos, mus).astype(np.float32)
mix = vo * 0.95 + mus
pk = float(np.abs(mix).max()); mix = mix * (0.89 / pk if pk > 0.89 else 1)
mix = np.stack([mix, mix], 1)[: int(TL.TOTAL * SR)]
sf.write(B / 'mix.wav', mix, SR, subtype='PCM_16')
print('voice rms', round(float(np.sqrt(np.mean(vo[vo!=0]**2))),3), 'music rms', round(float(np.sqrt(np.mean(mus[:int(TL.TOTAL*SR)]**2))),3))
print('mix.wav', round(len(mix) / SR, 1), 's  peak', round(float(np.abs(mix).max()), 2))
