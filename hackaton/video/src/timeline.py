"""Scene order and lengths. Scene length = narration + lead/tail (voice_durations.json from tts.py). Shared by every build step."""
import json
from pathlib import Path
H = Path(__file__).parent; B = H.parent / 'build'
XF = 0.4   # cross-fade between scenes
LEAD = 0.7  # narration starts this long after a scene starts
_vd = json.loads((B / 'voice_durations.json').read_text()) if (B / 'voice_durations.json').exists() else {}

# moves scene: the Under the Bridge recording plays from its start at this scene time, so its real hammer-ons (7.6, 14.6 and
# 21.6 s into the recording) sound exactly when the scene marks them (mix.py and mg.html use the same offset).
MOVES_BED_AT = 0.3
MOVES_SRC0 = 8.41   # second of the recording heard at that moment: its hammer-on at 21.61 s lands at scene time 13.5

# phone scene: Wonderwall starts feeding the phone's microphone (and is heard) at this scene time
PHONE_FEED_AT = 3.9

VOICE_AT = {'logo': 1.75}   # the voice says "Tabbit Hop" as the letters pop in

def scene_len(voice_id, minimum=0.0, tail=0.85):
    return max(minimum, round(_vd.get(voice_id, 10) + LEAD + tail, 1))

ORDER = [  # (scene, seconds, narration id)
    ('logo', 7.0, 'n_logo'),
    ('problem', scene_len('n_problem'), 'n_problem'),
    ('meet', scene_len('n_meet'), 'n_meet'),
    ('songs', scene_len('n_songs'), 'n_songs'),
    ('practice', scene_len('n_practice'), 'n_practice'),
    ('wait', scene_len('n_wait', 15.0), 'n_wait'),
    ('moves', scene_len('n_moves', 15.8), 'n_moves'),
    ('warm', scene_len('n_warm'), 'n_warm'),
    ('tech', scene_len('n_tech'), 'n_tech'),
    ('mic', scene_len('n_mic', 9.8), 'n_mic'),
    ('progress', scene_len('n_progress', 14.0), 'n_progress'),
    ('settings', scene_len('n_settings', 8.0), 'n_settings'),
    ('phone', scene_len('n_phone', 14.0), 'n_phone'),
    ('why', scene_len('n_why'), 'n_why'),
    ('outro', 12.0, 'n_outro'),
]
DUR = {n: d for n, d, _ in ORDER}
START = {}
_t = 0.0
for _i, (_n, _d, _v) in enumerate(ORDER):
    START[_n] = _t
    _t += _d - (XF if _i < len(ORDER) - 1 else 0)
TOTAL = _t
