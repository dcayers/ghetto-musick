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

/**
 * What the mark of a song on Spotify takes from the bottom row, which the
 * energy and the length then need on top of their own widths.
 *
 * Measured: the tempo and the key are 58px at their widest ("128 11B"), and
 * the whole row with five dots and "10:05" is 136px, in a clip that keeps
 * 14px for its padding and border. The mark is 71px with its gap as
 * "Spotify", 119px as "Spotify · skipped", and 29px as the cloud in its tag.
 */
const SOURCE_WORD_ROOM = 60;
const SOURCE_SKIPPED_ROOM = 108;
const SOURCE_TAG_ROOM = 16;
/** From this the longer word fits after the tempo and the key. */
const SKIPPED_WORD_CLIP = 192;

/** How a clip marks that its song is on Spotify, and what that takes from its bottom row. */
export interface SourceMark {
  /**
   * In the bottom row: the cloud and the word, or the cloud in a tag where
   * the word has no room. `beside` is the cloud alone next to the clip's
   * number, on a clip too narrow to have that row to itself.
   */
  readonly form: "word" | "tag" | "beside";
  /**
   * How much wider the clip has to be for the energy and the length, which
   * give way to the mark: which songs Play needs Spotify for is asked of
   * every clip before Play is pressed, and both of those are in its tooltip.
   */
  readonly room: number;
}

/**
 * The mark on a clip this wide.
 *
 * The word wherever the title is beside the number, because the cloud alone
 * says "streamed" and the question is which service. Narrower than that the
 * bottom row is the tempo and the key and nothing else, so the cloud goes
 * with the number, which every face down to a spine has.
 */
export function sourceMark(width: number, isSkipped: boolean): SourceMark {
  if (width < HEADER_CLIP) return { form: "beside", room: 0 };
  if (!isSkipped) return { form: "word", room: SOURCE_WORD_ROOM };
  return width >= SKIPPED_WORD_CLIP
    ? { form: "word", room: SOURCE_SKIPPED_ROOM }
    : { form: "tag", room: SOURCE_TAG_ROOM };
}

/** What there is on a clip's bottom row beside the tempo and the key. */
export interface BottomRow {
  /** Null for a song that is not on Spotify. */
  readonly mark: SourceMark["form"] | null;
  readonly hasEnergy: boolean;
  readonly hasLength: boolean;
  /** How much of the song that is, as well, when it is trimmed. */
  readonly hasWholeLength: boolean;
}

/**
 * The bottom row of a clip this wide. `isSkipped` is what Play will do with a
 * song on Spotify, or null for any other.
 *
 * All that the row goes by is decided here, because the clip needs to know it
 * twice: to draw the row, and to tell in the middle of a zoom that it is
 * another one by now.
 */
export function bottomRow(width: number, isSkipped: boolean | null): BottomRow {
  const mark = isSkipped === null ? null : sourceMark(width, isSkipped);
  const taken = mark?.room ?? 0;
  return {
    mark: mark?.form ?? null,
    hasEnergy: width >= ENERGY_CLIP + taken,
    hasLength: width >= LENGTH_CLIP + taken,
    hasWholeLength: width >= WHOLE_LENGTH_CLIP + taken,
  };
}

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

/* ---------------------------------------------------------------- cues -- */

/**
 * From this width a clip marks its song's hot cues, as ticks on the waveform.
 * Under it there is no waveform, and eight ticks over a title are noise.
 */
export const CUE_TICKS_CLIP = ACROSS_CLIP;
/** From this the ticks have their pads' numbers, those with room for one. */
export const CUE_NUMBERS_CLIP = HEADER_CLIP;

/** Two ticks nearer than this are drawn and pressed as one. */
const APART = 5;
/** Room for a number after its tick: a digit in a box, and more for another. */
const NUMBER_WIDTH = 13;
const DIGIT_WIDTH = 6;

/** One mark on a clip: a cue, or several with nothing to see between them. */
export interface CueMark<C> {
  /** From the clip's left edge. */
  readonly x: number;
  /** From left to right, and by pad where they are in the same place. */
  readonly cues: readonly C[];
  /** The number on it: "2", or "3+" for several. Null where there is no room. */
  readonly number: string | null;
}

/**
 * The marks of a clip this wide, from the cues that are played on it. `x` is
 * where each is from the clip's left edge.
 */
export function cueMarks<C extends { readonly pad: number }>(
  cues: readonly { readonly cue: C; readonly x: number }[],
  width: number,
): CueMark<C>[] {
  if (width < CUE_TICKS_CLIP) return [];
  const groups: { x: number; cues: C[] }[] = [];
  for (const { cue, x } of [...cues].sort((a, b) => a.x - b.x || a.cue.pad - b.cue.pad)) {
    const last = groups.at(-1);
    if (last !== undefined && x - last.x < APART) last.cues.push(cue);
    else groups.push({ x, cues: [cue] });
  }
  return groups.map((group, at) => {
    const number = `${group.cues[0]!.pad}${group.cues.length > 1 ? "+" : ""}`;
    const room = (groups[at + 1]?.x ?? width) - group.x;
    const needs = NUMBER_WIDTH + (number.length - 1) * DIGIT_WIDTH;
    return { ...group, number: width >= CUE_NUMBERS_CLIP && room >= needs ? number : null };
  });
}

/* --------------------------------------------------------------- lines -- */

/**
 * The least there is from one bar line to the next behind a waveform. Closer
 * than this they are a texture, and hide the shape, so there is a line for only
 * some of the bars (`timeline-bar-lines.ts`).
 */
export const LEAST_BAR_PX = 14;
/**
 * The same for its beats, which have no lines at all until there is room for
 * every one of them: a line for every second beat would look like bars.
 *
 * A beat of 120 BPM is this wide at 28 px a second.
 */
export const LEAST_BEAT_PX = 14;
/** The scale from which a song at this tempo shows its beats. */
export const beatsShowFrom = (bpm: number): number => (LEAST_BEAT_PX * bpm) / 60;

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
