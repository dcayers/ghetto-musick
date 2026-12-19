/**
 * The state of the Rane One, rebuilt from the MIDI it sends.
 *
 * Feed it every message and it keeps, for each control in rane-one-map.json:
 * whether a button is held, where a knob, slider or switch sits, how far a
 * platter has turned, and the lowest and highest value seen.
 *
 * No DOM and no MIDI in here, so a lesson can use it as well as the mapping
 * page: build it from the map, call handle() for each message, read controls.
 *
 * One limit to keep in mind: the unit only reports changes. Until a control
 * moves, `now` is null and its place is not known.
 */

const TWITCH = 2; // a 7-bit value has to move this far to count as a move
const TWITCH_14 = 64; // the same for a 14-bit value: half a coarse step
const TWITCH_TICKS = 5; // and for a platter, in ticks (half a degree)

export const TICKS_PER_TURN = 3600;

/** Raw MIDI bytes as the message shape handle() takes. Keys match the map's. */
export function messageOf(data) {
  const hi = data[0] & 0xf0;
  const channel = (data[0] & 0x0f) + 1;
  if (hi === 0x90 || hi === 0x80) return { type: "note", channel, number: data[1], value: hi === 0x90 ? data[2] : 0, key: `note ch${channel} n${data[1]}` };
  if (hi === 0xb0) return { type: "cc", channel, number: data[1], value: data[2], key: `cc ch${channel} cc${data[1]}` };
  if (hi === 0xe0) return { type: "pitchbend", channel, number: null, value: (data[2] << 7) | data[1], key: `pitchbend ch${channel}` };
  return { type: "other", channel: null, number: null, value: data[1] ?? 0, key: `status ${data[0]}` };
}

function category(kind) {
  if (kind.startsWith("pitch bend + cc")) return "platter";
  if (kind === "14-bit cc") return "slider14";
  if (kind === "7-bit cc") return "slider7";
  if (kind === "relative encoder") return "encoder";
  if (kind.startsWith("switch")) return "switch";
  return "button";
}

export const isSlider = (c) => c.cat === "slider7" || c.cat === "slider14";

/** A control that rests somewhere: a slider, a knob or a switch. */
export const hasPlace = (c) => isSlider(c) || c.cat === "switch";

/** A slider or knob has been to both ends. The fine byte need not land on 127 at the top. */
export const bothEnds = (c) => isSlider(c) && c.lo === 0 && c.hi !== null && c.hi >= (c.cat === "slider14" ? 127 * 128 : 127);

/**
 * Where a control sits, from 0 to 1 along its scale, or null when that is
 * not known. `remembered` is a place carried over from an earlier visit: the
 * control may have been moved since.
 */
export function place(c) {
  if (!hasPlace(c)) return null;
  const value = c.now ?? c.remembered;
  return value === null ? null : value / c.top;
}

function fresh(c) {
  Object.assign(c, { seen: false, held: false, lastAt: -Infinity, count: 0, now: null, remembered: null, lo: null, hi: null, ref: null, values: new Set() });
  Object.assign(c, { pos: 0, lastCc: null, coarse: null, fine: null, firstRole: null, lastRole: null });
}

/**
 * @param doc     rane-one-map.json, parsed
 * @param partOf  optional Map of control id to the part of the picture it is drawn on
 */
