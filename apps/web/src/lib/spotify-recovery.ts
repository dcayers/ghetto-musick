import {
  whySpotifyIsNoUse,
  type SpotifyDeviceList,
  type SpotifyPlayerState,
} from "./spotify-api.js";
import {
  DeviceWait,
  LOOK_FOR_DEVICE_MS,
  mayStartByItself,
  type FoundDevice,
  type NoDevice,
} from "./device-wait.js";
import type { Turn } from "./spotify-turn.js";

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
 * started on it, twice when the device is one that somebody has just used, and
 * the server asks once more right before the song. When that is anything at all,
 * or it cannot say, nothing is started: the DJ is told, and it takes a press.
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

/**
 * The question that goes with an offer. Spotify says which device is the active
 * one, and not whether anything is on there. So "in use" would be a guess.
 */
export function offerText({ name, isActive }: FoundDevice): string {
  return `${name} is ${isActive ? "active in Spotify" : "open"}. Play there?`;
}

const isSameOffer = (a: FoundDevice | null | undefined, b: FoundDevice | null | undefined) =>
  a?.ref === b?.ref && a?.isActive === b?.isActive;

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
    ...(offer !== null && !isSameOffer(offer, before?.offer) ? [offerText(offer)] : []),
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
  /**
   * Where a song goes that was going to this device, or to none that is known: this
   * browser tab when it can play, by what it is called now.
   */
  readonly goesTo: (known: NamedDevice | null) => NamedDevice | null;
  /** It does not play again, however long it is waited for. */
  readonly isGivenUp: (device: NamedDevice) => boolean;
  /** What Spotify is playing, on any device. */
  readonly player: () => Promise<Playing>;
  /** For the turn to start something nobody pressed. Null when another tab has it. */
  readonly askForTurn: () => Promise<Turn | null>;
  readonly transport: () => HeldAt;
  /**
   * Starts what is held, without a word: on this device, or where the screen
   * says when it is null. Whether somebody pressed for it is `deviceRef`.
   */
  readonly playAgain: (on: NamedDevice | null) => void;
  readonly pause: () => void;
  readonly announce: (message: string) => void;
  readonly isUp: (message: string) => boolean;
  readonly takeDown: (message: string) => void;
  readonly onChange: (trouble: SpotifyTrouble | null) => void;
}

/** A device by the name the DJ knows it by. */
export interface NamedDevice {
  readonly ref: string;
  readonly name: string;
}

/**
 * How long after the first look at a device that is in use there is a second.
 * Spotify can be a moment late to say that something is on.
 */
export const SECOND_LOOK_MS = 1_500;
/**
 * How long after a start that the app made by itself, and that failed, there may
 * be another on the same device. One that comes and goes in Spotify's list would
 * be tried at every return, and the DJ hears of every one that fails.
 */
export const OWN_START_EVERY_MS = 10_000;
/** How long Spotify gets to say what is on. Its own time is up before that. */
export const ANSWER_PATIENCE_MS = 20_000;

/** What the message says once nothing is waited for. */
interface Resting extends Partial<Pick<SpotifyTrouble, "update" | "note">> {
  /** The device that `update` tells the DJ to press for. */
  readonly ready?: NamedDevice;
}

const RAN_OUT: Resting = {
  note:
    `Stopped waiting for Spotify after ${LOOK_FOR_DEVICE_MS / 60_000} minutes. ` +
    "Press Try again to play the set.",
};

type Playing = Pick<SpotifyPlayerState, "device" | "isPlaying">;

/** The device is there, and the DJ is told why the song was not started on it. */
const readyOn = (device: FoundDevice, but: string): Resting => ({
  update: `Spotify is ready on ${device.name}${but}. Press Try again to play the set.`,
  ready: { ref: device.ref, name: device.name },
});

/** Something is on that is not ours, on this device or on another one. */
function playingElse(
  device: FoundDevice,
  on: Readonly<{ ref: string | null; name: string }> | null,
): Resting {
  const isElsewhere = on !== null && on.ref !== null && on.ref !== device.ref;
  return readyOn(
    device,
    isElsewhere
      ? `, but is playing something else on ${on.name}`
      : " and is playing something else",
  );
}

/** Closer than this the transport has not been moved: it is kept to the millisecond. */
const SAME_SECONDS = 0.001;

