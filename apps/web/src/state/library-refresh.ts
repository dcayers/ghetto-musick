import { listAllTracks } from "../lib/api.js";
import { adaptTrack } from "../lib/adapt.js";
import { timedRead, useWorkspace } from "./workspace.js";

/**
 * Reads the whole library again after an import, and puts it on screen.
 *
 * It is read page by page, and the DJ goes on working meanwhile. So the store
 * is told when the read began, and keeps what has been saved since: see
 * "reading again" in `workspace.ts`.
 */
export async function refreshLibrary(): Promise<void> {
  const { startedAt, data } = await timedRead(listAllTracks);
  useWorkspace
    .getState()
    .replaceTracks(data.items.map(adaptTrack), { truncated: data.truncated, startedAt });
}
