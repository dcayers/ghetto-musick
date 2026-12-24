import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  getSpotifyConnection,
  spotifyAccessOf,
  spotifyConnectionQueryKey,
} from "../lib/spotify-api.js";
import { setSpotifyAccess } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * Tells Play whether it may use Spotify.
 *
 * The transport lives outside React and the connection's status is a query,
 * so something mounted for the life of the workspace has to carry one to the
 * other. The top bar calls this: it is where the Play button is, and Play
 * needs the answer before it is pressed, to know whether a set of Spotify
 * tracks can start at all.
 *
 * The status route makes no request to Spotify, so asking is cheap. It shares
 * the import dialog's query key: connecting, reconnecting or disconnecting
 * there is seen here without anything having to be told.
 */
export function useSpotifyAccess(): void {
  // The demo, and anyone signed out, has no Spotify to ask about.
  const live = useWorkspace((state) => state.source === "live");

  const connection = useQuery({
    queryKey: spotifyConnectionQueryKey,
    queryFn: getSpotifyConnection,
    enabled: live,
    staleTime: 60_000,
    retry: false,
  });

  const access = live ? spotifyAccessOf(connection.data, connection.isError) : "unconfigured";

  useEffect(() => {
    setSpotifyAccess(access);
  }, [access]);
}
