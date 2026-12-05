// Demo only: replaces the microphone with a "virtual microphone" fed by recorded guitar audio.
//   window.__track(url, startSec)  plays a recording (decoded from `url`) into the mic input, from startSec.
//   window.__trackStop()           stops it.
// The app then analyses it exactly as it would a real microphone signal.
(() => {
  let ctx = null;
  let dest = null;
  let src = null;
  const cache = new Map();
  function ensure() {
    if (!ctx) {
      ctx = new AudioContext();
      dest = ctx.createMediaStreamDestination();
    }
    return ctx;
  }
  navigator.mediaDevices.getUserMedia = async () => {
    await ensure().resume();
    return dest.stream;
  };
  navigator.mediaDevices.enumerateDevices = async () => [
    { deviceId: 'default', kind: 'audioinput', label: 'Guitar (demo input)', groupId: 'g', toJSON() { return this; } },
  ];
  window.__trackLoad = async (url) => {
    const c = ensure();
    if (!cache.has(url)) cache.set(url, await fetch(url).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b)));
    return cache.get(url).duration;
  };
  window.__track = async (url, startSec = 0, gain = 1) => {
    const c = ensure();
    await c.resume();
    await window.__trackLoad(url);
    window.__trackStop();
    src = c.createBufferSource();
    src.buffer = cache.get(url);
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(g).connect(dest);
    src.start(0, startSec);
    return performance.now();
  };
  window.__trackStop = () => {
    try { src?.stop(); } catch { /* not started */ }
    src = null;
  };
})();
