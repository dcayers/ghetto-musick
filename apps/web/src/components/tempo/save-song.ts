import { ApiError, updateTrack, type TrackEdits } from "../../lib/api.js";
import { adaptTrack } from "../../lib/adapt.js";
import { firstBeatText, tempoText } from "../../lib/tempo-entry.js";
import type { WorkspaceTrack } from "../../lib/workspace-data.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Saves what the DJ said about a song, brings every view up to date and gives
 * back the song as it now is.
 *
 * The answer is the row as it now is, and goes into the library the way a
 * library that was read again does (`replaceTracks`), so an energy rating that
 * is still on its way is kept. Only that row: reading all of a long library
 * again after each song would make a DJ who has a hundred to do wait a hundred
 * times.
 */
export async function saveSong(trackId: string, edits: TrackEdits): Promise<WorkspaceTrack> {
  const saved = adaptTrack(await updateTrack(trackId, edits));
  const { tracks, libraryTruncated, replaceTracks } = useWorkspace.getState();
  replaceTracks(
    tracks.map((track) => (track.id === saved.id ? saved : track)),
    { truncated: libraryTruncated },
  );
  return saved;
}

/**
 * What was saved, for the status line: only what the DJ changed. A value that
 * was cleared may have uncovered the one that came with the song.
 */
export function savedSentence(saved: WorkspaceTrack, edits: TrackEdits): string {
  const { bpm, keySignature, firstBeatSeconds = null } = saved;
  const facts: string[] = [];
  if (edits.bpm !== undefined) {
    const isBack = edits.bpm === null ? "tempo back to " : "";
    facts.push(bpm === null ? "no tempo" : `${isBack}${tempoText(bpm)} BPM`);
  }
  if (edits.firstBeatSeconds !== undefined) {
    facts.push(
      firstBeatSeconds === null
        ? "no first beat"
        : `first beat at ${firstBeatText(firstBeatSeconds)}`,
    );
  }
  if (edits.keySignature !== undefined) {
    const isBack = edits.keySignature === null ? "back to " : "";
    facts.push(keySignature === null ? "no key" : `key ${isBack}${keySignature}`);
  }
  return `Saved ${saved.title}: ${facts.join(", ")}.`;
}

/** Why it was not saved, as a sentence to put in the dialog. */
export function refusalOf(error: unknown): string {
  if (!(error instanceof ApiError)) return "The server could not be reached. Try again.";
  if (error.status === 401) return "You are signed out. Sign in again to save this.";
  if (error.status === 404) return "This song is no longer in your library.";
  if (error.status >= 500) return "The server could not save this. Try again.";
  return error.message;
}
