"""Records the app in use (captions + a fake cursor) for the app scenes of the video.

usage: python record.py <seeded_profile_dir> [app_url] [scene,scene,...]
Writes build/app/<scene>/*.jpg (screencast frames) and build/app_timeline.json
(frame timestamps + the moments where the guitar recording starts feeding the app's "microphone").

The guitar you hear and the guitar the app listens to are the same recordings (mp3-onlyguitar/): `fake_guitar.js`
plays the recording into the page as its microphone input, so the app's chord detection runs on real guitar audio.
"""
import base64, json, shutil, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
import timeline as TL

H = Path(__file__).parent; VID = H.parent; B = VID / 'build'; APPDIR = B / 'app'
SEED = Path(sys.argv[1])
URL = sys.argv[2] if len(sys.argv) > 2 else 'http://localhost:5173/'
ALL = ['meet', 'songs', 'practice', 'wait', 'wait2', 'warm', 'mic', 'progress', 'settings']
only = sys.argv[3].split(',') if len(sys.argv) > 3 else ALL
TLF = B / 'app_timeline.json'
prev = json.loads(TLF.read_text()) if (len(sys.argv) > 3 and TLF.exists()) else {'frames': [], 'tl': {}, 'feeds': {}}
RUN = B / 'profile_run'
shutil.rmtree(RUN, ignore_errors=True); shutil.copytree(SEED, RUN)
APPDIR.mkdir(parents=True, exist_ok=True)
for sc in only: shutil.rmtree(APPDIR / sc, ignore_errors=True)

