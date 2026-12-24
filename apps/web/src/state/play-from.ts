/**
 * Playing the set from what is selected.
 *
 * Apart from `playback.ts` because it asks the effects store which effect that
 * is, and that store reports to Play.
 */

import { playedPart, trimNotes, type PlayedSong } from "../lib/set-effects-layout.js";
import { EFFECT_LABEL } from "../lib/set-effects.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import type { PlaybackEntry } from "../lib/playback/plan.js";
import { playFromMix, usePlayback } from "./playback.js";
import { useSetEffects } from "./set-effects.js";
import { selectedSetItem, useWorkspace } from "./workspace.js";

/**
 * Plays on from the start of the selected effect, mix or song, whichever it
 * is. Says why when there is nowhere in the set to play it from.
 */
export function playFromSelected(): void {
  const { selectedEffectId, effects } = useSetEffects.getState();
  const effect = effects.find((candidate) => candidate.id === selectedEffectId);
  if (effect !== undefined) {
    playFromEffect(effect);
    return;
  }
  const { selectedTransitionId, selectedTrackId, tracks, announce } = useWorkspace.getState();
  if (selectedTransitionId !== null) {
    playFromMix(selectedTransitionId);
    return;
  }
  if (selectedTrackId === null) {
    announce("Select a song, a mix or an effect to play from.");
    return;
  }
  const { plan, playFrom } = usePlayback.getState();
  // The copy that was picked, or the first where a song was picked and not a
  // place in the set.
  const itemId = selectedSetItem(useWorkspace.getState())?.id ?? null;
  const entry = plan.entries.find((candidate) =>
    itemId === null ? candidate.trackId === selectedTrackId : candidate.setItemId === itemId,
  );
  if (entry === undefined) {
    const title = tracks.find((track) => track.id === selectedTrackId)?.title ?? "That song";
    announce(`${title} is not in the set, so there is nowhere to play it from.`);
    return;
  }
  playFrom(entry.startSeconds);
}

function playFromEffect(effect: SetEffect): void {
  const { plan, playFrom } = usePlayback.getState();
  const entry = plan.entries.find((candidate) => candidate.setItemId === effect.setItemId);
  if (entry === undefined) return;
  const song = songOf(entry);
  const part = playedPart(effect, song);
  if (part.unplayed !== null) {
    const [why = "Not played"] = trimNotes(entry.title, part, song);
    useWorkspace.getState().announce(`${EFFECT_LABEL[effect.kind]}: ${why}.`);
    return;
  }
  playFrom(entry.startSeconds + part.startSeconds - entry.inSeconds);
}

function songOf(entry: PlaybackEntry): PlayedSong {
  const outSeconds = entry.inSeconds + entry.endSeconds - entry.startSeconds;
  const track = useWorkspace.getState().tracks.find((candidate) => candidate.id === entry.trackId);
  return {
    inSeconds: entry.inSeconds,
    outSeconds,
    audioSeconds: Math.max(outSeconds, track?.durationSeconds ?? 0),
  };
}
