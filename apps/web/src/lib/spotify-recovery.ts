import {
  whySpotifyIsNoUse,
  type SpotifyDeviceList,
  type SpotifyPlayerState,
} from "./spotify-api.js";
import {
  DeviceWait,
  LOOK_FOR_DEVICE_MS,
  type FoundDevice,
  type NoDevice,
} from "./device-wait.js";

/**
 * What happens after a Play that found nowhere to play.
 *
 * The transport is held where the song was to start, and one message says what
 * is missing. While that message is up, the app looks for a device
 * (`device-wait.ts`), and when the right one appears it starts the song.
 *
 * Music that starts by itself has to be music somebody asked for, so the wait
 * belongs to one Play and to nothing else. It is over as soon as any of these
 * is true:
 *
 *  - its message has left the screen, or the DJ pressed "Stop waiting";
 *  - Stop was pressed, or the cursor, the set, or the song under the cursor is
 *    no longer what it was when Play failed;
 *  - something is playing.
 *
 * And it has to replace nothing. A device mostly appears because somebody has
 * put music on there, so Spotify is asked what it is playing before the song is
 * started on it. When that is anything at all, or it cannot say, nothing is
 * started: the DJ is told, and it takes a press.
 *
 * There is one such message at a time, whoever pressed Play and however often: a
 * start takes the last one's message down when it works, and when it fails too.
 */

export interface SpotifyTrouble {
  /** The sentence on screen, which is how the region knows the card to add to. */
  readonly message: string;
  /**
   *  - `waiting` — looked for a device every few seconds; the song starts when the right one appears.
   *  - `trying`  — the song is being started again.
   *  - `resting` — nothing happens until the DJ presses something.
   */
  readonly phase: "waiting" | "trying" | "resting";
  /**
   * What has become true since. It is shown in place of the message, which it
   * makes untrue: Spotify is open now.
   */
  readonly update: string | null;
  /** What is being done about it, for the DJ. Null when the update says it. */
  readonly note: string | null;
  /** A device that is open, for the DJ to say yes to. */
  readonly offer: FoundDevice | null;
}

/** The question that goes with an offer. */
export function offerText({ name }: FoundDevice): string {
  return `${name} is open. Play there?`;
}

/** Said when the wait is over and nothing took its place. */
export const NOT_WAITING = "Not waiting for Spotify.";

/**
 * What to say out loud when one became the other. That music will start by
 * itself is the one thing nobody should find out by hearing it, and that it
 * will not any more is the next.
 */
export function troubleNews(
  before: SpotifyTrouble | null,
  now: SpotifyTrouble | null,
): readonly string[] {
  if (now === null) return before?.phase === "waiting" ? [NOT_WAITING] : [];
  const { update, offer, note } = now;
  return [
    ...(update !== null && update !== before?.update ? [update] : []),
    ...(offer !== null && offer.ref !== before?.offer?.ref ? [offerText(offer)] : []),
    ...(note !== null && note !== before?.note ? [note] : []),
  ];
}

/** As much of the transport as says whether it is still where Play failed. */
export interface HeldAt {
  readonly status: "stopped" | "playing" | "paused";
  readonly setId: string | null;
  /** The mix that is heard on its own, when one is. */
  readonly transitionId: string | null;
  readonly positionSeconds: number;
  /** The song that Spotify has to play here. Null when it has none to. */
  readonly trackId: string | null;
}

export interface SpotifyRecoveryDeps {
  /** Milliseconds that have gone by, those the machine was asleep included. */
  readonly now: () => number;
  readonly after: (ms: number, callback: () => void) => () => void;
  /** Reads the list of devices, which comes back through `sawDevices`. */
  readonly look: () => Promise<unknown>;
  /** The device the DJ has chosen, as of now. */
  readonly chosen: () => { readonly ref: string; readonly name: string } | null;
  /** What Spotify is playing, on any device. */
  readonly player: () => Promise<Pick<SpotifyPlayerState, "device" | "isPlaying">>;
  /** For the turn to start something nobody pressed (`spotify-turn.ts`). False when another tab has it. */
  readonly askForTurn: () => Promise<boolean>;
  /** False again once a press in another tab has taken it. */
  readonly hasTurn: () => boolean;
  readonly endTurn: () => void;
  readonly transport: () => HeldAt;
  /** Starts what is held, without a word. */
  readonly playAgain: () => void;
  readonly pause: () => void;
  readonly announce: (message: string) => void;
  readonly isUp: (message: string) => boolean;
  readonly takeDown: (message: string) => void;
  readonly onChange: (trouble: SpotifyTrouble | null) => void;
}

