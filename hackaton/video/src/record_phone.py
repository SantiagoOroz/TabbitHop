"""Records the app at phone size for the 3D phone scene: build/phone/<clip>/*.jpg + build/phone/clips.json.
usage: python record_phone.py <seeded_profile_dir> [app_url]
The Wait Mode clip listens to the Wonderwall recording as its microphone (fake_guitar.js); mix.py plays the same recording in sync."""
import base64, json, shutil, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

H = Path(__file__).parent; VID = H.parent; B = VID / 'build'; OUT = B / 'phone'
URL = sys.argv[2] if len(sys.argv) > 2 else 'http://localhost:5173/'
WW_POS = 41.0; PRE = 1.6   # the recording starts feeding the app PRE seconds into the practice clip
RUN = B / 'profile_run'; shutil.rmtree(RUN, ignore_errors=True); shutil.copytree(Path(sys.argv[1]), RUN)
shutil.rmtree(OUT, ignore_errors=True); OUT.mkdir(parents=True)
clips = {}
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(str(RUN), channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required'],
                                               viewport={'width': 412, 'height': 892}, device_scale_factor=2.5, is_mobile=True, has_touch=True)
    ctx.add_init_script(path=str(VID / 'fake_guitar.js')); ctx.add_init_script(path=str(H / 'overlay.js'))
    pg = ctx.new_page()
    pg.route('**/__track/wonderwall.wav', lambda r: r.fulfill(path=str(B / 'audio/wonderwall.wav'), content_type='audio/wav'))
    cdp = ctx.new_cdp_session(pg); cur = {'c': None}
    def on_frame(ev):
        c = cur['c']
        if c:
            fr = clips[c]['frames']; (OUT / c / f'{len(fr):05d}.jpg').write_bytes(base64.b64decode(ev['data'])); fr.append(ev['metadata']['timestamp'] - clips[c]['t0'])
        cdp.send('Page.screencastFrameAck', {'sessionId': ev['sessionId']})
    cdp.on('Page.screencastFrame', on_frame)
    cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 92, 'maxWidth': 1030, 'maxHeight': 2230})
    def start(c): (OUT / c).mkdir(); clips[c] = {'t0': time.time(), 'frames': []}; cur['c'] = c
    def at(c, t):
        while time.time() - clips[c]['t0'] < t: pg.wait_for_timeout(15)
    def nav(n): pg.evaluate("n=>[...document.querySelectorAll('button')].find(b=>b.offsetParent&&b.textContent.trim()===n).click()", n); pg.wait_for_timeout(500)
    def off(sel): return pg.evaluate("s=>{const e=[...document.querySelectorAll(s)].find(e=>e.offsetParent);return e?e.getBoundingClientRect().top+scrollY:0}", sel)
    def still(n): pg.wait_for_timeout(500); pg.screenshot(path=str(OUT / f'{n}.jpg'), type='jpeg', quality=94)

    pg.goto(URL); pg.wait_for_timeout(2200)
    still('today_top')
    y = off('.today h1, .today h2'); pg.evaluate(f'scrollTo(0,{y - 130})'); still('today')
    pg.evaluate('scrollTo(0,0)'); nav('Progress'); y = off('#view-progreso h2'); pg.evaluate(f'scrollTo(0,{y - 130})'); still('progress')
    y = pg.evaluate("(()=>{const n=document.querySelector('#view-progreso .progress-song');return n?n.getBoundingClientRect().top+scrollY-110:900})()"); pg.evaluate(f'scrollTo(0,{y})'); still('progress2')
    pg.evaluate('scrollTo(0,0)'); nav('Songs'); y = off('#view-biblioteca h2'); pg.evaluate(f'scrollTo(0,{y - 130})'); pg.wait_for_timeout(500); still('songs')
    start('songs'); at('songs', .4); pg.evaluate(f"__d.scrollTo({y + 900},1500)"); at('songs', 2.2); cur['c'] = None
    pg.get_by_placeholder('Search by title or artist').fill('Wonderwall'); pg.wait_for_timeout(400)
    pg.locator('.song-row').filter(has_text='Wonderwall').first.get_by_role('button', name='Practice').click(); pg.wait_for_timeout(2500)
    pg.evaluate("__trackLoad('/__track/wonderwall.wav')")
    pg.locator('#view-practica select[aria-label="Practice mode"]').select_option(label='Wait for the note'); pg.wait_for_timeout(400)
    s = pg.locator('#view-practica select[aria-label="Strumming"]')
    if s.count(): s.evaluate("e=>{e.selectedIndex=1;e.dispatchEvent(new Event('change',{bubbles:true}))}")
    pg.wait_for_timeout(800); pg.evaluate('scrollTo(0,0)')
    pg.locator('#view-practica button').filter(has_text='▶').first.click(); pg.evaluate('document.activeElement.blur()'); pg.wait_for_timeout(1800)
    start('practice'); at('practice', PRE); pg.evaluate(f"__track('/__track/wonderwall.wav', {WW_POS})"); clips['practice']['feed'] = time.time() - clips['practice']['t0']
    at('practice', PRE + 10.5); cur['c'] = None; still('practice_end')
    cdp.send('Page.stopScreencast'); pg.wait_for_timeout(300); ctx.close()
clips['practice']['pos'] = WW_POS
(OUT / 'clips.json').write_text(json.dumps(clips)); (OUT / 'clips.js').write_text('window.CLIPS=' + json.dumps(clips))
print({k: (len(v['frames']), v.get('feed')) for k, v in clips.items()})