export class SpotifyRecovery {
  private trouble: SpotifyTrouble | null = null;
  private heldAt: HeldAt | null = null;
  /** The device that has just appeared, for the one start that is made because of it. */
  private found: FoundDevice | null = null;
  /** When that start was made. */
  private foundAt = 0;
  /** While the transport is held and set going again for one press. */
  private isReplacing = false;
  /** The last start that failed on a device that may be there. */
  private refused: {
    readonly ref: string;
    readonly at: number;
    /** The choice there was. A newer one is the DJ asking for it, and that waits for nothing. */
    readonly chosenRef: string | null;
  } | null = null;
  /** The question whether that start may be made, while it is on its way. */
  private asking: { turn: Turn | null } | null = null;
  /** Where the set was going when Play failed, without the DJ having chosen it. */
  private known: NamedDevice | null = null;
  /** No device was tried, because it is for the DJ to say which. */
  private isForDjToSay = false;
  /** What was open by the last list there is, or by what came with the failure. */
  private devices: NoDevice["devices"] = null;
  /** The device that the message now says to press for. */
  private ready: NamedDevice | null = null;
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
      wanted: () => {
        const device = this.wanted;
        return device === null ? null : { ref: device.ref, isChosen: deps.chosen() !== null };
      },
      isTooSoon: (ref) =>
        this.refused?.ref === ref &&
        this.refused.chosenRef === (deps.chosen()?.ref ?? null) &&
        deps.now() - this.refused.at < OWN_START_EVERY_MS,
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

  /** The device the song waits for, if there is one. */
  private get wanted(): NamedDevice | null {
    return this.deps.chosen() ?? this.deps.goesTo(this.known);
  }

  /**
   * A start failed. `hold` puts the transport on hold and says the message.
   * `noDevice` is left out when the failure was about something else. `known` is
   * the device the set was going to, when there was one.
   */
  failed(
    message: string,
    hold: () => void,
    noDevice?: NoDevice,
    known: NamedDevice | null = null,
  ): void {
    // The app's own start used up some of the time. It does not buy more.
    const until = this.found === null ? null : this.until;
    this.refused = this.refusedBy(noDevice);
    // Another try of the same song does not make its device an unknown one.
    const before =
      this.trouble !== null && this.isSameSong(this.deps.transport()) ? this.known : null;
    this.over();
    hold();
    if (noDevice === undefined) return;
    this.said = message;
    this.known = known ?? before;
    this.isForDjToSay = noDevice.problem === "device-not-chosen";
    this.devices = noDevice.devices;
    this.heldAt = this.deps.transport();
    this.set({ message, phase: "waiting", update: null, note: this.waitingNote(), offer: null });
    this.wait.start(noDevice, until);
    this.until = this.wait.until;
  }

  /** What is not to be tried again at once, after this. */
  private refusedBy(noDevice?: NoDevice): SpotifyRecovery["refused"] {
    const { found, refused } = this;
    const chosenRef = this.deps.chosen()?.ref ?? null;
    if (found !== null) return { ref: found.ref, at: this.foundAt, chosenRef };
    // Spotify says that it has gone and lists it, so the next list has it as well.
    const { problem, triedRef, devices } = noDevice ?? {};
    const isListed = devices?.some((device) => device.ref === triedRef) === true;
    if (problem === "device-gone" && triedRef != null && isListed) {
      return { ref: triedRef, at: this.deps.now(), chosenRef };
    }
    return refused && { ...refused, chosenRef };
  }

  /**
   * The server looked again right before the song that waited, and something is
   * on by now, on the device `on` when that is known. `hold` puts the transport
   * on hold without a word.
   */
  isInUse(hold: () => void, on: Parameters<typeof playingElse>[1]): void {
    const { found } = this;
    if (found !== null) this.rest(playingElse(found, on));
    hold();
  }

  /**
   * The app's own start was not made, and the DJ has pressed Play since. The
   * press takes its place, and what the message says goes on being so.
   */
  isPressedInstead(play: () => void): void {
    this.found = null;
    this.isReplacing = true;
    try {
      play();
    } finally {
      this.isReplacing = false;
    }
    this.transportChanged();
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
    this.devices = list.devices;
    this.wait.saw(list);
  }

