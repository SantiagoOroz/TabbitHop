"""Data that drives the 3D phone scene, taken from the recorded clip: when the app lit a chord green, and how loud the guitar is.
usage: python phone_data.py -> build/phone/data.js"""
import json
from pathlib import Path
import numpy as np, soundfile as sf
from PIL import Image
B = Path(__file__).resolve().parents[2] / 'build'; P = B / 'phone'
c = json.loads((P / 'clips.json').read_text())['practice']
good = []; last = -9; lvl = 0.0; score = None
for i, t in enumerate(c['frames']):
    im = Image.open(P / 'practice' / f'{i:05d}.jpg').convert('RGB'); k = im.width / 309
    row = np.asarray(im.crop((int(12 * k), int(286 * k), int(247 * k), int(302 * k)))).astype(int)   # the "n of 8" progress bar
    n = float(((row[..., 1] > 170) & (row[..., 0] < 120)).mean(1).max())
    ex = np.asarray(im.crop((int(120 * k), int(244 * k), int(290 * k), int(268 * k)))).astype(int)
    if score is None and t > 5 and ((ex[..., 1] - ex[..., 0] > 60) & (ex[..., 1] - ex[..., 2] > 30)).mean() > .03: score = round(t, 3); good.append(score)
    if i and n > lvl + .09 and t - last > .4 and n > .02: good.append(round(t, 3)); last = t; lvl = n
x, sr = sf.read(B / 'audio/wonderwall.wav'); a = int(c['pos'] * sr); seg = np.abs(x[a:a + 12 * sr]); hop = sr // 60
env = np.array([seg[i:i + hop * 3].mean() for i in range(0, len(seg) - hop * 3, hop)]); env = env / np.percentile(env, 98)
(P / 'data.js').write_text('window.PDATA=' + json.dumps({'good': good, 'score': score, 'feed': c['feed'], 'env': [round(float(min(1.3, e)), 3) for e in env]}))
print('good', good, 'score', score, 'feed', c['feed'], 'len', c['frames'][-1])
