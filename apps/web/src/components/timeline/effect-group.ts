import type { SetEffect } from "../../lib/set-effects-api.js";
import { newSpan, songSeconds, type EffectSong } from "../../lib/set-effects-layout.js";
import { EFFECT_LABEL, spanText } from "../../lib/set-effects.js";
import { clockTenths } from "../../lib/set-effect-text.js";
import { beatsOf } from "../../lib/song-grid.js";
import {
  copiesOf,
  duplicated,
  effectCount,
  laidSentence,
  membersOf,
  movedToSong,
  nudgedBy,
  groupRoom,
  pasted,
  songsAt,
  type LaidCopies,
} from "../../lib/timeline-group.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects, type AddVerb, type NewEffect } from "../../state/set-effects.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";
import { KEY_REST_MS } from "./use-say.js";

/** "Echo", or "3 effects": what an edit is said to have been done to. */
const named = (effects: readonly SetEffect[]): string =>
  effects.length === 1 ? EFFECT_LABEL[effects[0]!.kind] : effectCount(effects.length);

/** The one song these are all on, or null. */
function onlySong(
  effects: readonly SetEffect[],
  songs: readonly EffectSong[],
): EffectSong | null {
  const itemIds = new Set(effects.map(({ setItemId }) => setItemId));
  return itemIds.size === 1 ? (songs.find(({ itemId }) => itemIds.has(itemId)) ?? null) : null;
}

/**
 * What is done to several effects at once, and copying them, which is the same
 * for one: each is one edit, one step back and one thing said.
 *
 * For the timeline and for the inspector, which is there without it. Neither
 * the focus nor the scroll is touched here. What a call returns is what there
 * is to show afterwards.
 */
