import type { SpotifySdk, SpotifySdkPlayer } from "./spotify-tab-player.js";

type Said = { readonly device_id: string } | undefined;

/** Spotify's player in the browser, for tests: it opens when the test says, and says what it is told to. */
export class FakeSdkPlayer implements SpotifySdkPlayer {
  isConnected = false;
  activations = 0;
  /** Where it says it is in its song, while it has one on. */
  state: { paused: boolean; position: number } | null = null;
  /** The keys it has been given, in order. */
  readonly keys: string[] = [];
  private readonly listeners = new Map<string, ((said: never) => void)[]>();

  constructor(
    readonly options: ConstructorParameters<SpotifySdk["Player"]>[0],
    private readonly opens: boolean,
  ) {}

  connect(): Promise<boolean> {
    this.isConnected = this.opens;
    this.askForKey();
    return Promise.resolve(this.opens);
  }

  /** As it does when it opens, and once an hour. */
  askForKey(): void {
    this.options.getOAuthToken((key) => this.keys.push(key));
  }

  disconnect(): void {
    this.isConnected = false;
  }

  activateElement(): Promise<void> {
    this.activations += 1;
    return Promise.resolve();
  }

  getCurrentState(): Promise<{ paused: boolean; position: number } | null> {
    return Promise.resolve(this.state);
  }

  addListener(event: string, listener: (said: never) => void): boolean {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return true;
  }

  says(event: string, said?: Said): void {
    for (const listener of this.listeners.get(event) ?? []) listener(said as never);
  }
}

/** Spotify's script. */
export class FakeSpotifySdk implements SpotifySdk {
  /** Every player that was made of it, the newest last. */
  readonly players: FakeSdkPlayer[] = [];
  /** False for one that does not open. */
  opens = true;
  readonly Player: SpotifySdk["Player"];

  constructor() {
    const { players } = this;
    const opens = () => this.opens;
    this.Player = class extends FakeSdkPlayer {
      constructor(options: ConstructorParameters<SpotifySdk["Player"]>[0]) {
        super(options, opens());
        players.push(this);
      }
    };
  }

  get newest(): FakeSdkPlayer {
    return this.players.at(-1)!;
  }
}
