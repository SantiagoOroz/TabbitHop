"""Renders motion-graphics scenes from mg.html to JPEG frames.
usage: render_mg.py <logo|problem|moves|tech|phone|why|outro> [--test=t1,t2,...] [--part=i/n] [--range=t0-t1]
MG_CARD=github renders the closing card with the repository instead of the hackathon (for other events).
--test writes build/test_<scene>_<t>.png; otherwise build/mg/<scene>/%05d.jpg at 30 fps for the scene's length (timeline.py)."""
import os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
import timeline as TL
H = Path(__file__).parent; B = H.parent / 'build'; OUT = B / 'mg'
FPS = 30
scene = sys.argv[1]; test = None; rng = None; part = (0, 1)
for a in sys.argv[2:]:
    if a.startswith('--test='): test = [float(x) for x in a[7:].split(',')]
    if a.startswith('--range='): rng = [float(x) for x in a[8:].split('-')]
    if a.startswith('--part='): i, n = a[7:].split('/'); part = (int(i), int(n))
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', headless=True, args=['--allow-file-access-from-files', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'])
    pg = b.new_page(viewport={'width': 1920, 'height': 1080})
    pg.on('console', lambda m: print('console', m.type, m.text[:200]) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: print('pageerror', str(e)[:300]))
    pg.goto((H / ('phone.html' if scene == 'phone' else 'mg.html')).as_uri() + ('?card=' + os.environ['MG_CARD'] if os.environ.get('MG_CARD') else '')); pg.wait_for_function('typeof window.show === "function"', timeout=30000); pg.wait_for_timeout(900); pg.evaluate("document.fonts.ready")
    if test:
        for t in test:
            pg.evaluate(f"show('{scene}',{t})"); pg.wait_for_timeout(60)
            pg.screenshot(path=str(B / f'test_{scene}_{t}.png'))
    else:
        dur = TL.DUR[scene]; d = OUT / scene; d.mkdir(parents=True, exist_ok=True)
        n = int(round(dur * FPS))
        for k in range(part[0], n, part[1]):
            if rng and not rng[0] <= k / FPS <= rng[1]: continue
            pg.evaluate(f"show('{scene}',{k / FPS})")
            pg.screenshot(path=str(d / f'{k:05d}.jpg'), type='jpeg', quality=93)
        print(scene, n, 'frames')
    b.close()
