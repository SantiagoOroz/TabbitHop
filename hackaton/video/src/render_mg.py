"""Renders motion-graphics scenes from mg.html to JPEG frames.
usage: render_mg.py <logo|problem|tech|outro> [--test=t1,t2,...] [--part=i/n]
--test writes build/test_<scene>_<t>.png; otherwise build/mg/<scene>/%05d.jpg at 30 fps for the scene's length (timeline.py)."""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright
import timeline as TL
H = Path(__file__).parent; B = H.parent / 'build'; OUT = B / 'mg'
FPS = 30
scene = sys.argv[1]; test = None; part = (0, 1)
for a in sys.argv[2:]:
    if a.startswith('--test='): test = [float(x) for x in a[7:].split(',')]
    if a.startswith('--part='): i, n = a[7:].split('/'); part = (int(i), int(n))
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', headless=True, args=['--allow-file-access-from-files'])
    pg = b.new_page(viewport={'width': 1920, 'height': 1080})
    pg.on('console', lambda m: print('console', m.type, m.text[:200]) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: print('pageerror', str(e)[:300]))
    pg.goto((H / 'mg.html').as_uri()); pg.wait_for_timeout(900); pg.evaluate("document.fonts.ready")
    if test:
        for t in test:
            pg.evaluate(f"show('{scene}',{t})"); pg.wait_for_timeout(60)
            pg.screenshot(path=str(B / f'test_{scene}_{t}.png'))
    else:
        dur = TL.DUR[scene]; d = OUT / scene; d.mkdir(parents=True, exist_ok=True)
        n = int(round(dur * FPS))
        for k in range(part[0], n, part[1]):
            pg.evaluate(f"show('{scene}',{k / FPS})")
            pg.screenshot(path=str(d / f'{k:05d}.jpg'), type='jpeg', quality=93)
        print(scene, n, 'frames')
    b.close()
