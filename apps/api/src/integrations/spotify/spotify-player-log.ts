import { SpotifyError, type SpotifyDevice } from "./spotify-api.js";

/**
 * What Spotify said to a command it turned down, on one line of the API log.
 *
 * The reference does not describe how the player endpoints refuse, so the
 * first time one does on a real account this line is the only record of it.
 * It holds what is needed to tell the cases apart and nothing else: no token,
 * no account, no device name or id (a listener names their own devices), and
 * none of Spotify's free text.
 *
 *   Spotify player command failed: {"command":"play","case":"no-device",
 *   "refused":[{"request":"play","device":"active","status":404,
 *   "reason":"NO_ACTIVE_DEVICE","wording":"no active device"}],
 *   "deviceCount":0,"devices":[]}
 *
 * A command that was turned down and then worked, as when an idle app is
 * woken by naming it, is written as "recovered".
 */

export type WriteLine = (line: string) => void;

/** `status` is null when Spotify did not answer at all. */
interface Refusal {
  readonly request: "play" | "pause" | "devices";
  /** The type of the device it was aimed at, or "active" when none was named. */
  readonly device?: string;
  readonly status: number | null;
  readonly reason: string | null;
  readonly wording: string | null;
}

export class PlayerCommandLog {
  private readonly refused: Refusal[] = [];
  private devices: readonly SpotifyDevice[] | null = null;

  constructor(
    private readonly command: "play" | "pause",
    private readonly write: WriteLine,
  ) {}

  /** Sends a command, to the active device when `device` is null. */
  async send<T>(device: SpotifyDevice | null, work: () => Promise<T>): Promise<T> {
    const target = device === null ? "active" : typeName(device);
    return this.watch({ request: this.command, device: target }, work);
  }

  /** Reads the device list. The last one read is the one that is written. */
  async list(
    work: () => Promise<readonly SpotifyDevice[]>,
  ): Promise<readonly SpotifyDevice[]> {
    this.devices = await this.watch({ request: "devices" }, work);
    return this.devices;
  }

  /** The command came to nothing. Silent when Spotify was never asked. */
  failed(why: string): void {
    if (this.refused.length === 0 && this.devices === null) return;
    this.line("failed", why);
  }

  /** What was wanted is so. Silent unless something was refused on the way. */
  done(outcome: string): void {
    if (this.refused.length > 0) this.line("recovered", outcome);
  }

  private async watch<T>(
    request: Pick<Refusal, "request" | "device">,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const answer = error instanceof SpotifyError ? error.answer : null;
      this.refused.push({
        ...request,
        status: answer?.status ?? null,
        reason: answer?.reason ?? null,
        wording: answer?.wording ?? null,
      });
      throw error;
    }
  }

  private line(ending: "failed" | "recovered", conclusion: string): void {
    const facts = {
      command: this.command,
      case: conclusion,
      refused: this.refused,
      // Null: the list was not read, which is not the same as empty.
      deviceCount: this.devices?.length ?? null,
      devices: this.devices?.map((device) => ({
        type: typeName(device),
        active: device.isActive,
        restricted: device.isRestricted,
        ...(device.id === null ? { id: false } : {}),
      })),
    };
    this.write(`Spotify player command ${ending}: ${JSON.stringify(facts)}`);
  }
}

/** Spotify's label for a kind of device, when it looks like one. */
function typeName(device: SpotifyDevice): string {
  return device.type !== null && /^[A-Za-z]{1,40}$/.test(device.type) ? device.type : "unknown";
}
