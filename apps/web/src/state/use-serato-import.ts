import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { listAllTracks } from "../lib/api.js";
import { adaptTrack } from "../lib/adapt.js";
import { describeRun, importSerato } from "../lib/import-api.js";
import { TRACK_ANALYSIS_QUERY_PREFIX } from "../lib/track-analysis-api.js";
import { useWorkspace } from "./workspace.js";

/**
 * Why the import controls are inert, when they are.
 *
 * The demo snapshot has nowhere to import *into* — it is a fixed dataset, not
 * a workspace — so saying that is better than a button that appears to work.
 */
export const DEMO_IMPORT_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to import from Serato.";

export interface SeratoImport {
  readonly run: () => void;
  readonly isImporting: boolean;
  /** False in the demo workspace, where there is nothing to import into. */
  readonly isAvailable: boolean;
  /** Ready-made accessible name for whichever state the control is in. */
  readonly label: string;
}

/**
 * The Serato import, as one action two surfaces can offer.
 *
 * Both the library panel and the canvas empty state invite an import, and they
 * must agree on what it does, when it is unavailable, and what it announces.
 * Duplicating that produced two slightly different answers the first time.
 */
export function useSeratoImport(): SeratoImport {
  const source = useWorkspace((state) => state.source);
  const replaceTracks = useWorkspace((state) => state.replaceTracks);
  const announce = useWorkspace((state) => state.announce);
  const announceFailure = useWorkspace((state) => state.announceFailure);

  const queryClient = useQueryClient();
  const [isImporting, setIsImporting] = useState(false);
  const isAvailable = source === "live";

  const run = useCallback(() => {
    if (!isAvailable) {
      announce(DEMO_IMPORT_HINT);
      return;
    }
    if (isImporting) return;

    setIsImporting(true);
    announce("Reading your Serato library…");

    void (async () => {
      try {
        const result = await importSerato();
        // Re-read rather than trusting the summary: it counts rows, and the
        // library needs the rows. The import is idempotent, so a second press
        // is safe by design.
        const library = await listAllTracks();
        replaceTracks(library.items.map(adaptTrack), { truncated: library.truncated });
        // The import also re-reads each file's beat grid and cue points, so an
        // inspector open on a track must not keep the markers it fetched
        // before the DJ went back to Serato and moved one.
        void queryClient.invalidateQueries({ queryKey: TRACK_ANALYSIS_QUERY_PREFIX });
        announce(describeRun(result));
      } catch (error) {
        // A failed read of the DJ's own library is a failure, not news. On the
        // informational channel it carried no "Failed", no danger border, and
        // faded in six seconds — so the one import that did not happen looked
        // exactly like the one that did.
        announceFailure(
          error instanceof Error ? error.message : "Could not read your Serato library.",
        );
      } finally {
        setIsImporting(false);
      }
    })();
  }, [isAvailable, isImporting, announce, announceFailure, replaceTracks, queryClient]);

  const label = !isAvailable
    ? `Import from Serato. ${DEMO_IMPORT_HINT}`
    : isImporting
      ? "Reading your Serato library…"
      : "Import from Serato";

  return { run, isImporting, isAvailable, label };
}
