"""Seeds a demo profile with a plausible practice history for an invented player (NOT real data).
The story: a beginner-to-intermediate player, 5 weeks in, practising 4-5 days a week. Scores climb with the
usual noise (bad days, plateaus), the same chord changes keep tripping them up, speed goes up slowly.

usage: python seed_progress.py <profile_dir> [app_url]
Imports the songs by opening each one in Practice, then writes attempts, a few recordings and the chord-change
history straight into IndexedDB / localStorage (dates relative to now).
"""
import datetime, json, random, re, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

VID = Path(__file__).parent.parent
PROFILE = sys.argv[1]
URL = sys.argv[2] if len(sys.argv) > 2 else 'http://localhost:5173/'
random.seed(11)

# q = search text, title as listed, hard = 0-based bars that trip the player (base error rate), days = pool of
# "days ago" the song was practised on, n = number of full run-throughs, s0 -> s1 = score start -> end
SONGS = [
    dict(q='Riptide', title='Riptide', days=range(1, 35), hard={3: .55, 4: .45, 7: .35}, s0=52, s1=86, n=17),
    dict(q='Let It Be', title='Let It Be', days=range(8, 35), hard={3: .5, 6: .4}, s0=58, s1=88, n=10),
    dict(q='Wonderwall', title='Wonderwall', days=range(1, 20), hard={1: .5, 2: .4, 5: .3}, s0=45, s1=74, n=9),
    dict(q="Knockin' On Heaven's Door", title="Knockin' On Heaven's Door", days=range(1, 12), hard={2: .5, 5: .35}, s0=62, s1=83, n=6),
    dict(q='Hotel California', title='Hotel California', days=range(1, 6), hard={0: .6, 3: .6, 4: .5, 7: .45}, s0=38, s1=51, n=4),
]
READ_BARS = r"""() => { const t = document.querySelector('#view-practica').innerText; const m = /(\d+)\s*(?:bars|compases)/i.exec(t); return m ? Number(m[1]) : null; }"""


OFF_DAYS = {3, 6, 7, 11, 14, 15, 19, 22, 26, 27, 31}   # days without practice (life happens)


def day_ts(days_ago, hour):
    while days_ago in OFF_DAYS: days_ago += 1
    d = datetime.datetime.now() - datetime.timedelta(days=days_ago)
    d = d.replace(hour=hour, minute=random.randint(0, 59), second=random.randint(0, 59), microsecond=0)
    return int(d.timestamp() * 1000)


def noisy_curve(n, s0, s1):
    out = []
    for i in range(n):
        k = i / max(1, n - 1)
        base = s0 + (s1 - s0) * (1 - (1 - k) ** 1.6)          # fast start, slower later
        base += random.gauss(0, 4.2)                          # day-to-day noise
        if random.random() < .18: base -= random.uniform(5, 12)  # off day
        out.append(int(max(25, min(93, round(base)))))
    return out


SEED_JS = """
async ({attempts, chordHist}) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('aprender-guitarra'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (store) => new Promise(res => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); });
  const songs = await all('songs');
  const idOf = Object.fromEntries(songs.map(s => [s.title, s.id]));
  const tx = db.transaction(['attempts', 'recordings', 'songs'], 'readwrite');
  tx.objectStore('attempts').clear(); tx.objectStore('recordings').clear();
  for (const a of attempts) {
    const rec = Object.assign({}, a); rec.songId = a.title === null ? null : idOf[a.title]; delete rec.title; rec.recordingId = null;
    tx.objectStore('attempts').add(rec);
  }
  for (const s of songs) { s.addedAt = Date.now() - 40 * 864e5; tx.objectStore('songs').put(s); }
  for (const s of songs) { const mine = attempts.filter(a => a.title === s.title); if (mine.length) { s.lastPlayedAt = s.title === 'Riptide' ? Date.now() - 20 * 60000 : Math.max(...mine.map(a => a.date)); s.addedAt = Date.now() - 40 * 864e5; tx.objectStore('songs').put(s); } }
  await new Promise(r => tx.oncomplete = r);
  localStorage.setItem('ag.latencyMs', '46'); localStorage.setItem('ag.chordChanges', JSON.stringify({ history: chordHist }));
  return { songs: songs.length };
}"""

REC_JS = """
async () => {
  const ctx = new AudioContext();
  const buf = await fetch('/__track/riptide.wav').then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b));
  const sr = buf.sampleRate, n = Math.floor(sr * 6), off = Math.floor(sr * 9.3);
  const d = buf.getChannelData(0).slice(off, off + n);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 32767, true);
  const blob = new Blob([out.buffer], { type: 'audio/wav' });
  const db = await new Promise((res, rej) => { const r = indexedDB.open('aprender-guitarra'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (store) => new Promise(res => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); });
  const atts = (await all('attempts')).filter(a => a.songId !== null).sort((a, b) => b.date - a.date).slice(0, 6);
  const tx = db.transaction(['attempts', 'recordings'], 'readwrite');
  for (const a of atts) {
    const rid = await new Promise(res => { const q = tx.objectStore('recordings').add({ attemptId: a.id, date: a.date, blob, mimeType: 'audio/wav', songStartMs: 0, speed: a.speed }); q.onsuccess = () => res(q.result); });
    a.recordingId = rid; tx.objectStore('attempts').put(a);
  }
  await new Promise(r => tx.oncomplete = r);
  return atts.length;
}"""


def attempt(title, date, mode, frm, to, speed, total, rows, **score):
    nb = to - frm + 1
    base = dict(total=total, notesPct=min(100, total + 4), timingPct=None, cleanPct=max(20, total - random.randint(0, 9)), hits=nb * 4, misses=0,
                meanOffsetMs=None, early=0, late=0)
    base.update(score)
    return dict(title=title, date=date, mode=mode, fromBar=frm, toBar=to, speed=speed, score=base, bars=rows, recordingId=None)