/** What the message says once nothing is waited for. */
type Resting = Partial<Pick<SpotifyTrouble, "update" | "note">>;

const RAN_OUT: Resting = {
  note: `Stopped waiting for Spotify after ${LOOK_FOR_DEVICE_MS / 60_000} minutes.`,
};

/** Closer than this the transport has not been moved: it is kept to the millisecond. */
const SAME_SECONDS = 0.001;

export class SpotifyRecovery {
  private trouble: SpotifyTrouble | null = null;
  private heldAt: HeldAt | null = null;
  /** The device that has just appeared, for the one start that is made because of it. */
  private found: FoundDevice | null = null;
  /** The question whether that start may be made, while it is on its way. */
  private asking: object | null = null;
  /** When waiting for this Play is over, whatever the app has tried by then. */
  private until: number | null = null;
  /** The last message about a device, which may have been dismissed since. */
  private said: string | null = null;
  private readonly wait: DeviceWait;

  constructor(private readonly deps: SpotifyRecoveryDeps) {
    this.wait = new DeviceWait({
      now: deps.now,
      after: deps.after,
      look: deps.look,
      chosenRef: () => deps.chosen()?.ref ?? null,
      onFound: (device) => void this.startOn(device),
      onOffer: (offer) => this.offer(offer),
      onRanOut: () => this.rest(RAN_OUT),
      onNoUse: (why) => this.rest({ note: `${NOT_WAITING} ${why}` }),
    });
  }

  /** The device this start is for, when it is made because that device appeared. */
  get deviceRef(): string | null {
    return this.found?.ref ?? null;
  }

  /**
   * A start failed. `hold` puts the transport on hold and says the message.
   * `noDevice` is left out when the failure was about something else.
   */
  failed(message: string, hold: () => void, noDevice?: NoDevice): void {
    // The app's own start used up some of the time. It does not buy more.
    const until = this.found === null ? null : this.until;
    this.over();
    hold();
    if (noDevice === undefined) return;
    this.said = message;
    this.heldAt = this.deps.transport();
    this.set({ message, phase: "waiting", update: null, note: this.waitingNote(), offer: null });
    this.wait.start(noDevice, until);
    this.until = this.wait.until;
  }

  /** Spotify is playing what it was asked to. */
  started(deviceName: string | null): void {
    const { found } = this;
    this.over();
    if (found === null) return;
    const name = deviceName ?? found.name;
    this.deps.announce(
      found.isNew ? `Spotify opened on ${name}. Playing.` : `Spotify is ready on ${name}. Playing.`,
    );
  }

  /** Called with every list that is read, and again when the DJ makes a choice from it. */
  sawDevices(list: SpotifyDeviceList): void {
    this.wait.saw(list);
  }

  /** Called whenever the transport has changed. */
  transportChanged(): void {
    if (this.trouble === null) return;
    const at = this.deps.transport();
    if (at.status === "playing") {
      if (!this.isSameSong(at)) this.leave();
      else if (this.trouble.phase !== "trying") this.trying();
      return;
    }
    if (at.setId !== this.heldAt?.setId) this.leave();
    // Stopped, moved, or paused before there was an answer.
    else if (this.trouble.phase === "trying" || !this.isAsLeft(at)) this.rest();
  }

  /** Called whenever the messages on screen have changed. */
  messagesChanged(): void {
    if (this.trouble === null || this.deps.isUp(this.trouble.message)) return;
    const isOurStart = this.trouble.phase === "trying" && this.found !== null;
    this.leave();
    // Dismissed while the app was starting the song by itself.
    if (isOurStart) this.deps.pause();
  }

  /** "Stop waiting". The message stays, with what can be done about it. */
  cancel(): void {
    if (this.trouble?.phase === "waiting") this.rest();
  }

  /** "Try again": the same as Play, from where the transport is. */
  tryAgain(): void {
    if (this.trouble === null || this.trouble.phase === "trying") return;
    this.trying();
    this.deps.playAgain();
    if (this.deps.transport().status !== "playing") this.rest();
  }

