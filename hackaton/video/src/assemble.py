"""Builds a clip per scene, cross-fades them and muxes build/mix.wav -> ../TabbitHop-SlayHacks.mp4.
App scenes (recorded screencast frames) sit in a rounded window; camera moves and captions come from build/app_timeline.json.
Needs an ffmpeg with libx264 (WinGet Gyan build)."""
import bisect, glob, json, os, shutil, subprocess, sys
from pathlib import Path
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFilter
import timeline as TL

H = Path(__file__).parent; B = H.parent / 'build'; OUT = H.parent / os.environ.get('OUT_NAME', 'TabbitHop-SlayHacks.mp4')
FF = os.environ.get('FFMPEG') or next(iter(glob.glob(os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg*', '*', 'bin', 'ffmpeg.exe'))), None) or shutil.which('ffmpeg')
APP = {'meet', 'songs', 'practice', 'wait', 'warm', 'mic', 'progress', 'settings'}
atl = json.loads((B / 'app_timeline.json').read_text())
CL = B / 'clips'; CL.mkdir(exist_ok=True)

def run(*a):
    r = subprocess.run([str(x) for x in a], capture_output=True, text=True)
    if r.returncode: print(r.stderr[-2500:]); sys.exit(1)

# ---- app scenes: rounded window over a slowly drifting warm background, eased camera moves inside it, captions on top
WW, WH = 1664, 936; WX, WY = (1920 - WW) // 2, 84; RAD = 26; FPS = 30
PAD = 60   # the background is larger than the frame so it can drift
glow = Image.new('RGB', (1920 + 2 * PAD, 1080 + 2 * PAD), (255, 247, 236)); d = ImageDraw.Draw(glow)
d.ellipse((-350, -350, 750, 550), fill=(255, 196, 150)); d.ellipse((1400, 680, 2400, 1560), fill=(255, 160, 100)); d.ellipse((900, -500, 1900, 200), fill=(200, 210, 235))
BG = np.asarray(glow.filter(ImageFilter.GaussianBlur(190))).astype(np.float32)

def alpha_rect(box, r, fill=255, outline=0, blur=0):
    m = Image.new('L', (3840, 2160), 0); ImageDraw.Draw(m).rounded_rectangle([v * 2 for v in box], r * 2, fill=fill if not outline else None, outline=255 if outline else None, width=outline * 2 or 1)
    m = m.resize((1920, 1080), Image.LANCZOS)
    return np.asarray(m.filter(ImageFilter.GaussianBlur(blur)) if blur else m).astype(np.float32)[..., None] / 255
MASK = alpha_rect((WX, WY, WX + WW, WY + WH), RAD); SHADOW = alpha_rect((WX, WY + 20, WX + WW, WY + WH + 20), RAD, fill=140, blur=26); RING = alpha_rect((WX - 3, WY - 3, WX + WW + 3, WY + WH + 3), RAD + 3, outline=3)
ease = lambda k: (lambda k: k * k * k * (k * (6 * k - 15) + 10))(min(1.0, max(0.0, k)))

def pills(texts):
    """caption pills as RGBA images, drawn by Chrome with the brand font"""
    from playwright.sync_api import sync_playwright
    font = (H.parents[2] / 'app/node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2').as_uri()
    out = {}; (B / 'pills.html').write_text(f"""<meta charset=utf-8><style>@font-face{{font-family:BG;src:url('{font}');font-weight:200 800}}body{{margin:0;background:transparent}}
     #c{{display:inline-flex;align-items:center;gap:20px;margin:40px;background:#0B1028;color:#FFF7EC;padding:19px 42px;border-radius:999px;font:700 39px BG;white-space:nowrap;border:3px solid #FF7A2F;box-shadow:0 12px 34px rgba(30,20,10,.38)}}#c:before{{content:'';width:17px;height:17px;border-radius:50%;background:#FF7A2F}}</style><div id=c>x</div>""", encoding='utf-8')
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', headless=True, args=['--allow-file-access-from-files']); pg = b.new_page(viewport={'width': 1800, 'height': 180}); pg.goto((B / 'pills.html').as_uri())
        for t in texts:
            pg.evaluate("async t=>{document.getElementById('c').textContent=t;await document.fonts.load('700 39px BG')}", t)
            w = pg.evaluate("document.getElementById('c').offsetWidth"); f = B / 'pill.png'
            pg.screenshot(path=str(f), omit_background=True, clip={'x': 0, 'y': 0, 'width': w + 80, 'height': 170})
            out[t] = np.asarray(Image.open(f).convert('RGBA')).astype(np.float32)
        b.close()
    return out

def app_clip(name, dur, out, PILL):
    fr = [f for f in atl['frames'] if f['scene'] == name]; t0 = atl['tl'][name]['start']; ts = [f['t'] - t0 for f in fr]
    caps = [c for c in atl['caps'].get(name, [])]; zs = [[-9, .5, .5, 1.0]] + atl['zooms'].get(name, [])
    enc = subprocess.Popen([str(FF), '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1920x1080', '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', str(out)], stdin=subprocess.PIPE)
    last = (None, None); gt = TL.START[name]
    for k in range(int(round(dur * FPS))):
        t = k / FPS
        i = max(0, bisect.bisect_right(ts, t) - 1)
        if last[0] != i: last = (i, cv2.cvtColor(cv2.imdecode(np.fromfile(str(B / 'app' / fr[i]['file']), np.uint8), cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB))
        src = last[1]; sh, sw = src.shape[:2]
        # camera: each move eases from wherever the previous one had got to
        cx, cy, s = .5, .5, 1.0
        for (zt, zx, zy, zs_) in zs:
            e = ease((t - zt) / 1.1); cx += (zx - cx) * e; cy += (zy - cy) * e; s += (zs_ - s) * e
        h = .5 / s; cx = min(1 - h, max(h, cx)); cy = min(1 - h, max(h, cy))
        q = 2 * s * WW / sw
        M = np.float32([[q, 0, WW - cx * sw * q], [0, q, WH - cy * sh * q]])
        win = cv2.resize(cv2.warpAffine(src, M, (WW * 2, WH * 2), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), (WW, WH), interpolation=cv2.INTER_AREA)
        dx, dy = PAD + PAD * .9 * np.sin((gt + t) * .16), PAD + PAD * .9 * np.cos((gt + t) * .13)
        img = cv2.warpAffine(BG, np.float32([[1, 0, -dx], [0, 1, -dy]]), (1920, 1080), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        layer = np.zeros((1080, 1920, 3), np.float32); layer[WY:WY + WH, WX:WX + WW] = win
        m, shd, ring = MASK, SHADOW, RING
        e = 1 - (1 - min(1, t / .8)) ** 4
        if e < .9999:                                  # the window rises into place as the scene starts
            sc = .93 + .07 * e; A = np.float32([[sc, 0, 960 * (1 - sc)], [0, sc, 540 * (1 - sc) + 46 * (1 - e)]]); w = lambda a: cv2.warpAffine(a, A, (1920, 1080), flags=cv2.INTER_LINEAR)
            layer = w(layer); m, shd, ring = (w(x)[..., None] for x in (MASK, SHADOW, RING))
        img += (np.float32([30, 42, 74]) - img) * shd; img += (layer - img) * m; img += (np.float32([255, 122, 47]) - img) * ring
        for ci, (ct, text) in enumerate(caps):
            end = caps[ci + 1][0] if ci + 1 < len(caps) else 1e9
            a = min(1, max(0, (t - ct) / .35)) * min(1, max(0, (end + .12 - t) / .22)) if text else 0
            if a <= 0: continue
            P = PILL[text]; ph, pw = P.shape[:2]; x = (1920 - pw) // 2; y = int(1000 - 40 - 39 + 18 * (1 - min(1, (t - ct) / .35)) ** 2)
            hh = min(ph, 1080 - y); al = P[:hh, :, 3:] / 255 * a; img[y:y + hh, x:x + pw] += (P[:hh, :, :3] - img[y:y + hh, x:x + pw]) * al
        enc.stdin.write(np.clip(img + .5, 0, 255).astype(np.uint8).tobytes())
    enc.stdin.close(); enc.wait()

# ---- clips (ONLY=a,b rebuilds just those)
only = [x for x in os.environ.get('ONLY', '').split(',') if x]
PILL = pills({c[1] for n, v in atl['caps'].items() for c in v if c[1]})
for name, dur, _ in TL.ORDER:
    if only and name not in only: continue
    out = CL / f'{name}.mp4'
    if name not in APP: run(FF, '-y', '-v', 'error', '-framerate', 30, '-i', B / 'mg' / name / '%05d.jpg', '-frames:v', int(round(dur * 30)), '-c:v', 'libx264', '-crf', 14, '-preset', 'veryfast', '-pix_fmt', 'yuv420p', out)
    else: app_clip(name, dur, out, PILL)
    print('clip', name, flush=True)
if os.environ.get('CLIPS_ONLY'): sys.exit()

# ---- final
ins = []; fc = []
for name, dur, _ in TL.ORDER: ins += ['-i', CL / f'{name}.mp4']
ins += ['-i', B / 'mix.wav']
n = len(TL.ORDER); prev = '[0:v]'
for i in range(1, n):
    fc.append(f'{prev}[{i}:v]xfade=transition=fade:duration={TL.XF}:offset={TL.START[TL.ORDER[i][0]]:.3f}[x{i}]'); prev = f'[x{i}]'
tot = TL.TOTAL
fc.append(f'{prev}fade=t=in:st=0:d=0.5,fade=t=out:st={tot - 1.2:.2f}:d=1.2,format=yuv420p[v]')
fc.append(f'[{n}:a]loudnorm=I=-16:TP=-1.5:LRA=9,afade=t=out:st={tot - 1.8:.2f}:d=1.8[a]')
run(FF, '-y', '-v', 'error', *ins, '-filter_complex', ';'.join(fc), '-map', '[v]', '-map', '[a]', '-t', f'{tot:.2f}', '-c:v', 'libx264', '-preset', 'medium', '-crf', 17, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', OUT)
print(OUT, round(tot, 1), 's', round(OUT.stat().st_size / 1e6, 1), 'MB')