  /** Called whenever the transport has changed. */
  transportChanged(): void {
    if (this.trouble === null || this.isReplacing) return;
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
    // A choice made since is newer than what the message says.
    const on = this.found ?? (this.deps.chosen() === null ? this.ready : null);
    this.trying();
    this.deps.playAgain(on);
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
    const asking: { turn: Turn | null } = { turn: null };
    this.asking = asking;
    const isOver = () => this.asking !== asking;
    const turn = await this.deps.askForTurn();
    if (isOver()) {
      turn?.end();
      return;
    }
    asking.turn = turn;
    let player = turn === null ? null : await this.whatIsOn();
    if (isOver()) return;
    // Somebody has just used it, and may have put something on that instant.
    if (device.isActive && player !== null && !("error" in player) && !player.isPlaying) {
      await new Promise<void>((resolve) => void this.deps.after(SECOND_LOOK_MS, resolve));
      if (isOver()) return;
      player = await this.whatIsOn();
      if (isOver()) return;
    }

    if (this.isAsLeft(this.deps.transport()) && !this.isOutOfTime && !this.isFor(device)) {
      // Only the choice has changed, and the song goes on waiting for that one.
      this.stopAsking();
      this.wait.resume();
      return;
    }
    const why = this.whyNotOn(device, player, turn);
    if (why !== null) {
      this.rest(why);
      return;
    }
    this.asking = null;
    this.found = device;
    this.foundAt = this.deps.now();
    this.tryAgain();
    // Nothing was sent, so there is nothing to keep another tab from.
    if (this.deps.transport().status !== "playing") turn?.end();
  }

  /** What Spotify is playing, or that it did not say. */
  private whatIsOn(): Promise<Playing | { error: unknown }> {
    return new Promise((resolve) => {
      const cancel = this.deps.after(ANSWER_PATIENCE_MS, () =>
        resolve({ error: new Error("No answer") }),
      );
      this.deps
        .player()
        .catch((error: unknown) => ({ error }))
        .then((answer) => {
          cancel();
          resolve(answer);
        });
    });
  }

  private isFor({ ref }: FoundDevice): boolean {
    return (this.deps.chosen()?.ref ?? ref) === ref;
  }

  /** An answer can take as long as the machine was asleep. */
  private get isOutOfTime(): boolean {
    return this.until !== null && this.deps.now() >= this.until;
  }

  /** What to say in place of starting on this device, or null when it may be started. */
  private whyNotOn(
    device: FoundDevice,
    /** What Spotify is playing. Null when it was not asked, because another tab had the turn. */
    player: Playing | { error: unknown } | null,
    turn: Turn | null,
  ): Resting | null {
    if (!this.isAsLeft(this.deps.transport())) return {};
    if (this.isOutOfTime) return RAN_OUT;

    if (player === null || turn?.isMine() !== true) {
      return readyOn(device, ", and FlowGraph is starting a song from another tab");
    }
    if ("error" in player) {
      const noUse = whySpotifyIsNoUse(player.error);
      return noUse === null
        ? readyOn(device, ", but did not say whether it is playing something else")
        : { note: `${NOT_WAITING} ${noUse}` };
    }
    return player.isPlaying ? playingElse(device, player.device) : null;
  }

  private offer(offer: FoundDevice | null): void {
    if (this.trouble?.phase !== "waiting") return;
    const note = this.waitingNote(offer);
    if (isSameOffer(offer, this.trouble.offer) && note === this.trouble.note) return;
    this.set({ ...this.trouble, note, offer });
  }

  private waitingNote(offer: SpotifyTrouble["offer"] = null): string {
    const { wanted } = this;
    if (
      (wanted !== null && this.deps.isGivenUp(wanted)) ||
      !mayStartByItself(wanted?.ref ?? null, this.devices ?? [], offer?.ref ?? null)
    ) {
      return "Waiting for Spotify. The song starts on the device you choose.";
    }
    if (wanted !== null) {
      return `Waiting for ${wanted.name}. The song starts by itself when it is ready.`;
    }
    return this.isForDjToSay
      ? "Waiting for Spotify. The song starts on the device you choose, or by itself when it is ready on a computer."
      : "Waiting for Spotify. The song starts by itself when it is ready on a computer.";
  }

  private trying(): void {
    this.wait.stop();
    // Not `stopAsking`: a press in this tab has the turn.
    this.asking = null;
    this.ready = null;
    this.set({ ...this.trouble!, phase: "trying", update: null, note: "Trying again.", offer: null });
  }

  /** Nothing is waited for any more, and the message says why. */
  private rest({
    update = null,
    note = update === null ? NOT_WAITING : null,
    ready,
  }: Resting = {}): void {
    this.wait.stop();
    this.stopAsking();
    this.found = null;
    if (this.trouble === null || this.trouble.phase === "resting") return;
    this.ready = ready ?? null;
    this.set({ ...this.trouble, phase: "resting", update, note, offer: null });
  }

  private stopAsking(): void {
    const { asking } = this;
    this.asking = null;
    asking?.turn?.end();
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