export function groupEditing({
  songs,
  say,
  plannedNote,
}: {
  /** In playing order. */
  readonly songs: readonly EffectSong[];
  readonly say: (message: string, afterMs?: number) => void;
  /** " Planned only: …." for a song where an effect is not heard, or nothing. */
  readonly plannedNote: (itemId: string) => string;
}) {
  /** Adds copies as one edit and selects them. The first of them, or null for none. */
  function lay<T extends Pick<SetEffect, "kind" | "params">>(
    copies: LaidCopies<T>,
    verb: AddVerb,
    sentence: string,
  ): string | null {
    const { createAll, selectEffects } = useSetEffects.getState();
    const ids = createAll(
      copies.laid.map(
        ({ of: { kind, params }, song, span }) =>
          ({ kind, params, setItemId: song.itemId, ...span }) as NewEffect,
      ),
      verb,
    );
    // None is a refusal, which the store has explained.
    const [first] = ids;
    if (first === undefined) return null;
    selectEffects(ids, first);
    const notes = new Set(copies.laid.map(({ song }) => plannedNote(song.itemId)));
    say(`${sentence}${[...notes].join("")}`);
    return first;
  }

  /** Keeps a copy of these to paste. False when there are none. */
  function keep(effects: readonly SetEffect[]): boolean {
    const copies = copiesOf(membersOf(effects, songs));
    if (copies.length > 0) useTimelineEditor.getState().setCopied(copies);
    return copies.length > 0;
  }

  function remove(effects: readonly SetEffect[], verb: "Remove" | "Cut" = "Remove"): void {
    const song = onlySong(effects, songs);
    useSetEffects.getState().removeAll(
      effects.map(({ id }) => id),
      verb,
    );
    const done = verb === "Cut" ? "cut" : "removed";
    say(`${named(effects)} ${done}${song === null ? "" : ` from ${song.title}`}.`);
  }

  return {
    remove,

    /** False when there was nothing to copy. */
    copy: (effects: readonly SetEffect[]): boolean => {
      if (!keep(effects)) return false;
      say(`${named(effects)} copied.`);
      return true;
    },

    cut: (effects: readonly SetEffect[]): boolean => {
      if (!keep(effects)) return false;
      remove(effects, "Cut");
      return true;
    },

    /**
     * Puts what was copied on a song: at the cursor when it is on it, and where
     * the song comes in when it is not. Exactly there where the cursor stands,
     * and on the beat nearest to one that is running along.
     */
    paste: (song: EffectSong): string | null => {
      const { copied } = useTimelineEditor.getState();
      const { status, audition, positionSeconds } = usePlayback.getState();
      const isAtCursor = songsAt([song], positionSeconds).length > 0;
      // While a mix is heard on its own the set's place stands still.
      const isRunning = status === "playing" && audition === null;
      const startSeconds = !isAtCursor
        ? song.inSeconds
        : isRunning
          ? newSpan(song, positionSeconds).startSeconds
          : Math.max(song.inSeconds, songSeconds(song, positionSeconds));
      const copies = pasted(copied, song, startSeconds);
      if (copies.laid.length === 0) {
        say(`Nothing was pasted. There is no room before ${song.title} goes out.`);
        return null;
      }
      const at = clockTenths(copies.laid[0]!.span.startSeconds);
      return lay(copies, "Paste", laidSentence("pasted", copies, ` on ${song.title} at ${at}`));
    },

    duplicate: (effects: readonly SetEffect[]): string | null => {
      const copies = duplicated(membersOf(effects, songs));
      if (copies.laid.length === 0) {
        say(`There is no room after the ${named(effects)} for a copy.`);
        return null;
      }
      return lay(copies, "Duplicate", laidSentence("duplicated", copies, ""));
    },

    /** One beat of the one the key was pressed on, for all of them. */
    nudge: (effects: readonly SetEffect[], held: SetEffect, direction: -1 | 1): void => {
      const members = membersOf(effects, songs);
      const own = members.find(({ effect }) => effect.id === held.id);
      if (own === undefined) return;
      const by = nudgedBy(own, direction, members);
      if (by === 0) {
        const room = groupRoom(members);
        const stop = (direction === 1 ? room.stopsOn : room.stopsBack) ?? own;
        const word = EFFECT_LABEL[stop.effect.kind];
        const where = `where ${stop.song.title} ${direction === 1 ? "goes out" : "comes in"}`;
        say(`${named(effects)} cannot go further: ${word} is ${where}.`, KEY_REST_MS);
        return;
      }
      useSetEffects.getState().updateAll(
        members.map(({ effect }) => ({
          effectId: effect.id,
          patch: { startSeconds: shifted(effect, by) },
        })),
      );
      const now = { ...held, startSeconds: shifted(held, by) };
      say(movedSentence(effects, now, own.song), KEY_REST_MS);
    },

    /**
     * All of them to one song. Any that is on it already stays as it is, and
     * is no part of how far the others go: its place is by another clock.
     */
    moveToSong: (effects: readonly SetEffect[], song: EffectSong): void => {
      const members = membersOf(effects, songs).filter(
        (member) => member.song.itemId !== song.itemId,
      );
      if (members.length === 0) return;
      const spans = movedToSong(members, song);
      useSetEffects.getState().updateAll(
        members.map(({ effect }, index) => ({
          effectId: effect.id,
          patch: { setItemId: song.itemId, ...spans[index]! },
        })),
      );
      const moved = members.map(({ effect }) => effect);
      say(`${named(moved)} moved to ${song.title}.${plannedNote(song.itemId)}`);
    },
  };
}

export type GroupEditing = ReturnType<typeof groupEditing>;

/** Where an effect starts once it has gone this far. Both are to the millisecond. */
export const shifted = ({ startSeconds }: SetEffect, bySeconds: number): number =>
  Math.round((startSeconds + bySeconds) * 1000) / 1000;

/** "3 effects moved. Echo on Opus is at 1:00, 8 bars.": where the one in hand is says it for all. */
export const movedSentence = (
  effects: readonly SetEffect[],
  held: SetEffect,
  song: EffectSong,
): string =>
  `${effectCount(effects.length)} moved. ${EFFECT_LABEL[held.kind]} on ${song.title}: ${spanText(held, beatsOf(song))}.`;

/** "3 effects selected.": what is said each time that changes, but for a press on one. */
export const selectedSentence = (count: number): string =>
  count === 0 ? "No effects selected." : `${effectCount(count)} selected.`;
