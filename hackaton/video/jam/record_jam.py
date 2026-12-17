"""Records the live Jam Mode demo (app at http://localhost:5173, demo audio public/jam-demo/fuego.wav).
Writes build/jam/demo.webm and build/jam/demo.json (seconds from video start to the Start click and to the audio start).
The page plays the recording and feeds it to the agents exactly like the microphone; the sound is added later by assemble_jam.py."""
import json, sys, time
sys.stdout.reconfigure(encoding='utf-8')
from pathlib import Path
from playwright.sync_api import sync_playwright

H = Path(__file__).parent; B = H.parent / 'build' / 'jam'; B.mkdir(parents=True, exist_ok=True)
N = {n['id']: n['text'] for n in json.loads((H / 'narration.json').read_text(encoding='utf-8'))}
CAPS = [(0.5, 8.8, 'n3'), (13.5, 24.4, 'n4'), (25.0, 36.1, 'n5'), (56.5, 62.2, 'n6')]
END = 63.0

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 1600, 'height': 900}, record_video_dir=str(B / 'raw'), record_video_size={'width': 1600, 'height': 900})
    pg = ctx.new_page(); t_page = time.time()
    pg.goto('http://localhost:5173/?jamfile=fuego.wav')
    pg.wait_for_timeout(1500)
    pg.click('[data-view="jam"]')
    pg.add_style_tag(content='#cap{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:1250px;background:rgba(27,36,64,.92);color:#fff;font:600 24px/1.35 Inter,sans-serif;padding:14px 26px;border-radius:16px;z-index:9999;text-align:center;transition:opacity .3s}')
    pg.evaluate("document.body.insertAdjacentHTML('beforeend','<div id=cap style=opacity:0></div>')")
    pg.wait_for_timeout(1200)
    pg.locator('#view-jam button', has_text='Start').first.click(); t_click = time.time() - t_page
    pg.wait_for_function('window.jamDemoStart', timeout=20000)
    audio = pg.evaluate('window.jamDemoStart') / 1000 - t_page
    events = sorted([(a, 'cap', k) for a, _, k in CAPS] + [(z, 'off', '') for _, z, _ in CAPS] +
                    [(24.6, 'scroll', 'trace'), (38.0, 'scroll', 'top')])
    for at, kind, arg in events:
        wait = t_click + at - (time.time() - t_page)
        if wait > 0: pg.wait_for_timeout(wait * 1000)
        if kind == 'cap': pg.evaluate("t => { const c = document.getElementById('cap'); c.textContent = t; c.style.opacity = 1 }", N[arg])
        elif kind == 'off': pg.evaluate("document.getElementById('cap').style.opacity = 0")
        elif arg == 'trace': pg.evaluate("document.querySelector('.jam-trace').scrollIntoView({behavior:'smooth', block:'end'})")
        else: pg.evaluate("window.scrollTo({top:0, behavior:'smooth'})")
    rest = t_click + END - (time.time() - t_page)
    if rest > 0: pg.wait_for_timeout(rest * 1000)
    trace = pg.evaluate("document.querySelector('.jam-log')?.innerText.slice(-3000)")
    ctx.close(); b.close()
vid = sorted((B / 'raw').glob('*.webm'), key=lambda f: f.stat().st_mtime)[-1]
vid.replace(B / 'demo.webm')
(B / 'demo.json').write_text(json.dumps({'click': t_click, 'audio': audio}))
print('click', round(t_click, 2), 'audio', round(audio, 2)); print(trace)
