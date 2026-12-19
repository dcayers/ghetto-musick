/**
 * A synthesised "ahh" to scratch with, so the lesson needs no audio file and
 * touches nothing in the music library. It is a sung vowel built from
 * harmonics shaped by three formants, with a hard start: the start is the cue
 * point a scratch works around.
 */
export function makeAhh(sampleRate) {
  const seconds = 1.3;
  const length = Math.floor(seconds * sampleRate);
  const out = new Float32Array(length);
  const pitch = 150;
  const formants = [
    [730, 110, 1],
    [1090, 130, 0.55],
    [2440, 200, 0.3],
  ];
  const harmonics = [];
  for (let h = 1; h * pitch < 5200; h++) {
    const f = h * pitch;
    const shape = formants.reduce((sum, [centre, width, gain]) => sum + gain * Math.exp(-(((f - centre) / width) ** 2)), 0.03);
    harmonics.push([h, shape / Math.sqrt(h)]);
  }
  const attack = 0.004 * sampleRate;
  const release = 0.25 * sampleRate;
  let phase = 0;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    phase += (2 * Math.PI * pitch * (1 - 0.05 * t + 0.004 * Math.sin(2 * Math.PI * 5.5 * t))) / sampleRate;
    let x = 0;
    for (const [h, amp] of harmonics) x += amp * Math.sin(h * phase);
    const envelope = Math.min(1, i / attack) * Math.min(1, (length - i) / release);
    out[i] = x * envelope;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  for (let i = 0; i < length; i++) out[i] *= 0.8 / peak;
  return out;
}