def back_to_songs(page):
    back = page.locator('#view-practica button:visible').filter(has_text='Songs')
    if back.count(): back.first.click()
    else: page.get_by_role('button', name='Songs', exact=True).first.click()


with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(PROFILE, channel='chrome', headless=True, viewport={'width': 1280, 'height': 720})
    page = ctx.new_page()
    page.route('**/__track/riptide.wav', lambda r: r.fulfill(path=str(VID / 'build/audio/riptide.wav'), content_type='audio/wav'))
    page.goto(URL); page.wait_for_timeout(2000)
    bars = {}
    for s in SONGS:
        back_to_songs(page); page.wait_for_timeout(500)
        page.get_by_placeholder('Search by title or artist').fill(s['q']); page.wait_for_timeout(400)
        page.locator('.song-row').filter(has_text=s['title']).first.get_by_role('button', name='Practice').click(); page.wait_for_timeout(2500)
        bars[s['title']] = page.evaluate(READ_BARS) or 8
        print(s['title'], 'bars', bars[s['title']])
    back_to_songs(page); page.wait_for_timeout(500)
    page.get_by_role('button', name='Today', exact=True).first.click(); page.wait_for_timeout(600)

    attempts = []
    for s in SONGS:
        nb = bars[s['title']]
        scores = noisy_curve(s['n'], s['s0'], s['s1'])
        days = sorted(random.sample(list(s['days']), min(len(s['days']), s['n'])), reverse=True)
        while len(days) < s['n']: days.append(days[-1])
        for i, (sc, d) in enumerate(zip(scores, days)):
            k = i / max(1, s['n'] - 1)
            hot = {b: max(.04, r * (1 - .55 * k) + random.gauss(0, .06)) for b, r in s['hard'].items() if b < nb}
            rows = []
            for b in range(nb):
                rate = max(0, min(.9, hot.get(b, .05 * (1 - .4 * k))))
                miss = sum(random.random() < rate for _ in range(4)); off = sum(random.random() < rate * .7 for _ in range(4))
                rows.append(dict(bar=b, events=4, misses=miss, offBeat=min(4, off)))
            mode = random.choices(['wait', 'play', 'speed'], [.45, .4, .15])[0]
            speed = [.6, .7, .75, .8, .9, 1.0][min(5, int(k * 5.4 + random.random() * .8))]
            misses = sum(r['misses'] for r in rows); tot = nb * 4; late = sum(r['offBeat'] for r in rows) // 2
            attempts.append(attempt(s['title'], day_ts(d, random.choice([18, 19, 20, 21, 22])), mode, 0, nb - 1, speed, sc, rows,
                notesPct=min(100, round((tot - misses) / tot * 100)), timingPct=None if mode == 'wait' else max(30, sc - random.randint(2, 12)),
                hits=tot - misses, misses=misses, meanOffsetMs=None if mode == 'wait' else round(random.gauss(18, 14)), early=late // 2, late=late))
    # short drills on the problem bars; two passed 85 a couple of days ago, so they are due for review today
    for title, frm, to, dago, sc in [('Riptide', 3, 4, 2, 88), ('Let It Be', 3, 3, 3, 90), ('Wonderwall', 1, 2, 2, 62)]:
        rows = [dict(bar=b, events=4, misses=0 if sc > 85 else random.randint(1, 2), offBeat=random.randint(0, 1)) for b in range(frm, to + 1)]
        attempts.append(attempt(title, day_ts(dago, 19), 'wait', frm, to, .8, sc, rows, misses=0 if sc > 85 else 2))
    # warm-ups on most days, slowly better
    for d in range(1, 34):
        if random.random() < .35: continue
        sc = int(round(min(96, 68 + (34 - d) * .45 + random.gauss(0, 5))))
        attempts.append(attempt(None, day_ts(d, 17), 'warmup', 0, 7, 1, sc, [], hits=40, misses=round((100 - sc) * .4), timingPct=max(30, sc - 6),
                                meanOffsetMs=round(random.gauss(10, 12)), early=2, late=3))
    # today: the warm-up is already done, so Hop stands further along the route
    attempts.append(attempt(None, int(time.time() * 1000) - 3 * 3600 * 1000, 'warmup', 0, 7, 1, 81, [], hits=40, misses=6, timingPct=76, meanOffsetMs=12, early=2, late=3))
    chord_hist = []
    for d in (0, 1, 2, 4, 5, 7, 9, 12, 15, 19, 22, 26):
        dt = datetime.datetime.now() - datetime.timedelta(days=d, hours=0 if d else 2)
        chord_hist.append(dict(date=dt.isoformat(), pair=random.choice(['Am-C', 'G-D', 'C-G', 'Em-D', 'Am-Em']), count=int(round(14 + (26 - d) * .35 + random.gauss(0, 3)))))
    chord_hist.sort(key=lambda h: h['date'])
    print(page.evaluate(SEED_JS, dict(attempts=attempts, chordHist=chord_hist)), 'attempts', len(attempts))
    print('recordings', page.evaluate(REC_JS))
    page.reload(); page.wait_for_timeout(1500)
    page.get_by_role('button', name='Progress', exact=True).first.click(); page.wait_for_timeout(1500)
    page.screenshot(path=str(VID / 'build' / 'seed_progress.png'), full_page=False)
    page.get_by_role('button', name='Today', exact=True).first.click(); page.wait_for_timeout(1200)
    page.screenshot(path=str(VID / 'build' / 'seed_today.png'))
    ctx.close()
