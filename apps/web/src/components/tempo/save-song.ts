import { ApiError, updateTrack, type TrackEdits } from "../../lib/api.js";
import { adaptTrack } from "../../lib/adapt.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Saves what the DJ said about a song and brings every view up to date.
 *
 * The answer is the row as it now is, and goes into the library the way a
 * library that was read again does (`replaceTracks`), so an energy rating that
 * is still on its way is kept. Only that row: reading all of a long library
 * again after each song would make a DJ who has a hundred to do wait a hundred
 * times.
 */
export async function saveSong(trackId: string, edits: TrackEdits): Promise<void> {
  const saved = adaptTrack(await updateTrack(trackId, edits));
  const { tracks, libraryTruncated, replaceTracks } = useWorkspace.getState();
  replaceTracks(
    tracks.map((track) => (track.id === saved.id ? saved : track)),
    { truncated: libraryTruncated },
  );
}

/** Why it was not saved, as a sentence to put in the dialog. */
export function refusalOf(error: unknown): string {
  if (!(error instanceof ApiError)) return "The server could not be reached. Try again.";
  if (error.status === 401) return "You are signed out. Sign in again to save this.";
  if (error.status === 404) return "This song is no longer in your library.";
  if (error.status >= 500) return "The server could not save this. Try again.";
  return error.message;
}