# Wonderwall recording (Em7 G Dsus4 A7sus4 / Cadd9 Dsus4 A7sus4, capo 1 -> sounds Fm7 G# D#sus4 A#7sus4 / C#add9 D#sus4 A#7sus4):
# from 41.0 s the verse's last cycle plays and goes straight into the chorus, the 8 chords of the chord sheet, one after another
TRACKWW = '/__track/wonderwall.wav'
WW_POS = 41.0
WAIT_FEED_T = 4.6   # in-scene second of the wait scene at which the recording starts feeding the app
# 505 (Dm Em Dm Em...): the app waits for Dm and the recording starts on Em (8.3 s), so the first thing it hears is the WRONG chord; Dm comes at 11.6 s, right
WRONG_POS = 8.25
WAIT2_FEED_T = 4.0
TRACK505 = '/__track/505.wav'   # the mic scene uses a different recording: its Dm / Em are unshifted open chords the Chord test can verify
MIC_FEED_T = 2.8
MIC_POS = 4.5   # 505 plays Em at 8.0 s: 2.5 s after the feed starts, once the Chord test is armed on Em
frames = []; tl = dict(prev['tl']); feeds = dict(prev['feeds'])

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(str(RUN), channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required'],
                                               viewport={'width': 1152, 'height': 648}, device_scale_factor=1.5)
    ctx.add_init_script(path=str(VID / 'fake_guitar.js')); ctx.add_init_script(path=str(H / 'overlay.js'))
    page = ctx.new_page()
    page.route('**/__track/wonderwall.wav', lambda r: r.fulfill(path=str(B / 'audio/wonderwall.wav'), content_type='audio/wav'))
    page.route('**/__track/505.wav', lambda r: r.fulfill(path=str(B / 'audio/505.wav'), content_type='audio/wav'))
    cdp = ctx.new_cdp_session(page)
    cur = {'dir': None}

    def on_frame(ev):
        d = cur['dir']
        if d is not None:
            n = len(frames); (d / f'{n:05d}.jpg').write_bytes(base64.b64decode(ev['data'])); frames.append((d.name, n, ev['metadata']['timestamp']))
        cdp.send('Page.screencastFrameAck', {'sessionId': ev['sessionId']})
    cdp.on('Page.screencastFrame', on_frame)
    cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 90, 'maxWidth': 1920, 'maxHeight': 1080})

    def wait_until(t):
        while time.time() < t: page.wait_for_timeout(int(min(100, max(1, (t - time.time()) * 1000))))

    def box(loc):
        loc.scroll_into_view_if_needed(); return loc.bounding_box()

    def mv(loc, click=True, pause=250, dx=0.5, dy=0.5):
        bb = box(loc); x = bb['x'] + bb['width'] * dx; y = bb['y'] + bb['height'] * dy
        page.evaluate(f'__d.cur({x - 6},{y - 4})'); page.wait_for_timeout(950)
        if click:
            page.evaluate(f'__d.ripple({x},{y})'); page.wait_for_timeout(120); loc.click()
        page.wait_for_timeout(pause)

    def cap(t): page.evaluate(f'__d.caption({json.dumps(t)})')
    def top(): page.evaluate('document.scrollingElement.scrollTop=0')
    def scroll_to(y, ms=1200): page.evaluate(f'__d.scrollTo({y},{ms})')
    def boot(): page.evaluate('__d.boot()')
    def fresh():
        page.goto(URL); page.wait_for_timeout(1700); boot()
    def nav(name, **kw): mv(page.get_by_role('button', name=name, exact=True).first, **kw); top()
    def sidebar_songs():
        back = page.locator('#view-practica button:visible').filter(has_text='Songs')
        if back.count(): back.first.click()
        else: page.get_by_role('button', name='Songs', exact=True).first.click()
    def open_song(title, query=None):
        page.get_by_role('button', name='Songs', exact=True).first.click(); page.wait_for_timeout(500)
        page.get_by_placeholder('Search by title or artist').fill(query or title); page.wait_for_timeout(400)
        page.locator('.song-row').filter(has_text=title).first.get_by_role('button', name='Practice').click(); page.wait_for_timeout(2600)
    def start_scene(sid):
        d = APPDIR / sid; d.mkdir(parents=True, exist_ok=True)
        cur['dir'] = d; t0 = time.time(); return t0
    def end_scene(sid, t0, dur):
        wait_until(t0 + dur); tl[sid] = {'start': t0, 'end': t0 + dur}; cur['dir'] = None

    def slide(sel, a, b, ms=1400):
        page.evaluate("""([sel,a,b,ms]) => { const el = document.querySelector(sel); const t0 = performance.now();
          const f = (n) => { const k = Math.min(1, (n - t0) / ms); const v = a + (b - a) * (k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); if (k < 1) requestAnimationFrame(f); else el.dispatchEvent(new Event('change', { bubbles: true })); };
          requestAnimationFrame(f); }""", [sel, a, b, ms])

    for sid in ALL:
        if sid not in only: continue
        D = TL.DUR[sid]

        # ---------------------------------------------------------------- Today
        if sid == 'meet':
            fresh(); page.wait_for_timeout(600)
            t0 = start_scene(sid)
            at = lambda t: wait_until(t0 + t)
            at(.3); cap('A free guitar coach that listens while you play')
            at(2.0); mv(page.locator('.today').get_by_text('THIS WEEK', exact=False).first, click=False)
            at(4.0); mv(page.locator('.today').get_by_text('TO REVIEW', exact=False).first, click=False)
            at(6.2); cap('Built around the songs you want to learn')
            scroll_to(420, 1800)
            at(10.2); scroll_to(0, 1200)
            at(11.6); cap('Warm up  →  change chords  →  review  →  play')
            for k, (t, name) in enumerate([(12.3, 'Warm-up'), (13.2, 'Changes in 60 s'), (14.1, 'Review'), (15.0, 'Your song')]):
                at(t); mv(page.locator('.today').get_by_text(name, exact=True).first, click=False, pause=0)
            end_scene(sid, t0, D)

        # ---------------------------------------------------------------- Songs
        elif sid == 'songs':
            fresh(); page.wait_for_timeout(300)
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.4); nav('Songs')
            at(2.6); cap('Every song is scored 1–10 from its chords')
            at(2.9); sort = page.locator('#view-biblioteca select').first; mv(sort, click=False, pause=0); sort.select_option(index=1)
            at(3.7); scroll_to(6000, 3200)
            at(6.2); scroll_to(0, 1000)
            at(7.3); cap('Bookmark your favorites')
            at(8.0); mv(page.locator('.fav-btn').nth(2), pause=100)
            at(9.1); mv(page.locator('.fav-btn').nth(5), pause=100)
            at(10.3); cap('Cifra Club, tabs, audio: add your own'); mv(page.get_by_text('Add songs', exact=True).first)
            at(12.3); cap('Too hard? One tap → an easier version')
            page.get_by_text('Add songs', exact=True).first.click(); page.wait_for_timeout(250)
            page.get_by_placeholder('Search by title or artist').fill('Hotel'); page.wait_for_timeout(300)
            mv(page.locator('.song-row').filter(has_text='Hotel California').first.get_by_role('button', name='Practice'))
            at(15.0); scroll_to(980, 1300)
            at(16.4); mv(page.locator('#view-practica select[aria-label="Chord sheet version"]'), click=False, pause=0)
            end_scene(sid, t0, D)

        # ---------------------------------------------------------------- Practice
        elif sid == 'practice':
            fresh(); open_song('Amazing Grace', 'Amazing'); page.evaluate('__d.cur(640,420)')
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.5); cap('The chords scroll across the stage')
            playbtn = page.locator('#view-practica button').filter(has_text='▶').first.element_handle()
            at(1.2); mv(page.locator('#view-practica button').filter(has_text='▶').first)
            at(3.4); cap('The lyrics run right under them: sing along if you like')
            at(7.0); cap('Slow it down to 25%, same pitch')
            speed = page.locator('#view-practica input[aria-label="Speed"]').first; mv(speed, click=False, pause=0)
            slide('#view-practica input[aria-label="Speed"]', 100, 45, 1800)
            at(10.6); cap('Shift the pitch, loop the bars that trip you up')
            playbtn.click()
            y = page.evaluate("document.querySelector('.pr-cifra-banner').getBoundingClientRect().top + scrollY - 24")
            mv(page.locator('#view-practica .pr-cifra-banner').first, click=False, pause=0); scroll_to(y, 1400)
            at(12.2); y = page.evaluate("document.querySelector('.pr-toolbar').getBoundingClientRect().top + scrollY - 40"); scroll_to(y, 1300)
            at(13.5); slide('#view-practica input[aria-label="Semitones"]', 0, 2, 900)
            at(14.8); cap('Chords and lyrics, in a sheet you can read')
            mv(page.get_by_text('Chord sheet (chords and lyrics)', exact=True)); page.wait_for_timeout(300)
            y = page.evaluate("document.querySelector('.pr-cifra-sheet').getBoundingClientRect().top + scrollY - 40"); scroll_to(y, 1200)
            at(17.0); cap('Four ways to practice'); scroll_to(0, 900)
            sel = page.locator('#view-practica select[aria-label="Practice mode"]')
            at(17.8); mv(sel, click=False, pause=0); sel.select_option(index=0)
            at(18.9); sel.select_option(index=2)
            at(20.0); sel.select_option(index=3)
            at(21.0); sel.select_option(index=1)
            end_scene(sid, t0, D)

        # ---------------------------------------------------------------- Wait mode (real guitar into the app): Wonderwall, every chord right
        elif sid in ('wait', 'wait2'):
            fresh()
            if sid == 'wait': open_song('Wonderwall'); page.evaluate(f"__trackLoad('{TRACKWW}')")
            else: open_song('505', '505'); page.evaluate(f"__trackLoad('{TRACK505}')")
            sel = page.locator('#view-practica select[aria-label="Practice mode"]'); sel.select_option(label='Wait for the note'); page.wait_for_timeout(500)
            page.locator('#view-practica select[aria-label="Strumming"]').select_option(index=1); page.wait_for_timeout(1300)
            page.evaluate('__d.cur(640,300)')
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            if sid == 'wait':
                at(.4); cap('Wait Mode: it shows a chord, then it listens')
                at(1.8); mv(page.locator('#view-practica button').filter(has_text='▶').first)
                at(WAIT_FEED_T)
                page.evaluate(f"__track('{TRACKWW}', {WW_POS})"); ts = time.time() - t0
                feeds['wait'] = {'scene': 'wait', 't': ts, 'pos': WW_POS, 'src': 'wonderwall'}
                at(WAIT_FEED_T + 1.0); cap('Right chord → it lights up and moves on')
                at(WAIT_FEED_T + 9.0); cap('The whole run, scored from real guitar audio')
            else:
                at(.4); cap('Play the wrong chord…')
                at(1.4); mv(page.locator('#view-practica button').filter(has_text='▶').first)
                at(WAIT2_FEED_T)
                page.evaluate(f"__track('{TRACK505}', {WRONG_POS})"); ts = time.time() - t0
                feeds['wait2'] = {'scene': 'wait2', 't': ts, 'pos': WRONG_POS, 'src': '505'}
                at(WAIT2_FEED_T + 1.0); cap('It tells you what it heard, and what to play')
                at(WAIT2_FEED_T + 4.6); cap('Play it right → it recognizes it')
            end_scene(sid, t0, D)
            page.evaluate('__trackStop()')

        # ---------------------------------------------------------------- Warm-up + trainers
        elif sid == 'warm':
            fresh(); page.wait_for_timeout(300)
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.4); nav('Warm-up')
            at(1.4); cap('Warm-ups: scales, arpeggios, chord changes')
            types = page.locator('#view-calentamiento select').first
            at(2.4); mv(types, click=False, pause=0); types.select_option(index=1)
            at(3.6); types.select_option(index=2)
            at(4.8); mv(page.get_by_role('button', name='Quick routine (5 min)'), click=False, pause=0)
            at(6.2); nav('Trainers'); cap('Train one skill at a time')
            at(8.0); mv(page.get_by_role('button', name='Tap tempo'), click=False, pause=0)
            at(9.4); mv(page.get_by_role('tab', name='Chord changes (60 s)', exact=True))
            at(11.0); mv(page.get_by_role('tab', name='Notes on strings 6 and 5', exact=True))
            at(12.6); mv(page.get_by_role('tab', name='Timing', exact=True))
            end_scene(sid, t0, D)

        # ---------------------------------------------------------------- Microphone & calibration
        elif sid == 'mic':
            fresh(); page.wait_for_timeout(300); page.evaluate("__trackLoad('/__track/505.wav')")
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.3); mv(page.get_by_role('button', name='Turn on microphone'))
            at(1.4); nav('Microphone & calibration'); cap('Does it hear your guitar?')
            at(MIC_FEED_T)   # after the app has measured the room noise
            page.evaluate(f"__track('{TRACK505}', {MIC_POS})"); ts = time.time() - t0
            feeds['mic'] = {'scene': 'mic', 't': ts, 'pos': MIC_POS, 'src': '505'}
            at(3.2); mv(page.get_by_role('tab', name='Chord test', exact=True)); cap('Strum a chord, it checks it')
            # pick Em as the target (the recording strums Em next): Next is disabled while waiting, so do it in one synchronous DOM loop
            page.evaluate("""(()=>{const vis=e=>e.offsetParent!==null;
              for(let i=0;i<60;i++){const n=[...document.querySelectorAll('.target-note')].find(vis); if(n&&n.textContent.trim()==='Em') return true;
                const b=[...document.querySelectorAll('button')].filter(vis).find(x=>x.textContent.trim()==='Next'); if(!b) return false; b.disabled=false; b.click();} return false})()""")
            at(8.2); mv(page.get_by_role('tab', name='Calibration', exact=True)); cap('Measure your latency')
            end_scene(sid, t0, D)
            page.evaluate('__trackStop()')

        # ---------------------------------------------------------------- Progress
        elif sid == 'progress':
            fresh(); page.wait_for_timeout(300)
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.4); nav('Progress'); cap('What to review today')
            at(3.0); mv(page.get_by_role('button', name='Practice').first, click=False, pause=0)
            at(4.6); cap('Your attempts, week by week')
            y = page.evaluate("(()=>{const n=[...document.querySelectorAll('#view-progreso h3')].find(n=>/Summary/.test(n.textContent)); return n? n.getBoundingClientRect().top+scrollY-90 : 560})()")
            scroll_to(y, 1500)
            at(6.8); cap('Your score for each song, over time')
            y = page.evaluate("(()=>{const n=[...document.querySelectorAll('#view-progreso .progress-song')][0]; return n? n.getBoundingClientRect().top+scrollY-120 : 1000})()")
            scroll_to(y, 1600)
            at(9.4); cap('A heat map of the bars where you stumble')
            mv(page.locator('.progress-heat').first, click=False, pause=0)
            at(11.8); cap('One tap to practice exactly those bars')
            mv(page.locator('.progress-worst button').first, click=False, pause=0)
            end_scene(sid, t0, D)

        # ---------------------------------------------------------------- Settings (+ English / Spanish)
        elif sid == 'settings':
            fresh(); page.wait_for_timeout(300)
            t0 = start_scene(sid); at = lambda t: wait_until(t0 + t)
            at(.3); nav('Settings'); cap('Your microphone, hum filter and detection')
            at(2.2); scroll_to(330, 2400)
            at(5.0); scroll_to(760, 2000)
            at(7.3); cap('English or Spanish, one click'); scroll_to(0, 900)
            at(8.4); d = cur['dir']; mv(page.get_by_role('button', name='Español'), click=False, pause=0)
            cur['dir'] = None
            page.get_by_role('button', name='Español').click(); page.wait_for_selector('#view-hoy', state='visible'); page.wait_for_timeout(700); boot(); cap('')
            cur['dir'] = d
            at(10.9); mv(page.get_by_role('button', name='Ajustes', exact=True).first)
            end_scene(sid, t0, D)
            page.evaluate("localStorage.setItem('tabbithop.lang','en')")

    try: cdp.send('Page.stopScreencast')
    except Exception: pass
    ctx.close()

keep = [f for f in prev['frames'] if f['scene'] not in only]
TLF.write_text(json.dumps({'frames': keep + [{'scene': s, 'file': f'{s}/{n:05d}.jpg', 't': t} for s, n, t in frames], 'tl': tl, 'feeds': feeds}))
print(len(frames), 'frames', {k: round(v['end'] - v['start'], 1) for k, v in tl.items()})