export function createDeckState(doc, partOf = new Map()) {
  const state = {
    controls: [],
    byId: new Map(),
    byKey: new Map(), // message -> the controls that send it (two, where a message is shared)
    byPart: new Map(),
    unknown: {}, // messages no control in the map sends
    last: null, // what was touched most recently
    changes: 0, // goes up with every message, for cheap "did anything happen"
  };

  for (const entry of doc.controls) {
    const cat = category(entry.kind);
    const top = cat === "slider14" ? 16383 : cat === "switch" && entry.kind.includes("3 positions") ? 2 : 127;
    const c = { id: entry.id, label: entry.label, part: partOf.get(entry.id) ?? null, cat, keys: entry.messages.map((m) => m.key), top };
    if (cat === "slider14") c.coarseNumber = entry.messages[0].number;
    if (entry.zeroAt) c.zeroAt = entry.zeroAt; // which end of its travel sends 0, where the map says
    fresh(c);
    state.controls.push(c);
    state.byId.set(c.id, c);
    for (const key of c.keys) {
      if (!state.byKey.has(key)) state.byKey.set(key, []);
      state.byKey.get(key).push(c);
    }
    if (c.part) {
      if (!state.byPart.has(c.part)) state.byPart.set(c.part, []);
      state.byPart.get(c.part).push(c);
    }
  }

  function touch(c, now) {
    c.seen = true;
    c.lastAt = now;
    state.last = c;
  }

  function range(c, value) {
    c.now = value;
    c.lo = c.lo === null ? value : Math.min(c.lo, value);
    c.hi = c.hi === null ? value : Math.max(c.hi, value);
  }

  /** True once the value has moved further than a resting control twitches. */
  function moved(c, value, least) {
    if (c.ref === null) {
      c.ref = value;
      return false;
    }
    if (Math.abs(value - c.ref) < least) return false;
    c.ref = value;
    return true;
  }

  function update(c, msg, now) {
    c.count++;
    const v = msg.value;
    if (c.cat === "button") {
      c.now = v;
      c.held = v > 0;
      if (c.held) touch(c, now);
    } else if (c.cat === "switch") {
      c.now = v;
      c.values.add(v);
      touch(c, now);
    } else if (c.cat === "encoder") {
      c.now = v;
      c.values.add(v);
      c.pos += v - 64; // 65 is one click one way, 63 one click the other
      touch(c, now);
    } else if (c.cat === "slider7") {
      range(c, v);
      if (moved(c, v, TWITCH)) touch(c, now);
    } else if (c.cat === "slider14") {
      // The value is whole once the second byte of a pair has arrived.
      const role = msg.number === c.coarseNumber ? "coarse" : "fine";
      c[role] = v;
      c.firstRole ??= role;
      const whole = role !== c.firstRole || c.lastRole === role;
      c.lastRole = role;
      if (!whole || c.coarse === null) return;
      const value = c.coarse * 128 + (c.fine ?? 0);
      range(c, value);
      if (moved(c, value, TWITCH_14)) touch(c, now);
    } else if (c.cat === "platter" && msg.type === "cc") {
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
  }

  /** Take one message. Returns the controls it belongs to, or null if the map has none. */
  state.handle = (msg, now) => {
    state.changes++;
    const owners = state.byKey.get(msg.key);
    if (!owners) {
      const u = (state.unknown[msg.key] ??= { key: msg.key, count: 0, last: 0, lo: msg.value, hi: msg.value });
      u.count++;
      u.last = msg.value;
      u.lo = Math.min(u.lo, msg.value);
      u.hi = Math.max(u.hi, msg.value);
      return null;
    }
    for (const c of owners) update(c, msg, now);
    return owners;
  };

  /** What is worth keeping between visits, as plain data. */
  state.snapshot = () => {
    const controls = {};
    for (const c of state.controls) {
      if (!c.count && c.remembered === null) continue;
      controls[c.id] = { seen: c.seen, count: c.count, lo: c.lo, hi: c.hi, values: [...c.values].sort((a, b) => a - b) };
      if (hasPlace(c)) controls[c.id].now = c.now ?? c.remembered;
    }
    return { savedAt: new Date().toISOString(), controls, unknown: state.unknown };
  };

  /** Start again, optionally from a snapshot. Saved places come back as `remembered`, not `now`. */
  state.restore = (saved = null) => {
    for (const c of state.controls) {
      fresh(c);
      const s = saved?.controls?.[c.id];
      if (!s) continue;
      Object.assign(c, { seen: s.seen, count: s.count, lo: s.lo, hi: s.hi, values: new Set(s.values), remembered: s.now ?? null });
    }
    state.unknown = saved?.unknown ?? {};
    state.last = null;
    state.changes++;
  };

  return state;
}
