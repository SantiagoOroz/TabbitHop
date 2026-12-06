"""Builds a clip per scene, cross-fades them and muxes build/mix.wav -> ../TabbitHop-SlayHacks.mp4.
App scenes (recorded screencast frames) sit in a rounded window over a warm TabbitHop background.
Needs an ffmpeg with libx264 (WinGet Gyan build)."""
import glob, json, os, shutil, subprocess, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
import timeline as TL

H = Path(__file__).parent; B = H.parent / 'build'; OUT = H.parent / os.environ.get('OUT_NAME', 'TabbitHop-SlayHacks.mp4')
FF = os.environ.get('FFMPEG') or next(iter(glob.glob(os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg*', '*', 'bin', 'ffmpeg.exe'))), None) or shutil.which('ffmpeg')
APP = {'meet', 'songs', 'practice', 'wait', 'wait2', 'warm', 'mic', 'progress', 'settings'}
atl = json.loads((B / 'app_timeline.json').read_text())
CL = B / 'clips'; CL.mkdir(exist_ok=True)

def run(*a):
    r = subprocess.run([str(x) for x in a], capture_output=True, text=True)
    if r.returncode: print(r.stderr[-2500:]); sys.exit(1)

# ---- window frame: cream background, soft orange / navy glows, rounded app window with a tangerine ring
WW, WH = 1664, 936; WX, WY = (1920 - WW) // 2, 96; R = 26
glow = Image.new('RGB', (1920, 1080), (255, 247, 236)); d = ImageDraw.Draw(glow)
d.ellipse((-350, -350, 750, 550), fill=(255, 196, 150)); d.ellipse((1350, 620, 2350, 1500), fill=(255, 160, 100)); d.ellipse((900, -500, 1900, 200), fill=(200, 210, 235))
bg = glow.filter(ImageFilter.GaussianBlur(190))
sh = Image.new('L', (1920, 1080), 0); ImageDraw.Draw(sh).rounded_rectangle((WX, WY + 18, WX + WW, WY + WH + 18), R, fill=150)
bg.paste(Image.new('RGB', bg.size, (30, 42, 74)), mask=sh.filter(ImageFilter.GaussianBlur(24)))
bg.save(B / 'appbg.png')
frame = bg.convert('RGBA')
hole = Image.new('L', (3840, 2160), 255); ImageDraw.Draw(hole).rounded_rectangle((WX * 2, WY * 2, (WX + WW) * 2, (WY + WH) * 2), R * 2, fill=0)
frame.putalpha(hole.resize((1920, 1080), Image.LANCZOS))
ring = Image.new('RGBA', (3840, 2160), (0, 0, 0, 0)); ImageDraw.Draw(ring).rounded_rectangle((WX * 2 - 3, WY * 2 - 3, (WX + WW) * 2 + 3, (WY + WH) * 2 + 3), R * 2 + 3, outline=(255, 122, 47, 255), width=6)
frame = Image.alpha_composite(frame, ring.resize((1920, 1080), Image.LANCZOS)); frame.save(B / 'appframe.png')

# ---- clips
for name, dur, _ in TL.ORDER:
    out = CL / f'{name}.mp4'
    if name not in APP:
        run(FF, '-y', '-v', 'error', '-framerate', 30, '-i', B / 'mg' / name / '%05d.jpg', '-frames:v', int(round(dur * 30)), '-c:v', 'libx264', '-crf', 14, '-preset', 'veryfast', '-pix_fmt', 'yuv420p', out)
    else:
        fr = [f for f in atl['frames'] if f['scene'] == name]; t0 = atl['tl'][name]['start']; t1 = atl['tl'][name]['end']
        lines = []
        for i, f in enumerate(fr):
            a = t0 if i == 0 else f['t']; b = fr[i + 1]['t'] if i + 1 < len(fr) else t1
            if b <= a: continue
            lines.append(f"file 'app/{f['file']}'\nduration {b - a:.4f}")
        lines.append(f"file 'app/{fr[-1]['file']}'")
        (B / f'list_{name}.txt').write_text('\n'.join(lines), encoding='utf-8')
        run(FF, '-y', '-v', 'error', '-f', 'concat', '-safe', 0, '-i', B / f'list_{name}.txt', '-loop', 1, '-i', B / 'appbg.png', '-i', B / 'appframe.png',
            '-filter_complex', f'[0:v]fps=30,tpad=stop_mode=clone:stop_duration=6,scale={WW}:{WH}:flags=lanczos,format=rgb24[a];[1:v][a]overlay={WX}:{WY}[b];[b][2:v]overlay=0:0,format=yuv420p[v]',
            '-map', '[v]', '-t', dur, '-r', 30, '-c:v', 'libx264', '-crf', 14, '-preset', 'veryfast', out)
    print('clip', name)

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