  /**
   * The device the song was waiting for is there. It is started if nothing else
   * is on, in this account or in another tab of this browser.
   *
   * The message says "waiting" until that is known, and all that ends the wait
   * ends this too.
   */
  private async startOn(device: FoundDevice): Promise<void> {
    const asking = {};
    this.asking = asking;
    const isOver = () => this.asking !== asking;
    const isOurTurn = await this.deps.askForTurn();
    if (isOver()) {
      if (isOurTurn) this.deps.endTurn();
      return;
    }
    const player = isOurTurn
      ? await this.deps.player().catch((error: unknown) => ({ error }))
      : null;
    if (isOver()) return;
    this.asking = null;

    const why = this.whyNotOn(device, player);
    if (why !== null) {
      this.deps.endTurn();
      this.rest(why);
      return;
    }
    this.found = device;
    this.tryAgain();
  }

  /** What to say in place of starting on this device, or null when it may be started. */
  private whyNotOn(
    device: FoundDevice,
    /** What Spotify is playing. Null when it was not asked, because another tab had the turn. */
    player: Pick<SpotifyPlayerState, "device" | "isPlaying"> | { error: unknown } | null,
  ): Resting | null {
    const { chosen, transport, now, hasTurn } = this.deps;
    const isStillFor = (chosen()?.ref ?? device.ref) === device.ref;
    if (!this.isAsLeft(transport()) || !isStillFor) return {};
    // The answer can have taken as long as the machine was asleep.
    if (this.until !== null && now() >= this.until) return RAN_OUT;

    const ready = `Spotify is ready on ${device.name}`;
    const press = "Press Try again to play the set.";
    if (player === null || !hasTurn()) {
      return { update: `${ready}, and FlowGraph is starting a song from another tab. ${press}` };
    }
    if ("error" in player) {
      const noUse = whySpotifyIsNoUse(player.error);
      return noUse === null
        ? { update: `${ready}, but did not say whether it is playing something else. ${press}` }
        : { note: `${NOT_WAITING} ${noUse}` };
    }
    if (!player.isPlaying) return null;
    const { device: other } = player;
    const isElsewhere = other !== null && other.ref !== null && other.ref !== device.ref;
    return {
      update: isElsewhere
        ? `${ready}, but is playing something else on ${other.name}. ${press}`
        : `${ready} and is playing something else. ${press}`,
    };
  }

  private offer(offer: FoundDevice | null): void {
    if (this.trouble?.phase !== "waiting") return;
    const note = this.waitingNote();
    if (offer?.ref === this.trouble.offer?.ref && note === this.trouble.note) return;
    this.set({ ...this.trouble, note, offer });
  }

  private waitingNote(): string {
    const chosen = this.deps.chosen();
    return chosen === null
      ? "Waiting for Spotify. The song starts by itself when it is ready on a computer."
      : `Waiting for ${chosen.name}. The song starts by itself when it is ready.`;
  }

  private trying(): void {
    this.wait.stop();
    // Not `stopAsking`: a press in this tab has the turn.
    this.asking = null;
    this.set({ ...this.trouble!, phase: "trying", update: null, note: "Trying again.", offer: null });
  }

  /** Nothing is waited for any more, and the message says why. */
  private rest({ update = null, note = update === null ? NOT_WAITING : null }: Resting = {}): void {
    this.wait.stop();
    this.stopAsking();
    this.found = null;
    if (this.trouble === null || this.trouble.phase === "resting") return;
    this.set({ ...this.trouble, phase: "resting", update, note, offer: null });
  }

  private stopAsking(): void {
    if (this.asking === null) return;
    this.asking = null;
    this.deps.endTurn();
  }

  /** The message is only a message now: nothing is waited for or offered. */
  private leave(): void {
    this.wait.stop();
    this.stopAsking();
    this.found = null;
    this.set(null);
  }

  /** As `leave`, and the message goes too: it is not true any more. */
  private over(): void {
    const { said } = this;
    this.leave();
    this.said = null;
    if (said !== null) this.deps.takeDown(said);
  }

  private set(trouble: SpotifyTrouble | null): void {
    if (trouble === this.trouble) return;
    this.trouble = trouble;
    this.deps.onChange(trouble);
  }

  private isSameSong(at: HeldAt): boolean {
    const was = this.heldAt;
    return (
      was !== null &&
      at.setId === was.setId &&
      at.transitionId === was.transitionId &&
      at.trackId === was.trackId
    );
  }

  private isAsLeft(at: HeldAt): boolean {
    return (
      at.status === "paused" &&
      this.isSameSong(at) &&
      Math.abs(at.positionSeconds - this.heldAt!.positionSeconds) < SAME_SECONDS
    );
  }
}
