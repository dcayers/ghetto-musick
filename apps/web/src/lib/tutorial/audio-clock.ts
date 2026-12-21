/**
 * The two things every lesson's sound needs from the audio clock, whichever
 * engine is making the sound: where a moment of `performance.now()` falls on
 * it, and a click scheduled on it.
 */

/**
 * The audio-clock time of the sound leaving the speakers at a given moment
 * of `performance.now()`. Any delay the browser does not know about, such as
 * wireless speakers, shows up as playing late.
 */
export function heardTime(ctx: AudioContext, perfMs: number): number {
  const stamp = ctx.getOutputTimestamp();
  if (stamp.contextTime !== undefined && stamp.performanceTime !== undefined && stamp.performanceTime > 0) {
    return stamp.contextTime + (perfMs - stamp.performanceTime) / 1000;
  }
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
}

/** One metronome click at a time on the audio clock; the first beat of a bar is higher. */
export function scheduleClick(ctx: AudioContext, time: number, accent: boolean, level = 0.3): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1600 : 1100;
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.exponentialRampToValueAtTime(level, time + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + 0.06);
}
