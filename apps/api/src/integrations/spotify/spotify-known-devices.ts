import type { SpotifyDevice } from "./spotify-api.js";
import { deviceRef, isControllable, type TargetDevice } from "./spotify-devices.js";

/**
 * Which device a `ref` stood for when Spotify last spoke of it — ADR-0014,
 * amendment on a set that plays on.
 *
 * A Play names its device by `ref`, and Spotify only knows its own id. Asking
 * for the list each time to translate one into the other would let a list that
 * cannot be read stop a set that is playing. So what Spotify said is kept, for
 * each workspace and in memory only. Nothing of it is written anywhere, and the
 * id goes to Spotify and to nobody else.
 *
 * That a device is known does not say that it is still there. Spotify is told
 * to play on it, and says so if it is not.
 */

/** For how long there is no need to ask again before playing on a device. */
const FRESH_MS = 60_000;

interface Known {
  readonly device: SpotifyDevice;
  readonly saidAt: number;
}

export class SpotifyKnownDevices {
  /** By workspace, and in there by `ref`. */
  private readonly workspaces = new Map<string, Map<string, Known>>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Spotify's whole list. What is not in it is not known any more. */
  listed(workspaceId: string, devices: readonly SpotifyDevice[]): void {
    this.workspaces.set(workspaceId, new Map());
    for (const device of devices) this.heardOf(workspaceId, device);
  }

  /** One device, which Spotify is playing on or has said it is. */
  heardOf(workspaceId: string, device: SpotifyDevice): void {
    if (device.id === null) return;
    const known = this.workspaces.get(workspaceId) ?? new Map<string, Known>();
    known.set(deviceRef(workspaceId, device.id), { device, saidAt: this.now() });
    this.workspaces.set(workspaceId, known);
  }

  /** The device behind a `ref`, when it is known and takes commands. */
  find(
    workspaceId: string,
    ref: string,
  ): { readonly device: TargetDevice; readonly isFresh: boolean } | null {
    const known = this.workspaces.get(workspaceId)?.get(ref);
    if (known === undefined || !isControllable(known.device)) return null;
    const age = this.now() - known.saidAt;
    // Less than nothing is a clock that has been set back.
    return { device: known.device, isFresh: age >= 0 && age < FRESH_MS };
  }
}
