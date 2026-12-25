/**
 * Dependency-injection tokens.
 *
 * Plain symbols, deliberately. Three constraints intersect here:
 *
 *  1. ADR-0002 rule 2 forbids importing `@riktajs/*` outside controllers and
 *     bootstrap, which rules out `InjectionToken` — it would have to be
 *     declared in bootstrap, and bootstrap already imports the controllers,
 *     so that would be circular.
 *  2. Using the service *class* as a token does not typecheck: Rikta's
 *     `Token<T>` requires `new (...args: unknown[]) => T`, and a constructor
 *     with typed parameters is not assignable to that (constructor parameter
 *     contravariance).
 *  3. `Token<T>` also admits `string | symbol`.
 *
 * Symbols satisfy all three. `Symbol.for` is used so a token remains stable
 * across module instances, which matters if the graph is ever loaded twice
 * (test harnesses, watch-mode reloads).
 */

export const TRACK_SERVICE = Symbol.for("flowgraph.TrackService");
export const TRACK_AUDIO_SERVICE = Symbol.for("flowgraph.TrackAudioService");
export const HEALTH_SERVICE = Symbol.for("flowgraph.HealthService");
export const WORKSPACE_CONTEXT = Symbol.for("flowgraph.WorkspaceContextService");
export const GRAPH_SERVICE = Symbol.for("flowgraph.GraphService");
export const SET_SERVICE = Symbol.for("flowgraph.SetService");
export const SET_VERSION_SERVICE = Symbol.for("flowgraph.SetVersionService");
export const SET_EFFECT_SERVICE = Symbol.for("flowgraph.SetEffectService");
export const SET_EDIT_SERVICE = Symbol.for("flowgraph.SetEditService");
export const IMPORT_SERVICE = Symbol.for("flowgraph.ImportService");
export const EXPORT_SERVICE = Symbol.for("flowgraph.ExportService");
export const SPOTIFY_CONNECTION_SERVICE = Symbol.for("flowgraph.SpotifyConnectionService");
export const SPOTIFY_IMPORT_SERVICE = Symbol.for("flowgraph.SpotifyImportService");
export const SPOTIFY_PLAYBACK_SERVICE = Symbol.for("flowgraph.SpotifyPlaybackService");
