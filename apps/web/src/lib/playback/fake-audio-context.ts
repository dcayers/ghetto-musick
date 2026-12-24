/**
 * A Web Audio context for tests, that remembers how its nodes were wired and
 * works out what each parameter would be at any time.
 *
 * Only what `audio-graph.ts` and `loop-player.ts` use, and it makes no sound: whether a filter
 * filters is the browser's business, and is checked in one
 * (`e2e/playback-effects.spec.ts`). What is held here is that the right node
 * is told the right thing at the right time.
 */

type Change = {
  readonly to: number;
  readonly at: number;
  /** Null for a value that is there at once, or at the end of a ramp. */
  readonly timeConstant: number | null;
  readonly isRamp?: true;
};

export class FakeParam {
  changes: Change[] = [];

  constructor(
    private readonly context: FakeAudioContext,
    private initial: number,
    readonly minValue = -Number.MAX_VALUE,
    readonly maxValue = Number.MAX_VALUE,
  ) {}

  get value(): number {
    return this.valueAt(this.context.currentTime);
  }
  set value(value: number) {
    this.initial = Math.min(this.maxValue, Math.max(this.minValue, value));
  }
  setValueAtTime(to: number, at: number): this {
    this.changes.push({ to, at, timeConstant: null });
    return this;
  }
  setTargetAtTime(to: number, at: number, timeConstant: number): this {
    this.changes.push({ to, at, timeConstant });
    return this;
  }

  linearRampToValueAtTime(to: number, at: number): this {
    this.changes.push({ to, at, timeConstant: null, isRamp: true });
    return this;
  }
  cancelScheduledValues(from: number): this {
    this.changes = this.changes.filter(({ at }) => at < from);
    return this;
  }

  /** The value the browser would have reached by a time. */
  valueAt(time: number): number {
    let value = this.initial;
    this.changes.forEach(({ to, at, timeConstant, isRamp }, index) => {
      const since = this.changes[index - 1]?.at ?? 0;
      if (isRamp === true && at > time) {
        if (since < time) value += ((to - value) * (time - since)) / (at - since);
        return;
      }
      if (at > time) return;
      const until = Math.min(time, this.changes[index + 1]?.at ?? time);
      value = timeConstant === null ? to : to + (value - to) * Math.exp(-(until - at) / timeConstant);
    });
    return value;
  }

  /** Where it was last told to go. */
  get target(): number {
    return this.changes[this.changes.length - 1]?.to ?? this.initial;
  }
}

export class FakeNode {
  readonly outputs = new Set<FakeNode>();
  /** Set by `createBiquadFilter`'s caller, and by the tests to tell nodes apart. */
  type = "";
  buffer: unknown = null;
  readonly gain: FakeParam;
  readonly frequency: FakeParam;
  readonly Q: FakeParam;
  readonly delayTime: FakeParam;
  readonly playbackRate: FakeParam;
  /** A buffer source's: when it starts, how far into its buffer, and when it was stopped. */
  started: { readonly at: number; readonly offset: number } | null = null;
  stoppedAt = Number.POSITIVE_INFINITY;

  constructor(
    readonly context: FakeAudioContext,
    readonly kind: "gain" | "biquad" | "delay" | "convolver" | "source" | "buffer" | "destination",
    longestDelay = 0,
  ) {
    this.gain = new FakeParam(context, kind === "gain" ? 1 : 0);
    this.frequency = new FakeParam(context, 350, 0, context.sampleRate / 2);
    this.Q = new FakeParam(context, 1);
    this.delayTime = new FakeParam(context, 0, 0, longestDelay);
    this.playbackRate = new FakeParam(context, 1);
    context.nodes.push(this);
  }

  connect(to: FakeNode): FakeNode {
    this.outputs.add(to);
    return to;
  }
  disconnect(from?: FakeNode): void {
    if (from === undefined) this.outputs.clear();
    else if (!this.outputs.delete(from)) throw new DOMException("not connected", "InvalidAccessError");
  }

  start(at = this.context.currentTime, offset = 0): void {
    this.started = { at: Math.max(at, this.context.currentTime), offset };
  }
  stop(at = this.context.currentTime): void {
    this.stoppedAt = Math.min(this.stoppedAt, at);
  }

  /** Every node sound leaving this one passes through. */
  downstream(seen = new Set<FakeNode>()): Set<FakeNode> {
    for (const next of this.outputs) {
      if (seen.has(next)) continue;
      seen.add(next);
      next.downstream(seen);
    }
    return seen;
  }
}

export class FakeAudioContext {
  readonly nodes: FakeNode[] = [];
  readonly sampleRate: number = 48_000;
  currentTime = 0;
  state: AudioContextState = "suspended";
  readonly calls: string[] = [];
  readonly destination = new FakeNode(this, "destination");
  /** What `resume` does. Replaced by a test to refuse, or never to answer. */
  onResume: () => Promise<void> = () => {
    this.state = "running";
    return Promise.resolve();
  };

  createGain(): FakeNode {
    return new FakeNode(this, "gain");
  }
  createBiquadFilter(): FakeNode {
    return new FakeNode(this, "biquad");
  }
  createDelay(longest: number): FakeNode {
    return new FakeNode(this, "delay", longest);
  }
  createConvolver(): FakeNode {
    return new FakeNode(this, "convolver");
  }
  createBufferSource(): FakeNode {
    return new FakeNode(this, "buffer");
  }
  createMediaElementSource(_element: unknown): FakeNode {
    return new FakeNode(this, "source");
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return {
      channels,
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      copyToChannel: (_from: unknown, _channel: number): void => undefined,
      getChannelData: () => new Float32Array(0),
    };
  }

  resume(): Promise<void> {
    this.calls.push("resume");
    return this.onResume();
  }
  suspend(): Promise<void> {
    this.calls.push("suspend");
    this.state = "suspended";
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.calls.push("close");
    this.state = "closed";
    return Promise.resolve();
  }

  /** The nodes a sound from `from` can reach that are of a kind. */
  reached(from: FakeNode, kind: FakeNode["kind"], type = ""): FakeNode[] {
    return [...from.downstream()].filter(
      (node) => node.kind === kind && (type === "" || node.type === type),
    );
  }

  /** As the browser's type, which this stands in for. */
  asContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

/** As much of an `<audio>` element as a deck touches. */
export class FakeAudioElement {
  static readonly made: FakeAudioElement[] = [];
  src = "";
  preload = "";
  currentTime = 0;
  volume = 1;
  playbackRate = 1;
  preservesPitch = true;
  paused = true;
  readyState = 4;
  seeking = false;
  ended = false;
  private readonly listeners = new Map<string, Array<() => void>>();

  constructor() {
    FakeAudioElement.made.push(this);
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  load(): void {
    // What the element itself does when it is given another file.
    this.playbackRate = 1;
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }
}
