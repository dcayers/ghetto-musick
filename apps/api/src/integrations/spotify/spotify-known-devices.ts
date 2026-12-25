import type { SpotifyDevice } from "./spotify-api.js";
import { TAB_NAME, deviceRef } from "./spotify-devices.js";

/**
 * Which device a `ref` stood for when Spotify last spoke of it — ADR-0014,
 * amendment on a set that plays on.
 *
 * A Play names its device by `ref`, and Spotify only knows its own id. Asking
 * for the list each time to translate one into the other would let a list that
 * cannot be read stop a set that is playing. So what Spotify said is kept, for
 * each workspace and in memory only. Nothing of it is written anywhere, and the
 * id goes to Spotify and to nobody else. The one id that comes from the browser
 * is that of the tab itself (`tabOpened`).
 *
 * That a device is known does not say that it is still there. Spotify is told
 * to play on it, and says so if it is not. A list without it does not say that
 * it has gone either: Spotify leaves some models out, and may be playing on one.
 */

/**
 * For how long a device is remembered that Spotify has not spoken of. A browser
 * that plays is a new device each time, and they would pile up.
 */
const REMEMBERED_MS = 24 * 60 * 60_000;
/**
 * For how long "wherever Spotify is active" stands for the device a set is on,
 * after it was last heard there. It has no name to go by, so later than that it
 * may be any device, with somebody else's music on it.
 */
const UNSEEN_MS = 15 * 60_000;
/**
 * For how long the list is given out again to whoever asks what is open. A
 * little less than the gap between two looks of one tab that waits, so that each
 * of its looks is a new one and those of the other tabs are not.
 */
const SHARED_MS = 4_000;

interface Known {
  readonly device: SpotifyDevice;
  readonly saidAt: number;
}

interface Listing {
  /** Whose list it is: another account, connected since, has another token. */
  readonly token: string;
  readonly devices: Promise<readonly SpotifyDevice[]>;
  /** Null while it is on its way. */
  saidAt: number | null;
}

export class SpotifyKnownDevices {
  /** The last list of each workspace, for as long as nothing has been heard that is not in it. */
  private readonly listings = new Map<string, Listing>();
  /** By workspace, and in there by `ref`. */
  private readonly workspaces = new Map<string, Map<string, Known>>();

  /**
   * When a song was last started, or heard, on a device that cannot be named: it
   * went wherever Spotify is active, and nothing that was said since can be sent.
   * With what Spotify calls that device, once it has said so.
   */
  private readonly unseen = new Map<string, { readonly at: number; readonly name: string | null }>();
  /** When the account was connected that all of this is about. */
  private readonly connectedAt = new Map<string, string | null>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /**
   * Forgets a workspace's devices when Spotify was connected again since, or
   * disconnected. It may be another account, and those are not its devices.
   */
  isFor(workspaceId: string, connectedAt: string | null): void {
    if (this.connectedAt.get(workspaceId) === connectedAt) return;
    this.connectedAt.set(workspaceId, connectedAt);
    this.listings.delete(workspaceId);
    this.workspaces.delete(workspaceId);
    this.unseen.delete(workspaceId);
  }

  /** A song was started wherever Spotify is active, and nothing says where that is. */
  playedUnseen(workspaceId: string, name: string | null = null): void {
    this.unseen.set(workspaceId, { at: this.now(), name });
  }

  /** The last song went to the active device, and that is all there is to go by. */
  isUnseen(workspaceId: string): boolean {
    const last = this.unseen.get(workspaceId);
    return last !== undefined && this.now() - last.at < UNSEEN_MS;
  }

  /** Spotify is not active on any device, so that song is not on one. */
  lostUnseen(workspaceId: string): void {
    this.unseen.delete(workspaceId);
  }

  /** Asks Spotify for its whole list. */
  async read(
    workspaceId: string,
    token: string,
    ask: () => Promise<readonly SpotifyDevice[]>,
  ): Promise<readonly SpotifyDevice[]> {
    const listing: Listing = { token, devices: ask(), saidAt: null };
    this.listings.set(workspaceId, listing);
    try {
      const devices = await listing.devices;
      listing.saidAt = this.now();
      // Another account's by now, or there is a newer one on its way.
      if (this.listings.get(workspaceId) !== listing) return devices;
      const active = devices.find((device) => device.isActive);
      if (active !== undefined && active.id !== null) this.unseen.delete(workspaceId);
      for (const device of devices) this.note(workspaceId, device);
      this.dropOld(workspaceId);
      return devices;
    } catch (error) {
      if (this.listings.get(workspaceId) === listing) this.listings.delete(workspaceId);
      throw error;
    }
  }

  /**
   * The same for somebody who only looks. However many tabs do, Spotify is asked
   * once: they get the answer that is on its way, or one from a moment ago.
   */
  look(
    workspaceId: string,
    token: string,
    ask: () => Promise<readonly SpotifyDevice[]>,
  ): Promise<readonly SpotifyDevice[]> {
    const last = this.listings.get(workspaceId);
    if (last !== undefined && last.token === token) {
      const age = last.saidAt === null ? 0 : this.now() - last.saidAt;
      if (age >= 0 && age < SHARED_MS) return last.devices;
    }
    return this.read(workspaceId, token, ask);
  }

  /**
   * The device that Spotify is active on, by its own word or because we have just
   * played on it. One without an id cannot be named in a Play, so a song that is
   * on it is still one that went wherever Spotify is active. That holds after any
   * time when Spotify says that it is on that very device, and that nothing is on.
   */
  heardOf(workspaceId: string, device: SpotifyDevice, isPlaying = true): void {
    const isTheSame = !isPlaying && this.unseen.get(workspaceId)?.name === device.name;
    if (device.id !== null) this.unseen.delete(workspaceId);
    else if (isTheSame || this.isUnseen(workspaceId)) this.playedUnseen(workspaceId, device.name);
    this.note(workspaceId, device);
    const last = this.listings.get(workspaceId);
    void last?.devices.then(
      (devices) => {
        const listed = devices.find((each) => each.id === device.id);
        if (listed?.isActive !== true && this.listings.get(workspaceId) === last) {
          this.listings.delete(workspaceId);
        }
      },
      () => undefined,
    );
  }

  /**
   * Spotify has made this browser tab one of the account's devices, and told the
   * tab. The list says it a moment later, or not at all, so an older one is not
   * given out again.
   */
  tabOpened(workspaceId: string, deviceId: string): void {
    this.listings.delete(workspaceId);
    this.note(workspaceId, {
      id: deviceId,
      name: TAB_NAME,
      type: "Computer",
      isActive: false,
      isRestricted: false,
    });
  }

  private note(workspaceId: string, device: SpotifyDevice): void {
    if (device.id === null) return;
    const known = this.workspaces.get(workspaceId) ?? new Map<string, Known>();
    known.set(deviceRef(workspaceId, device.id), { device, saidAt: this.now() });
    this.workspaces.set(workspaceId, known);
  }

  private dropOld(workspaceId: string): void {
    const known = this.workspaces.get(workspaceId);
    known?.forEach(({ saidAt }, ref) => {
      if (this.now() - saidAt > REMEMBERED_MS) known.delete(ref);
    });
  }

  /** The device behind a `ref`, as Spotify last described it. */
  find(workspaceId: string, ref: string): SpotifyDevice | null {
    return this.workspaces.get(workspaceId)?.get(ref)?.device ?? null;
  }
}
