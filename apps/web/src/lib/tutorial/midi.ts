/**
 * Listening to a deck over Web MIDI.
 *
 * Read-only towards the hardware, as a rule of the product and not a detail
 * of this file: tutorial mode watches what the hands do and never sends the
 * deck anything. So this module only ever touches the inputs it is given;
 * `midi.test.ts` fails if a way to send is ever written into it.
 *
 * The states are the ones a person can do something about: a browser with no
 * Web MIDI, permission not yet asked for, permission refused, nothing plugged
 * in, and listening.
 */
export type MidiStatus =
  /** This browser has no Web MIDI. */
  | { readonly state: "unsupported" }
  /** Finding out whether permission was already given. */
  | { readonly state: "checking" }
  /** Permission has not been asked for yet; `connect` will make the browser ask. */
  | { readonly state: "ready-to-ask" }
  /** The browser is asking, or opening the devices. */
  | { readonly state: "asking" }
  /** The browser said no. `reason` is its own name for why. */
  | { readonly state: "refused"; readonly reason: string }
  /** Allowed, and no MIDI device is plugged in. */
  | { readonly state: "no-device" }
  | {
      readonly state: "listening";
      readonly inputs: readonly string[];
      /** Whether one of them looks like the deck the lessons are drawn for. */
      readonly matchesProfile: boolean;
    };

/** Whether a take can be played, and what to say when it cannot. */
export interface TakeGate {
  /** True only while the page is listening to a MIDI device. */
  readonly open: boolean;
  /** Why it is shut, in a sentence that also says what to do. Null when open, and while still finding out. */
  readonly reason: string | null;
}

/**
 * Whether "Your turn" can be played right now.
 *
 * A take is scored from what the deck reports, so one played while nothing can
 * arrive is a count-in followed by "nothing came through", and that reads as
 * the DJ's mistake when it is the connection's. The lessons ask this before
 * the count-in and say why instead. The sentences are short because they sit
 * under the buttons; the connection banner at the top of the page has the
 * long form and the control that fixes it.
 *
 * `checking` lasts a moment as the page opens, so it shuts the gate without a
 * sentence: one that flashed past would only move the page about.
 */
export function takeGate(status: MidiStatus): TakeGate {
  switch (status.state) {
    case "listening":
      return { open: true, reason: null };
    case "checking":
      return { open: false, reason: null };
    case "unsupported":
      return {
        open: false,
        reason: "Your turn is off: this browser has no Web MIDI, so FlowGraph cannot hear your deck. Open this page in Chrome to play a take.",
      };
    case "ready-to-ask":
      return {
        open: false,
        reason: "Your turn is off until your deck is connected. Press Connect deck at the top of this page.",
      };
    case "asking":
      return {
        open: false,
        reason: "Your turn is off until you answer the browser's question about MIDI devices.",
      };
    case "refused":
      return {
        open: false,
        reason:
          "Your turn is off: the browser is not letting FlowGraph listen to your deck. Allow MIDI devices for this site in the browser's site settings, then press Ask again at the top of this page.",
      };
    case "no-device":
      return {
        open: false,
        reason: "Your turn is off: no deck is plugged in. Connect it and switch it on, and FlowGraph will pick it up.",
      };
  }
}

export interface MidiListener {
  readonly status: MidiStatus;
  subscribe(listener: () => void): () => void;
  /** Ask the browser for access. Call it from a press: the browser may show a prompt. */
  connect(): Promise<void>;
  dispose(): void;
}

export interface MidiListenerOptions {
  onMessage(data: Uint8Array, timeStamp: number): void;
  /** Lower-case fragments of the input name the deck profile expects. */
  inputNames: readonly string[];
}

export function createMidiListener({ onMessage, inputNames }: MidiListenerOptions): MidiListener {
  let status: MidiStatus = { state: "checking" };
  let access: MIDIAccess | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();
  const bound = new Set<MIDIInput>();

  const set = (next: MidiStatus) => {
    status = next;
    for (const listener of listeners) listener();
  };

  const onMidiMessage = (event: MIDIMessageEvent) => {
    if (event.data) onMessage(event.data, event.timeStamp);
  };

  /** Listen to every input that is plugged in now; called again whenever that changes. */
  const listen = () => {
    if (!access || disposed) return;
    const inputs = [...access.inputs.values()];
    for (const input of bound) {
      if (!inputs.includes(input)) {
        input.removeEventListener("midimessage", onMidiMessage);
        bound.delete(input);
      }
    }
    for (const input of inputs) {
      if (bound.has(input)) continue;
      input.addEventListener("midimessage", onMidiMessage);
      bound.add(input);
    }
    const names = inputs.map((input) => input.name ?? "an unnamed device");
    set(
      inputs.length === 0
        ? { state: "no-device" }
        : {
            state: "listening",
            inputs: names,
            matchesProfile: names.some((name) => inputNames.some((want) => name.toLowerCase().includes(want))),
          },
    );
  };

  const connect = async () => {
    if (disposed || status.state === "unsupported" || status.state === "asking" || access) return;
    set({ state: "asking" });
    try {
      const granted = await navigator.requestMIDIAccess({ sysex: false });
      if (disposed) return;
      access = granted;
      access.addEventListener("statechange", listen);
      listen();
    } catch (cause) {
      set({ state: "refused", reason: cause instanceof Error ? cause.name : String(cause) });
    }
  };

  if (typeof navigator === "undefined" || !("requestMIDIAccess" in navigator)) {
    status = { state: "unsupported" };
  } else {
    // Only connect by itself when permission is already given: asking on
    // arrival would put a browser prompt in front of someone who has not yet
    // seen what it is for.
    const query = navigator.permissions?.query({ name: "midi" as PermissionName });
    void (query ?? Promise.reject(new Error("no permissions API"))).then(
      (permission) => {
        if (disposed) return;
        if (permission.state === "granted") void connect();
        else if (permission.state === "denied") set({ state: "refused", reason: "NotAllowedError" });
        else set({ state: "ready-to-ask" });
      },
      () => {
        if (!disposed) set({ state: "ready-to-ask" });
      },
    );
  }

  return {
    get status() {
      return status;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect,
    dispose() {
      disposed = true;
      access?.removeEventListener("statechange", listen);
      for (const input of bound) input.removeEventListener("midimessage", onMidiMessage);
      bound.clear();
      listeners.clear();
    },
  };
}
