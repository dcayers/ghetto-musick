/* global AudioWorkletProcessor, registerProcessor, sampleRate */

/**
 * Plays a sample the way a record plays it: wherever the record is, that is
 * the part of the sound you hear, forwards or backwards, at whatever speed
 * the record is moving.
 *
 * The page posts { position, velocity }: the record's place in the sample, in
 * sample frames, and how fast it is moving, in frames per frame (1 is normal
 * speed). Between posts the target carries on at that velocity, and the read
 * head follows it with a few milliseconds of smoothing so that stepped
 * updates do not turn into clicks.
 */
class ScratchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sample = null;
    this.head = 0;
    this.target = 0;
    this.velocity = 0;
    this.gain = 0;
    this.targetGain = 0;
    this.lastIn = 0;
    this.lastOut = 0;
    this.follow = 1 - Math.exp(-1 / (0.004 * sampleRate));
    this.port.onmessage = ({ data }) => {
      if (data.sample) this.sample = data.sample;
      if (data.position !== undefined) this.target = data.position;
      if (data.velocity !== undefined) this.velocity = data.velocity;
      if (data.gain !== undefined) this.targetGain = data.gain;
    };
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    const out = channels[0];
    const s = this.sample;
    if (!s) return true;
    for (let i = 0; i < out.length; i++) {
      this.target += this.velocity;
      this.head += (this.target - this.head) * this.follow;
      const p = this.head;
      let x = 0;
      if (p >= 0 && p < s.length - 1) {
        const i0 = Math.floor(p);
        x = s[i0] + (s[i0 + 1] - s[i0]) * (p - i0);
      }
      // A record held still would otherwise output a constant, which is a thump when it changes.
      const y = x - this.lastIn + 0.995 * this.lastOut;
      this.lastIn = x;
      this.lastOut = y;
      this.gain += (this.targetGain - this.gain) * 0.002;
      out[i] = y * this.gain * 0.6; // headroom: a quick reversal can briefly overshoot the sample's own peak
    }
    for (let c = 1; c < channels.length; c++) channels[c].set(out);
    return true;
  }
}

registerProcessor("scratch", ScratchProcessor);
