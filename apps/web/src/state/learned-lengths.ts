/**
 * How long files really are, for the songs the library has no length for.
 *
 * Such a song is laid out at an assumed length (`timeline-layout.ts`), so its
 * clip, the mix out of it and every time after it are guesses. The real length
 * is known as soon as anything opens the file: a deck that is about to play it
 * (`playback.ts`) or a waveform being read (`waveform-hook.ts`). It is put on
 * the song here in the page, which is where the clock, the views and Play all
 * read it from.
 *
 * It is not sent to the server, so it is learned again after a reload. A length
 * the library has is never replaced, even by a better one: it is the record,
 * and a file that runs out before it is moved on from (`engine.ts`).
 */

import type { WorkspaceTrack } from "../lib/workspace-data.js";
import { useWorkspace } from "./workspace.js";

/** Two readings this close are the same length: a header and a decode differ by a little. */
const SAME_SECONDS = 0.25;

const learned = new Map<string, number>();
/** What was learned in place of an earlier reading, until it is on the songs. */
const replaced = new Map<string, number>();
let isWaiting = false;

/**
 * Notes a file's length. The songs are changed a moment later and all in one
 * go: a page of the library can bring fifty at once.
 */
export function learnLength(trackId: string, seconds: number): void {
  const before = learned.get(trackId);
  if (before !== undefined) {
    if (Math.abs(before - seconds) < SAME_SECONDS) return;
    replaced.set(trackId, before);
  }
  learned.set(trackId, seconds);
  if (isWaiting) return;
  isWaiting = true;
  queueMicrotask(() => {
    isWaiting = false;
    putOnSongs();
    replaced.clear();
  });
}

function withLength(track: WorkspaceTrack): WorkspaceTrack {
  const seconds = learned.get(track.id);
  if (seconds === undefined || track.durationSeconds === seconds) return track;
  const known = track.durationSeconds ?? 0;
  const isOurs = known <= 0 || known === replaced.get(track.id);
  return isOurs ? { ...track, durationSeconds: seconds } : track;
}

function putOnSongs(): void {
  const { tracks } = useWorkspace.getState();
  const next = tracks.map(withLength);
  if (next.some((track, index) => track !== tracks[index])) useWorkspace.setState({ tracks: next });
}

// The library is read again now and then, and comes back without them.
useWorkspace.subscribe((state, previous) => {
  if (learned.size > 0 && state.tracks !== previous.tracks) putOnSongs();
});
