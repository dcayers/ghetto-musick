import type { ControlMap } from "./deck-profile.js";

/**
 * The state of a deck, rebuilt from the MIDI it sends.
 *
 * Feed it every message and it keeps, for each control in the profile's map:
 * whether a button is held, where a knob, slider or switch sits, and how far
 * a platter or an endless knob has turned.
 *
 * No DOM and no MIDI in here: build it from a control map, call `handle` for
 * each message, read `controls`.
 *
 * One limit to keep in mind: a deck only reports changes, and tutorial mode
 * never sends it anything, so it cannot ask. Until a control moves, `now` is
 * null and its place is not known.
 */

const TWITCH = 2; // a 7-bit value has to move this far to count as a move
const TWITCH_14 = 64; // the same for a 14-bit value: half a coarse step
const TWITCH_TICKS = 5; // and for a platter, in ticks

export type ControlCategory = "platter" | "slider14" | "slider7" | "encoder" | "switch" | "button";

export interface DeckMessage {
  readonly type: "note" | "cc" | "pitchbend" | "other";
  readonly channel: number | null;
  readonly number: number | null;
  readonly value: number;
  /** The map's name for the message: `cc ch16 cc8`. */
  readonly key: string;
}

/** Raw MIDI bytes as the message `handle` takes. Keys match the control map's. */
export function messageOf(data: ArrayLike<number>): DeckMessage {
  const status = data[0] ?? 0;
  const d1 = data[1] ?? 0;
  const d2 = data[2] ?? 0;
  const hi = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  if (hi === 0x90 || hi === 0x80) {
    return { type: "note", channel, number: d1, value: hi === 0x90 ? d2 : 0, key: `note ch${channel} n${d1}` };
  }
  if (hi === 0xb0) return { type: "cc", channel, number: d1, value: d2, key: `cc ch${channel} cc${d1}` };
  if (hi === 0xe0) {
    return { type: "pitchbend", channel, number: null, value: (d2 << 7) | d1, key: `pitchbend ch${channel}` };
  }
  return { type: "other", channel: null, number: null, value: d1, key: `status ${status}` };
}

function category(kind: string): ControlCategory {
  if (kind.startsWith("pitch bend + cc")) return "platter";
  if (kind === "14-bit cc") return "slider14";
  if (kind === "7-bit cc") return "slider7";
  if (kind === "relative encoder") return "encoder";
  if (kind.startsWith("switch")) return "switch";
  return "button";
}

/** One control as the deck last reported it. */
export interface ControlState {
  readonly id: string;
  readonly label: string;
  /** The picture part it is drawn on. */
  readonly part: string | null;
  readonly cat: ControlCategory;
  readonly keys: readonly string[];
  /** The top of its scale: 127, 16383, or 2 for a three-position switch. */
  readonly top: number;
  readonly zeroAt?: "top";
  /** Something arrived from it that was more than a resting twitch. */
  seen: boolean;
  /** A button that is down, or lit. */
  held: boolean;
  /** When it last moved or was pressed, on the clock `handle` is fed with. */
  lastAt: number;
  /** Its value now, or null until it has reported one in this visit. */
  now: number | null;
  /** Platter ticks or encoder clicks, summed. */
  pos: number;
}

interface Internal extends ControlState {
  coarseNumber: number | null;
  ref: number | null;
  lastCc: number | null;
  coarse: number | null;
  fine: number | null;
  firstRole: "coarse" | "fine" | null;
  lastRole: "coarse" | "fine" | null;
}

export const isSlider = (c: ControlState): boolean => c.cat === "slider7" || c.cat === "slider14";

/** A control that rests somewhere: a slider, a knob or a switch. */
export const hasPlace = (c: ControlState): boolean => isSlider(c) || c.cat === "switch";

/** Where a control sits, from 0 to 1 along its scale, or null when that is not known. */
export function place(c: ControlState): number | null {
  if (!hasPlace(c) || c.now === null) return null;
  return c.now / c.top;
}

