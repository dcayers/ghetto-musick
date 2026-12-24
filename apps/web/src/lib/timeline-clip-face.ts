/**
 * What a clip on the timeline shows, by its own width.
 *
 * A set of twenty songs has clips 40 pixels wide and a set of four has clips
 * of 300, in the same window, so none of this can be read off the window's
 * size. The title has first call on the room. The buttons come after it, and
 * only where they leave it readable: everything they do is in the clip's menu
 * too, which every clip has whatever its width.
 */

/**
 * From this width the title is beside the number, with the artist under it and
 * the clip's menu after them. Before, it has more room on a line of its own.
 */
export const HEADER_CLIP = 160;
/** From this, there is room beside a readable title for the other two buttons. */
export const BUTTONS_CLIP = 208;
/** From this, the menu's button fits after the number, over the title's line. */
export const MENU_CLIP = 90;
/** From this, a line across holds enough of a title to be worth the waveform under it. */
export const ACROSS_CLIP = 72;
/**
 * From this, the title goes over three lines where the waveform would be.
 * Narrower, those lines break inside its words, and it is written down the clip
 * instead, as it is on the spine of a record.
 */
export const WRAPPED_CLIP = 52;
/** From this a spine has a second line, for the tempo and the key. */
export const READINGS_CLIP = 34;
/** Narrower than this there is no line of text to be had: a number, or nothing. */
export const SPINE_CLIP = 22;

/** What the bottom row has room for past the tempo and the key. */
export const ENERGY_CLIP = 128;
export const LENGTH_CLIP = 164;
/** Room for how much of the song that is, as well. */
export const WHOLE_LENGTH_CLIP = 220;

export interface ClipFace {
  /**
   * How the title is written: beside the number, on a line of its own, over
   * several, down the clip, or not at all.
   */
  readonly title: "header" | "line" | "wrapped" | "spine" | "none";
  /** The tempo and the key. */
  readonly hasReadings: boolean;
  /** The one button for the clip's menu. */
  readonly hasMenu: boolean;
  /** The two that are only a quicker way to what the menu has: add an effect, and remove. */
  readonly hasButtons: boolean;
}

export function clipFace(width: number): ClipFace {
  const title =
    width >= HEADER_CLIP
      ? "header"
      : width >= ACROSS_CLIP
        ? "line"
        : width >= WRAPPED_CLIP
          ? "wrapped"
          : width >= SPINE_CLIP
            ? "spine"
            : "none";
  return {
    title,
    hasReadings: width >= READINGS_CLIP,
    hasMenu: width >= MENU_CLIP,
    hasButtons: width >= BUTTONS_CLIP,
  };
}

/* --------------------------------------------------------------- grips -- */

/** An edge's grip, and the thinner one of a clip with little to spare. */
export const GRIP_WIDTH = 8;
const THIN_GRIP_WIDTH = 6;
/** What two grips have to leave between them: somewhere to press and to drag. */
const LEAST_BETWEEN = 16;
/** A strip thinner than this is not something to take hold of. */
const LEAST_GRIP = 4;

export interface Grip {
  /** From the clip's left edge. */
  readonly x: number;
  readonly width: number;
}

/** Free pixels on a lane either side of a clip, up to what is next on it. */
export interface Room {
  readonly before: number;
  readonly after: number;
}

/** An edge's two grips. One there is no room for is left out. */
export interface Grips {
  readonly start: Grip | null;
  readonly end: Grip | null;
}

/**
 * Grips beside something too narrow to hold them, in what is free there.
 *
 * What is next to it keeps all of its own width to be pressed on. Where there
 * is no room for a grip, zooming in or the keys will do what it does.
 */
export function gripsBeside(width: number, { before, after }: Room): Grips {
  const start = Math.min(GRIP_WIDTH, Math.floor(before));
  const end = Math.min(GRIP_WIDTH, Math.floor(after));
  return {
    start: start >= LEAST_GRIP ? { x: -start, width: start } : null,
    end: end >= LEAST_GRIP ? { x: width, width: end } : null,
  };
}

/**
 * Where a clip's two grips go: just inside its edges, or beside it where they
 * would leave nothing between them to press.
 */
export function clipGrips(width: number, room: Room): Grips & { readonly isBeside: boolean } {
  const inside = width >= ACROSS_CLIP ? GRIP_WIDTH : THIN_GRIP_WIDTH;
  if (width < inside * 2 + LEAST_BETWEEN) return { ...gripsBeside(width, room), isBeside: true };
  return {
    start: { x: 0, width: inside },
    end: { x: width - inside, width: inside },
    isBeside: false,
  };
}

/**
 * The free room either side of each of these, among the others on its lane.
 *
 * `lane` is anything that is the same for two boxes that could meet: a deck,
 * or a deck and a row of its effects.
 */
export function roomBeside(
  boxes: readonly { readonly x: number; readonly width: number; readonly lane: string }[],
): Room[] {
  return boxes.map((box, index) => {
    let before = Number.POSITIVE_INFINITY;
    let after = Number.POSITIVE_INFINITY;
    boxes.forEach((other, at) => {
      if (at === index || other.lane !== box.lane) return;
      // By which starts first, so that two that overlap leave each other nothing.
      const isEarlier = other.x < box.x || (other.x === box.x && at < index);
      if (isEarlier) before = Math.min(before, Math.max(0, box.x - other.x - other.width));
      else after = Math.min(after, Math.max(0, other.x - box.x - box.width));
    });
    return { before, after };
  });
}
