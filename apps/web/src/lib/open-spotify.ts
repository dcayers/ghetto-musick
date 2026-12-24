/**
 * The two ways to open Spotify from here. Neither is a request to Spotify's
 * API: one is a link the operating system hands to the app, the other a page.
 *
 * There is no way to ask a browser whether anything answers to `spotify:`.
 * Where nothing does, the link does nothing, so the web player is always
 * offered beside it.
 */
export const SPOTIFY_APP_URL = "spotify:";
export const SPOTIFY_WEB_PLAYER_URL = "https://open.spotify.com/";
