"""Builds build/jam/TabbitHop-Jam-walkthrough.mp4: cards (cards.html) + the live demo (record_jam.py) + narration (edge-tts) + the guitar recording."""
import glob, json, os, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

H = Path(__file__).parent; V = H.parent; B = V / 'build' / 'jam'
FF = glob.glob(os.path.expandvars(r'%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin'))[0]
ffmpeg = str(Path(FF) / 'ffmpeg.exe')
GUITAR = V.parent.parent / 'app' / 'public' / 'jam-demo' / 'fuego.wav'
demo = json.loads((B / 'demo.json').read_text())
PRE = 0.3                      # seconds of demo video kept before the Start click
DEMO_LEN = 63.0 + PRE
# (card, start, length)
T_TITLE, T_ARCH, T_DEMO = 0.0, 9.5, 38.0
T_RES = T_DEMO + DEMO_LEN; T_OUT = T_RES + 16.0; END = T_OUT + 7.0
NARR = {'n1': 0.6, 'n2': 10.0, 'n3': T_DEMO + PRE + 0.5, 'n4': T_DEMO + PRE + 13.5, 'n5': T_DEMO + PRE + 25.0,
        'n6': T_DEMO + PRE + 56.5, 'n7': T_RES + 0.5, 'n8': T_OUT + 0.5}

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome'); pg = b.new_page(viewport={'width': 1920, 'height': 1080})
    pg.goto((H / 'cards.html').as_uri()); pg.wait_for_timeout(1500); pg.evaluate('document.fonts.ready')
    for c in ['title', 'arch', 'results', 'outro']:
        pg.evaluate(f"show('{c}')"); pg.wait_for_timeout(150); pg.screenshot(path=str(B / f'card_{c}.png'))
    b.close()

def run(args): subprocess.run([ffmpeg, '-v', 'error', '-y', *args], check=True)

def card(name, length, out):
    run(['-loop', '1', '-t', str(length), '-i', str(B / f'card_{name}.png'), '-vf', 'fps=30,format=yuv420p,fade=in:st=0:d=0.4,fade=out:st=%.2f:d=0.4' % (length - 0.4),
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(out)])

card('title', T_ARCH - T_TITLE, B / 'c1.mp4')
card('arch', T_DEMO - T_ARCH, B / 'c2.mp4')
run(['-ss', str(demo['click'] - PRE), '-t', str(DEMO_LEN), '-i', str(B / 'demo.webm'), '-vf', 'scale=1920:1080:flags=lanczos,fps=30,format=yuv420p,fade=in:st=0:d=0.3',
     '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(B / 'c3.mp4')])
card('results', T_OUT - T_RES, B / 'c4.mp4')
card('outro', END - T_OUT, B / 'c5.mp4')
(B / 'list.txt').write_text(''.join(f"file 'c{i}.mp4'\n" for i in range(1, 6)))
run(['-f', 'concat', '-safe', '0', '-i', str(B / 'list.txt'), '-c', 'copy', str(B / 'video.mp4')])

guitar_at = T_DEMO + PRE + (demo['audio'] - demo['click'])
inputs = ['-i', str(B / 'video.mp4'), '-i', str(GUITAR)]
filt = [f"[1:a]volume=0.6,adelay={int(guitar_at * 1000)}:all=1[g]"]
mix = ['[g]']
for k, (nid, at) in enumerate(NARR.items()):
    inputs += ['-i', str(B / f'{nid}.mp3')]
    filt.append(f"[{k + 2}:a]volume=1.6,adelay={int(at * 1000)}:all=1[v{k}]"); mix.append(f'[v{k}]')
filt.append(f"{''.join(mix)}amix=inputs={len(mix)}:normalize=0,alimiter=limit=0.95,apad[a]")
run([*inputs, '-filter_complex', ';'.join(filt), '-map', '0:v', '-map', '[a]', '-t', str(END), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
     str(B / 'TabbitHop-Jam-walkthrough.mp4')])
print('done', END)
