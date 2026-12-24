/**
 * The messages that say why the transport is held.
 *
 * Each says what to do about it, and most of them what Play would start. That
 * is out of date once the hold is over, whichever way it ended: played, stopped,
 * put on another song, that song taken out of the set, another set opened.
 *
 * Not taken down with it is that Spotify plays where it should be quiet. That is
 * as true after a Stop, so it stays until the set plays.
 */

import type { TransportSnapshot } from "./controller.js";
import { soundingAt } from "./plan.js";

export interface HeldMessagesDeps {
  /** Where the transport is, and in which set. */
  readonly transport: () => TransportSnapshot;
  readonly setId: () => string | null;
  /** Takes a message off the screen, when it is still there. */
  readonly takeDown: (message: string) => void;
}

export class HeldMessages {
  /** With what the transport was held at. Null for one that stays until the set plays. */
  private readonly held = new Map<string, string | null>();

  constructor(private readonly deps: HeldMessagesDeps) {}

  /** Said just now, with the transport on hold. `isSounding` when Spotify plays and should not. */
  add(message: string, isSounding = false): void {
    this.held.set(message, isSounding ? null : this.place());
  }

  /** Called whenever the transport has changed. */
  transportChanged(): void {
    if (this.held.size === 0) return;
    const isPlaying = this.deps.transport().status === "playing";
    const place = this.place();
    for (const [message, heldAt] of [...this.held]) {
      if (!isPlaying && (heldAt === null || heldAt === place)) continue;
      this.held.delete(message);
      this.deps.takeDown(message);
    }
  }

  /**
   * The set or the mix, and the songs where the transport is. The place in the
   * song is left out: Play still starts that song.
   */
  private place(): string {
    const { status, audition, plan, positionSeconds } = this.deps.transport();
    if (status !== "paused") return status;
    const heard = audition ?? { plan, positionSeconds };
    const songs = soundingAt(heard.plan, heard.positionSeconds).map(({ entry }) => entry.trackId);
    return [this.deps.setId(), audition?.transitionId, ...songs].join(" ");
  }
}
