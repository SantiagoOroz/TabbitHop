"""Narration with Microsoft Edge TTS -> build/<id>.mp3 and build/voice_durations.json. usage: python tts.py [voice]"""
import json, subprocess, sys
from pathlib import Path
H = Path(__file__).parent; B = H.parent / 'build'; B.mkdir(exist_ok=True)
voice = sys.argv[1] if len(sys.argv) > 1 else 'en-US-AndrewNeural'
only = sys.argv[2].split(',') if len(sys.argv) > 2 else None
dur = json.loads((B / 'voice_durations.json').read_text()) if only and (B / 'voice_durations.json').exists() else {}
for s in json.loads((H / 'script.json').read_text(encoding='utf-8')):
    if only and s['id'] not in only: continue
    out = B / f"{s['id']}.mp3"
    for attempt in range(5):
        r = subprocess.run(['edge-tts', '--voice', voice, '--rate=-3%', '--text', s['text'], '--write-media', str(out), '--write-subtitles', str(B / (s['id'] + '.vtt'))])
        if r.returncode == 0: break
        import time; time.sleep(2)
    else: sys.exit('TTS failed for ' + s['id'])
    d = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(out)], capture_output=True, text=True).stdout.strip()
    dur[s['id']] = float(d); print(s['id'], d)
(B / 'voice_durations.json').write_text(json.dumps(dur, indent=1))