export interface DeckState {
  readonly controls: readonly ControlState[];
  readonly byId: ReadonlyMap<string, ControlState>;
  /** The controls drawn on a part (two, where a knob both turns and presses). */
  readonly byPart: ReadonlyMap<string, readonly ControlState[]>;
  /** Take one message. Returns the controls it belongs to, or null if the map has none. */
  handle(message: DeckMessage, now: number): readonly ControlState[] | null;
}

export function createDeckState(map: ControlMap): DeckState {
  const controls: Internal[] = [];
  const byId = new Map<string, Internal>();
  const byKey = new Map<string, Internal[]>();
  const byPart = new Map<string, Internal[]>();

  for (const entry of map.controls) {
    const cat = category(entry.kind);
    const top = cat === "slider14" ? 16383 : cat === "switch" && entry.kind.includes("3 positions") ? 2 : 127;
    const control: Internal = {
      id: entry.id,
      label: entry.label,
      part: entry.part,
      cat,
      keys: entry.messages.map((m) => m.key),
      top,
      ...(entry.zeroAt ? { zeroAt: entry.zeroAt } : {}),
      seen: false,
      held: false,
      lastAt: -Infinity,
      now: null,
      pos: 0,
      coarseNumber: cat === "slider14" ? (entry.messages[0]?.number ?? null) : null,
      ref: null,
      lastCc: null,
      coarse: null,
      fine: null,
      firstRole: null,
      lastRole: null,
    };
    controls.push(control);
    byId.set(control.id, control);
    for (const key of control.keys) {
      const owners = byKey.get(key) ?? [];
      owners.push(control);
      byKey.set(key, owners);
    }
    if (control.part !== null) {
      const drawn = byPart.get(control.part) ?? [];
      drawn.push(control);
      byPart.set(control.part, drawn);
    }
  }

  const touch = (c: Internal, now: number) => {
    c.seen = true;
    c.lastAt = now;
  };

  /** True once the value has moved further than a resting control twitches. */
  const moved = (c: Internal, value: number, least: number): boolean => {
    if (c.ref === null) {
      c.ref = value;
      return false;
    }
    if (Math.abs(value - c.ref) < least) return false;
    c.ref = value;
    return true;
  };

  const update = (c: Internal, message: DeckMessage, now: number) => {
    const v = message.value;
    if (c.cat === "button") {
      c.now = v;
      c.held = v > 0;
      if (c.held) touch(c, now);
    } else if (c.cat === "switch") {
      c.now = v;
      touch(c, now);
    } else if (c.cat === "encoder") {
      c.now = v;
      c.pos += v - 64; // 65 is one click one way, 63 one click the other
      touch(c, now);
    } else if (c.cat === "slider7") {
      c.now = v;
      if (moved(c, v, TWITCH)) touch(c, now);
    } else if (c.cat === "slider14") {
      // The value is whole once the second byte of a pair has arrived.
      const role = message.number === c.coarseNumber ? "coarse" : "fine";
      c[role] = v;
      c.firstRole ??= role;
      const whole = role !== c.firstRole || c.lastRole === role;
      c.lastRole = role;
      if (!whole || c.coarse === null) return;
      const value = c.coarse * 128 + (c.fine ?? 0);
      c.now = value;
      if (moved(c, value, TWITCH_14)) touch(c, now);
    } else if (message.type === "cc") {
      // A platter: its control change is a tick counter that wraps at 128.
      if (c.lastCc !== null) {
        let d = v - c.lastCc;
        if (d > 63) d -= 128;
        if (d < -64) d += 128;
        c.pos += d;
      }
      c.lastCc = v;
      c.now = c.pos;
      if (moved(c, c.pos, TWITCH_TICKS)) touch(c, now);
    }
  };

  return {
    controls,
    byId,
    byPart,
    handle(message, now) {
      const owners = byKey.get(message.key);
      if (!owners) return null;
      for (const c of owners) update(c, message, now);
      return owners;
    },
  };
}
